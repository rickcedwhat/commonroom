import { timestamp } from './time.js';

const shapes = {
  summary: 'M2 7 12 2 22 7 12 12Z M2 12 12 17 22 12 M2 17 12 22 22 17',
  directory: 'M2 5H9L11 8H22V20H2Z',
  file: 'M7 6 2 12 7 18 M17 6 22 12 17 18 M14 3 10 21',
  thread: 'M2 3H22V17H9L3 22V17H2Z M6 8H18 M6 12H14',
  review: 'M21 12A9 9 0 1 1 13 3 M8 11 12 15 22 4',
};
const icon = kind => `<svg class="activity-icon ${kind}" aria-hidden="true" viewBox="0 0 24 24"><path d="${shapes[kind]}"/></svg>`;

export function visibleEvents(events, summaries) {
  const byId = new Map();
  for (const summary of summaries) for (const id of summary.eventIds) byId.set(id, summary);
  const groups = new Map();
  const result = [];
  for (const event of events) {
    const summary = byId.get(event.id);
    if (!summary || event.actor === 'Unknown') { result.push(event); continue; }
    if (!groups.has(summary.id)) {
      const group = { ...summary, kind: 'summary', events: [] };
      groups.set(summary.id, group);
      result.push(group);
    }
    groups.get(summary.id).events.push(event);
  }
  return result;
}

const join = (...parts) => parts.filter(Boolean).join(' · ');
export function describe(event, thread, child = false) {
  const path = event.path || '';
  const name = path.split('/').at(-1);
  const parent = path.slice(0, -name.length).replace(/\/$/, '');
  const actor = event.actor === 'Unknown' ? 'Unattributed' : event.actor;
  const line = event.startLine ? 'L' + event.startLine : '';
  if (event.threadId) {
    const action = event.kind === 'reply' ? 'Replied' : 'Started thread';
    return [thread?.messages[0]?.text || action, join(actor, name, line, thread ? action : 'Thread unavailable')];
  }
  if (event.kind === 'review') {
    const count = event.eventIds?.length;
    return [name || (count ? count + (count === 1 ? ' change' : ' changes') : 'Project'), join('Reviewed by ' + actor, parent)];
  }
  if (event.kind === 'context') return ['Project context added', actor];
  const change = { directory: 'New folder', create: 'Created', rename: 'Renamed', delete: 'Deleted' }[event.changeType];
  return [name || event.kind, join(change, !child && actor, line, event.changeType !== 'directory' && parent, event.count > 1 && event.count + ' saves', event.observedAs && 'Initially unattributed')];
}

export function activityPanel(state, collapsed, escape) {
  const paths = new Map();
  function visit(nodes) {
    for (const node of nodes) {
      paths.set(node.path, node.type);
      if (node.children) visit(node.children);
    }
  }
  visit(state.tree);
  const pending = new Map();
  for (const event of state.pending) {
    if (!pending.has(event.path)) pending.set(event.path, []);
    pending.get(event.path).push(event);
  }
  function reviewButton(items, label) {
    if (!items.length) return '';
    const versions = Object.fromEntries(items.map(item => [item.id, item.afterHash]));
    return `<button class="activity-review-item" data-review-ids="${escape(items.map(i => i.id).join(','))}" data-review-versions="${escape(JSON.stringify(versions))}" title="${escape(label)}" aria-label="${escape(label)}">✓</button>`;
  }
  function stats(files) {
    const counts = files.map(path => state.counts?.[path]);
    if (!counts.every(item => item && Number.isFinite(item.added))) return '';
    const sum = key => counts.reduce((total, item) => total + item[key], 0);
    const added = sum('added'), removed = sum('removed');
    return `<span class="line-counts">${added ? '+' + added : ''}${removed ? ' <b>−' + removed + '</b>' : ''}</span>`;
  }
  function row(event, section, child = false) {
    const { path, id, threadId } = event;
    const thread = threadId && state.threads.find(t => t.id === threadId);
    const [title, detail] = describe(event, thread, child);
    const directory = paths.get(path) === 'directory';
    const available = paths.has(path) && event.changeType !== 'delete';
    const type = threadId ? 'thread' : event.kind === 'review' ? 'review' : directory || event.changeType === 'directory' ? 'directory' : 'file';
    const action = threadId ? (thread ? `data-event-thread="${escape(threadId)}"` : '')
      : available ? `data-activity-path="${escape(path)}" data-activity-directory="${directory}" data-activity-line="${Number(event.startLine) || 1}" data-activity-end="${Number(event.endLine || event.startLine) || 1}"` : '';
    const tag = action ? 'button' : 'div';
    const items = section === 'review' ? pending.get(path) || [] : [];
    const more = path ? `<button class="activity-more" data-action="more" data-path="${escape(path)}" data-available="${available}" aria-label="Actions for ${escape(path)}" aria-expanded="false">•••</button>` : '';
    const description = join(detail, path && !available && event.changeType !== 'delete' && 'Unavailable');
    return `<div class="event-row ${available && path === state.file ? 'current' : ''}" data-event-id="${escape(id)}" data-section="${section}">
      <${tag} class="event-card" data-action="event" ${action} title="${escape(join(path, title, description))}">
        ${icon(type)}<span class="event-copy"><strong>${escape(title)}</strong><small>${escape(description)}</small></span>
        ${items.length ? stats([path]) : ''}
      </${tag}>
      ${more}${child ? '' : timestamp(event.updatedAt || event.createdAt, `${section}:${id}`)}
      ${reviewButton(items, 'Mark all current changes in ' + path + ' reviewed')}
    </div>`;
  }
  function card(event, section) {
    if (event.kind !== 'summary') return row(event, section);
    const key = section + ':' + event.id;
    const open = !collapsed.has(key);
    const files = new Map();
    for (const item of event.events) {
      if (section === 'review' || !files.has(item.path)) files.set(item.path, item);
    }
    const items = [...files.keys()].flatMap(path => pending.get(path) || []);
    const complete = section === 'review' && items.every(item => event.events.some(member => member.id === item.id));
    return `<div class="event-row activity-summary" data-event-id="${escape(event.id)}" data-section="${section}">
      <button class="event-card" data-action="toggle" data-summary-toggle="${escape(key)}" aria-expanded="${open}" title="${escape(join(event.title, event.description))}">
        ${icon('summary')}<span class="event-copy"><strong>${escape(event.title)}</strong>
        <small>${escape(event.actor)} · ${files.size} file${files.size === 1 ? '' : 's'} ${complete ? stats([...files.keys()]) : ''}</small></span>
      </button>${timestamp(event.createdAt, `${section}:${event.id}`)}
      ${complete ? reviewButton(items, 'Mark ' + event.title + ' reviewed') : ''}
    </div>${open ? `<div class="activity-summary-files">${[...files.values()].map(item => row(item, section, true)).join('')}</div>` : ''}`;
  }
  const ids = new Set(state.pending.map(item => item.id));
  const history = state.events.filter(item => !ids.has(item.id));
  // A summary can straddle the history window. Keep older reviewed members accessible.
  const historyIds = new Set(history.map(item => item.id));
  for (const summary of state.summaries) {
    if (!summary.eventIds.some(id => historyIds.has(id))) continue;
    for (const item of summary.events || []) {
      if (!ids.has(item.id) && !historyIds.has(item.id)) {
        history.push(item);
        historyIds.add(item.id);
      }
    }
  }
  const count = pending.size;
  const list = (items, section) => visibleEvents(items, state.summaries).map(item => card(item, section)).join('');
  return `<div class="activity-toolbar"><strong>Activity</strong>
    <div><button id="activity-all" aria-pressed="${state.showHistory}">All</button>
    <button id="activity-pending" aria-pressed="${!state.showHistory}">Pending${count ? ' ' + count : ''}</button></div>
    <button id="activity-help" class="activity-more" aria-expanded="false" aria-label="Agent setup" title="Agent setup">•••</button></div>
    <div class="activity-list" tabindex="0" role="region" aria-label="Activity entries">
      ${state.undoId ? '<div class="activity-section" role="status">Marked reviewed<button id="undo-review">Undo</button></div>' : ''}
      ${count ? `<div class="activity-section">Pending review · ${count} path${count === 1 ? '' : 's'}<button id="mark-reviewed">Mark all reviewed</button></div>${list(state.pending, 'review')}` : '<div class="empty-panel">You’re caught up.</div>'}
      ${state.showHistory && history.length ? `<div class="activity-section">History</div>${list(history, 'history')}` : ''}
    </div>`;
}
