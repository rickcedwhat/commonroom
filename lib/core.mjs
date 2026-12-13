import { createHash, randomUUID } from 'node:crypto';

export const digest = value => createHash('sha256').update(value).digest('hex');

export function pendingReviewEvents(events, checkpointId, reviewedIds = []) {
  const index = checkpointId ? events.findIndex(event => event.id === checkpointId) : -1;
  const recent = index >= 0 ? events.slice(index + 1) : events;
  const reviewed = new Set(reviewedIds);
  return recent.filter(event => event.kind === 'edit' && event.source !== 'ui' && !reviewed.has(event.id));
}

export function recordEdit(events, edit, now = Date.now()) {
  const latest = events.at(-1);
  const sameRun = latest?.kind === 'edit' && latest.projectId === edit.projectId
    && latest.path === edit.path && latest.actor === edit.actor
    && latest.source === edit.source && latest.sessionId === edit.sessionId;
  const gap = latest ? now - Date.parse(latest.updatedAt || latest.createdAt) : Infinity;
  if (sameRun && latest.afterHash === edit.beforeHash && gap <= 10_000
    && latest.beforeHash === edit.afterHash) {
    events.pop();
    return { removed: latest.id };
  }
  if (sameRun && latest.afterHash === edit.beforeHash && gap <= 60_000) {
    latest.afterHash = edit.afterHash;
    if (edit.startLine) latest.startLine = Math.min(latest.startLine || edit.startLine, edit.startLine);
    if (edit.endLine) latest.endLine = Math.max(latest.endLine || edit.endLine, edit.endLine);
    latest.updatedAt = new Date(now).toISOString();
    latest.count = (latest.count || 1) + 1;
    return { merged: latest.id };
  }
  const event = {
    id: randomUUID(), kind: 'edit', count: 1,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
    ...edit,
  };
  events.push(event);
  return { added: event.id };
}

export function changedLines(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let aEnd = a.length - 1;
  let bEnd = b.length - 1;
  while (aEnd >= start && bEnd >= start && a[aEnd] === b[bEnd]) { aEnd--; bEnd--; }
  return { startLine: start + 1, endLine: Math.max(start + 1, bEnd + 1) };
}
