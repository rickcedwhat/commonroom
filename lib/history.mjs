import { digest, recordEdit } from './core.mjs';

// Insertion order is the eviction queue. Snapshots and review bases have independent lifetimes.
export function retain(state, project, texts, limit = 16 * 1024 * 1024) {
  const cache = (state.revisions ??= {})['project:' + project] ??= {};
  const hashes = texts.map(text => {
    if (typeof text !== 'string') return null;
    const hash = digest(text);
    delete cache[hash];
    cache[hash] = { text, bytes: Buffer.byteLength(text) };
    return hash;
  });
  const keys = Object.keys(cache);
  let bytes = 0;
  for (let i = keys.length - 1; i >= 0; i--) {
    bytes += cache[keys[i]].bytes;
    if (bytes > limit || keys.length - i > 512) delete cache[keys[i]];
  }
  return hashes;
}

export function recordText(state, edit, before, after) {
  const previous = state.events.at(-1)?.revisions;
  const result = recordEdit(state.events, edit);
  const cache = state.revisions?.['project:' + edit.projectId];
  // Drop a superseded save without evicting a revision used by a different edit.
  if (cache && previous && (result.removed || result.merged)) {
    for (const hash of result.removed ? previous : previous.slice(1)) {
      if (!hash || (result.merged && hash === previous[0])) continue;
      if (!state.events.some(e => e.projectId === edit.projectId && e.id !== result.merged && e.revisions?.includes(hash)))
        delete cache[hash];
    }
  }
  if (result.removed || edit.changeType === 'directory') return;
  const event = state.events.at(-1);
  const original = result.merged ? cache?.[event.revisions?.[0]]?.text : before;
  event.originalPath ??= edit.path;
  event.revisions = retain(state, edit.projectId, [original, after]);
}

export function historicalFile(state, event) {
  const rename = event.changeType === 'rename';
  const file = {
    path: (rename && event.afterHash) || event.originalPath || event.path,
    previousPath: rename ? event.beforeHash : undefined,
    currentPath: event.path, change: event.changeType || 'edit',
    actor: event.actor, time: event.updatedAt || event.createdAt, id: event.id,
  };
  if (event.entryType === 'directory' || event.changeType === 'directory' || (!rename && event.beforeHash === 'directory'))
    return { ...file, reason: 'Directory change. No text to compare.' };
  if (!event.revisions) return { ...file, reason: 'Historical text was not recorded for this edit.' };
  // Older writers can advance a coalesced event without updating its revisions.
  const stale = [event.beforeHash, event.afterHash].some((hash, side) =>
    !rename && /^[a-f0-9]{64}$/.test(hash) && hash !== event.revisions[side]);
  if (stale || (rename && !event.afterHash))
    return { ...file, reason: 'Historical text unavailable. Revision metadata is inconsistent.' };
  const cache = state.revisions?.['project:' + event.projectId];
  const [before, after] = event.revisions.map(hash => hash ? cache?.[hash]?.text : undefined);
  if (file.change === 'delete' && event.afterHash !== null) file.change = 'restore';
  return { ...file, before: ['create', 'restore'].includes(event.changeType) ? '' : before,
    after: event.afterHash === null ? '' : after };
}
