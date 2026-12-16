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
  // Rename paths and Trash type markers are not revision hashes. Never
  // coalesce lifecycle operations on coincidentally matching strings.
  const sameRun = latest?.kind === 'edit' && latest.projectId === edit.projectId
    && latest.checkout === edit.checkout && (!edit.changeType || edit.changeType === 'edit')
    && (!latest.changeType || ['edit', 'create'].includes(latest.changeType))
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
    if (edit.startLine) {
      const oldEnd = edit.oldEndLine ?? edit.endLine;
      const delta = (edit.newEndLine ?? edit.endLine) - oldEnd;
      const priorStart = latest.startLine > oldEnd ? latest.startLine + delta : latest.startLine;
      const priorEnd = latest.endLine < edit.startLine ? latest.endLine : latest.endLine > oldEnd ? latest.endLine + delta : edit.endLine;
      latest.startLine = Math.min(priorStart || edit.startLine, edit.startLine);
      latest.endLine = Math.max(priorEnd || edit.endLine, edit.endLine);
    }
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
  return { startLine: start + 1, endLine: Math.max(start + 1, bEnd + 1), oldEndLine: aEnd + 1, newEndLine: bEnd + 1 };
}
