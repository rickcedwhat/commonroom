import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, recordEdit, pendingReviewEvents, changedLines } from './core.mjs';

function reanchor(state, projectId, relative, content) {
  const lines = content.split('\n');
  for (const thread of state.threads) {
    if (thread.projectId !== projectId || thread.path !== relative || thread.anchor?.kind !== 'symbol' || !thread.anchor.symbol) continue;
    const symbol = thread.anchor.symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`\\b(?:function|class|const|let|interface|type)\\s+${symbol}\\b`);
    const matches = lines.flatMap((line, index) => pattern.test(line) ? [index + 1] : []);
    if (matches.length === 1) { thread.anchor.line = matches[0]; thread.anchor.uncertain = false; }
    else thread.anchor.uncertain = true;
  }
}

export class StateStore {
  constructor(file) { this.file = file; this.state = { events: [], threads: [], sessions: [], snapshots: {}, reviewBases: {}, reviewedEvents: {}, scannedProjects: {}, seenPaths: {}, checkpoints: {}, summaries: [], contexts: {} }; this.queue = Promise.resolve(); }
  async load() {
    try { this.state = { ...this.state, ...JSON.parse(await fs.readFile(this.file, 'utf8')) }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const [projectId, paths] of Object.entries(this.state.snapshots)) {
      if (!paths || !paths.hash || paths.content !== undefined) continue;
      const relative = projectId.slice(projectId.indexOf(':') + 1);
      const project = projectId.slice(0, projectId.indexOf(':'));
      const pending = pendingReviewEvents(this.state.events.filter(event => event.projectId === project), this.state.checkpoints[project]?.id, this.state.reviewedEvents?.[project]);
      if (pending.some(event => event.path === relative)) ((this.state.reviewBases ||= {})[project] ||= {})[relative] ??= null;
    }
  }
  async save() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    await fs.rename(temp, this.file);
  }
  async update(fn) {
    const job = this.queue.then(async () => { const result = await fn(this.state); await this.save(); return result; });
    this.queue = job.catch(() => {});
    return job;
  }
  async updateAtomic(fn) {
    const job = this.queue.then(async () => {
      const before = structuredClone(this.state);
      try { const result = await fn(this.state); await this.save(); return result; }
      catch (error) { this.state = before; throw error; }
    });
    this.queue = job.catch(() => {});
    return job;
  }
  key(projectId, relative) { return `${projectId}:${relative}`; }
  captureReviewBase(state, projectId, relative, created = false) {
    const bases = (state.reviewBases ||= {})[projectId] ||= {};
    if (Object.hasOwn(bases, relative)) return;
    const previous = state.snapshots[this.key(projectId, relative)];
    bases[relative] = created ? '' : previous?.content ?? null;
  }
  async observe(projectId, relative, content, actor = 'Unknown', sessionId = null, created = false) {
    const previousSnapshot = this.state.snapshots[this.key(projectId, relative)];
    if (previousSnapshot?.hash === digest(content) && previousSnapshot.content === content) return previousSnapshot.hash;
    return this.update(state => {
      const key = this.key(projectId, relative);
      const currentHash = digest(content);
      const previous = state.snapshots[key];
      if ((!previous && created) || (previous && previous.hash !== currentHash)) {
        this.captureReviewBase(state, projectId, relative, !previous && created);
        recordEdit(state.events, { projectId, path: relative, actor, source: actor === 'Unknown' ? 'external' : 'agent', sessionId, beforeHash: previous?.hash || null, afterHash: currentHash, changeType: previous ? 'edit' : 'create', ...(previous?.content !== undefined ? changedLines(previous.content, content) : !previous ? changedLines('', content) : {}) });
        if (!pendingReviewEvents(state.events.filter(event => event.projectId === projectId), state.checkpoints[projectId]?.id, state.reviewedEvents?.[projectId]).some(event => event.path === relative)) delete state.reviewBases[projectId][relative];
        reanchor(state, projectId, relative, content);
      }
      state.snapshots[key] = { hash: currentHash, content, observedAt: new Date().toISOString() };
      ((state.seenPaths ||= {})[projectId] ||= {})[relative] = 'seen';
      return currentHash;
    });
  }
  async observeMany(projectId, entries) {
    if (!entries.length) return;
    return this.update(state => {
      for (const { relative, content, created } of entries) {
        const key = this.key(projectId, relative), previous = state.snapshots[key], currentHash = digest(content);
        if ((!previous && created) || (previous && previous.hash !== currentHash)) {
          this.captureReviewBase(state, projectId, relative, !previous && created);
          recordEdit(state.events, { projectId, path: relative, actor: 'Unknown', source: 'external', sessionId: null, beforeHash: previous?.hash || null, afterHash: currentHash, changeType: previous ? 'edit' : 'create', ...(previous?.content !== undefined ? changedLines(previous.content, content) : !previous ? changedLines('', content) : {}) });
          if (!pendingReviewEvents(state.events.filter(event => event.projectId === projectId), state.checkpoints[projectId]?.id, state.reviewedEvents?.[projectId]).some(event => event.path === relative)) delete state.reviewBases[projectId][relative];
          reanchor(state, projectId, relative, content);
        }
        state.snapshots[key] = { hash: currentHash, content, observedAt: new Date().toISOString() };
        ((state.seenPaths ||= {})[projectId] ||= {})[relative] = 'seen';
      }
    });
  }
  async userEdit(projectId, relative, before, after, lines) {
    return this.update(state => {
      const beforeHash = digest(before), afterHash = digest(after);
      const key = this.key(projectId, relative);
      recordEdit(state.events, { projectId, path: relative, actor: 'Cedrick', source: 'ui', sessionId: null, beforeHash, afterHash, ...lines });
      if (!pendingReviewEvents(state.events.filter(event => event.projectId === projectId), state.checkpoints[projectId]?.id, state.reviewedEvents?.[projectId]).some(event => event.path === relative)) ((state.reviewBases ||= {})[projectId] ||= {})[relative] = after;
      reanchor(state, projectId, relative, after);
      state.snapshots[key] = { hash: afterHash, content: after, observedAt: new Date().toISOString() };
      return afterHash;
    });
  }
}
