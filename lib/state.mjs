import { reconcileSessions } from './sessions.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, pendingReviewEvents, changedLines } from './core.mjs';

import { recordText } from './history.mjs';
import { reanchor } from './anchors.mjs';

// Keep the owner with the baseline through rename, Trash, restore and review undo.
export function scopedBase(content, checkout) {
  return checkout && typeof content === 'string' ? { checkout, content } : content;
}

export function reviewBase(state, project, relative, first) {
  const base = state.reviewBases[project.id]?.[relative];
  if (base?.checkout === project.checkout && project.checkout) return base.content;
  // Old string baselines can be verified against the first edit's recorded
  // before-revision. Never infer ownership from the present directory alone.
  if (typeof base === 'string' && first?.checkout === project.checkout && project.checkout &&
      (first.revisions?.[0] === digest(base) || (first.changeType === 'create' && base === ''))) return base;
  return null;
}

export class StateStore {
  constructor(file) { this.file = file; this.state = { events: [], threads: [], sessions: [], snapshots: {}, reviewBases: {}, reviewedEvents: {}, scannedProjects: {}, seenPaths: {}, checkpoints: {}, summaries: [], contexts: {} }; this.queue = Promise.resolve(); }
  async load() {
    try { this.state = { ...this.state, ...JSON.parse(await fs.readFile(this.file, 'utf8')) }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    reconcileSessions(this.state);
    for (const [projectId, paths] of Object.entries(this.state.snapshots)) {
      if (!paths || !paths.hash || paths.content !== undefined) continue;
      const relative = projectId.slice(projectId.indexOf(':') + 1);
      const project = projectId.slice(0, projectId.indexOf(':'));
      const pending = pendingReviewEvents(this.state.events.filter(event => event.projectId === project), this.state.checkpoints[project]?.id, this.state.reviewedEvents?.[project]);
      if (pending.some(event => event.path === relative)) ((this.state.reviewBases ||= {})[project] ||= {})[relative] ??= null;
    }
  }
  async save(state = this.state) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
    await fs.rename(temp, this.file);
  }
  async update(fn) {
    const job = this.queue.then(async () => { const result = await fn(this.state); await this.save(); return result; });
    this.queue = job.catch(() => {});
    return job;
  }
  async updateAtomic(fn) {
    const job = this.queue.then(async () => {
      // Readers keep seeing the committed state until the atomic rename succeeds.
      const draft = structuredClone(this.state);
      const result = await fn(draft);
      await this.save(draft);
      this.state = draft;
      return result;
    });
    this.queue = job.catch(() => {});
    return job;
  }
  key(projectId, relative) { return `${projectId}:${relative}`; }
  captureReviewBase(state, projectId, relative, created = false, checkout) {
    const bases = (state.reviewBases ||= {})[projectId] ||= {};
    if (Object.hasOwn(bases, relative)) return;
    const previous = state.snapshots[this.key(projectId, relative)];
    bases[relative] = created ? scopedBase('', checkout) : scopedBase(previous?.content ?? null, previous?.checkout);
  }
  async observe(projectId, relative, content, actor = 'Unknown', sessionId = null, created = false, checkout) {
    const previousSnapshot = this.state.snapshots[this.key(projectId, relative)];
    if (previousSnapshot?.hash === digest(content) && previousSnapshot.content === content && previousSnapshot.checkout === checkout) return previousSnapshot.hash;
    return this.update(state => {
      const key = this.key(projectId, relative);
      const currentHash = digest(content);
      const previous = state.snapshots[key];
      if ((!previous && created) || (previous && previous.hash !== currentHash)) {
        this.captureReviewBase(state, projectId, relative, !previous && created, checkout);
        recordText(state, { checkout, projectId, path: relative, actor, source: actor === 'Unknown' ? 'external' : 'agent', sessionId, beforeHash: previous?.hash || null, afterHash: currentHash, changeType: previous ? 'edit' : 'create', ...(previous?.content !== undefined ? changedLines(previous.content, content) : !previous ? changedLines('', content) : {}) }, previous?.checkout === checkout ? previous?.content : undefined, content);
        if (!pendingReviewEvents(state.events.filter(event => event.projectId === projectId), state.checkpoints[projectId]?.id, state.reviewedEvents?.[projectId]).some(event => event.path === relative)) delete state.reviewBases[projectId][relative];
        reanchor(state, projectId, relative, previous, content, currentHash);
      }
      state.snapshots[key] = { checkout, hash: currentHash, content, observedAt: new Date().toISOString() };
      ((state.seenPaths ||= {})[projectId] ||= {})[relative] = 'seen';
      return currentHash;
    });
  }
  async observeMany(projectId, entries, checkout) {
    if (!entries.length) return;
    return this.update(state => {
      for (const { relative, content, created } of entries) {
        const key = this.key(projectId, relative), previous = state.snapshots[key], currentHash = digest(content);
        if ((!previous && created) || (previous && previous.hash !== currentHash)) {
          this.captureReviewBase(state, projectId, relative, !previous && created, checkout);
          recordText(state, { checkout, projectId, path: relative, actor: 'Unknown', source: 'external', sessionId: null, beforeHash: previous?.hash || null, afterHash: currentHash, changeType: previous ? 'edit' : 'create', ...(previous?.content !== undefined ? changedLines(previous.content, content) : !previous ? changedLines('', content) : {}) }, previous?.checkout === checkout ? previous?.content : undefined, content);
          if (!pendingReviewEvents(state.events.filter(event => event.projectId === projectId), state.checkpoints[projectId]?.id, state.reviewedEvents?.[projectId]).some(event => event.path === relative)) delete state.reviewBases[projectId][relative];
          reanchor(state, projectId, relative, previous, content, currentHash);
        }
        state.snapshots[key] = { checkout, hash: currentHash, content, observedAt: new Date().toISOString() };
        ((state.seenPaths ||= {})[projectId] ||= {})[relative] = 'seen';
      }
    });
  }
  async userEdit(projectId, relative, before, after, lines, checkout) {
    return this.update(state => {
      const beforeHash = digest(before), afterHash = digest(after);
      const key = this.key(projectId, relative);
      recordText(state, { checkout, projectId, path: relative, actor: 'Cedrick', source: 'ui', sessionId: null, beforeHash, afterHash, ...lines }, before, after);
      if (!pendingReviewEvents(state.events.filter(event => event.projectId === projectId), state.checkpoints[projectId]?.id, state.reviewedEvents?.[projectId]).some(event => event.path === relative)) ((state.reviewBases ||= {})[projectId] ||= {})[relative] = scopedBase(after, checkout);
      reanchor(state, projectId, relative, { content: before, hash: beforeHash }, after, afterHash);
      state.snapshots[key] = { checkout, hash: afterHash, content: after, observedAt: new Date().toISOString() };
      return afterHash;
    });
  }
}
