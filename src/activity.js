// @ts-check
/** @typedef {import('./sidebar-api').ActivityEvent} ActivityEvent */
/** @typedef {import('./sidebar-api').Edit} Edit */
/** @typedef {import('./sidebar-api').Summary} Summary */
/** @typedef {Summary & { kind: 'summary' }} Group */

/** @param {ActivityEvent[]} events @param {Summary[]} summaries */
export function visibleEvents(events, summaries) {
  /** @type {Map<string, Summary>} */
  const byId = new Map();
  for (const summary of summaries) for (const id of summary.eventIds) byId.set(id, summary);
  /** @type {Map<string, Group>} */
  const groups = new Map();
  /** @type {(ActivityEvent | Group)[]} */
  const result = [];
  for (const event of events) {
    const summary = byId.get(event.id);
    if (!summary || event.kind !== 'edit' || event.actor === 'Unknown') { result.push(event); continue; }
    let group = groups.get(summary.id);
    if (!group) {
      group = { ...summary, kind: 'summary', events: [] };
      groups.set(summary.id, group);
      result.push(group);
    }
    group.events.push(event);
  }
  return result;
}

/** @param {...unknown} parts */
export const join = (...parts) => parts.filter(Boolean).join(' · ');
/**
 * @param {ActivityEvent} event
 * @param {import('./sidebar-api').Thread | undefined} thread
 * @returns {[string, string]}
 */
export function describe(event, thread, child = false) {
  if (event.kind === 'context') {
    const verb = { create: 'added', edit: 'edited', archive: 'archived', supersede: 'superseded' }[event.action || 'create'];
    return ['Project context ' + verb, event.actor];
  }
  const path = event.path || '';
  const name = path.split('/').at(-1) || '';
  const parent = path.slice(0, -name.length).replace(/\/$/, '');
  const actor = event.actor === 'Unknown' ? 'Unattributed' : event.actor;
  const line = 'startLine' in event && event.startLine ? 'L' + event.startLine : '';
  if ('threadId' in event) {
    if (event.messageDeleted || thread?.openingDeleted && event.kind === 'thread') {
      return ['Comment deleted', join(actor, name, line, !thread && 'Thread unavailable')];
    }
    const action = event.kind === 'reply' ? 'Replied' : 'Started thread';
    return [thread?.openingDeleted ? action : thread?.messages[0]?.text || action, join(actor, name, line, thread ? action : 'Thread unavailable')];
  }
  if (event.kind === 'review') {
    const count = event.eventIds?.length;
    return [name || (count ? count + (count === 1 ? ' change' : ' changes') : 'Project'), join('Reviewed by ' + actor, parent)];
  }
  const change = { restore: 'Restored', edit: '', directory: 'New folder', create: 'Created', rename: 'Renamed', delete: 'Deleted' }[event.changeType || 'edit'];
  return [name || event.kind, join(change, !child && actor, line, event.changeType !== 'directory' && parent, (event.count || 0) > 1 && event.count + ' saves', event.observedAs && 'Initially unattributed')];
}

/**
 * @param {Edit[]} events
 * @param {Map<string, Edit[]>} pending
 * @param {boolean} review
 */
export function summaryFiles(events, pending, review) {
  /** @type {Map<string, Edit>} */
  const files = new Map();
  for (const item of events) {
    if (review || !files.has(item.path)) files.set(item.path, item);
  }
  const items = review ? [...files.keys()].flatMap(path => pending.get(path) || []) : [];
  // The server reviews entire paths. Never approve edits outside this group.
  const complete = items.every(item => events.some(member => member.id === item.id));
  return { files, reviewable: complete ? items : [] };
}

/** @param {ActivityEvent[]} events @param {Edit[]} pending @param {Summary[]} summaries */
export function historyEvents(events, pending, summaries) {
  const ids = new Set(pending.map(item => item.id));
  const history = events.filter(item => !ids.has(item.id));
  // A summary can straddle the history window. Keep older reviewed members accessible.
  const historyIds = new Set(history.map(item => item.id));
  for (const summary of summaries) {
    if (!summary.eventIds.some(id => historyIds.has(id))) continue;
    for (const item of summary.events || []) {
      if (!ids.has(item.id) && !historyIds.has(item.id)) {
        history.push(item);
        historyIds.add(item.id);
      }
    }
  }
  return history;
}
