import { ReviewPanel, type Walk } from './review-panel';
import { Comparison } from './comparison';
import { Fragment, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ActivityEvent, AgentSession, Edit, SidebarResponses, Thread } from './sidebar-api';
import { describe, historyEvents, join, summaryFiles, visibleEvents } from './activity.js';
import { Time } from './time-stamp';

const shapes = {
  summary: 'M2 7 12 2 22 7 12 12Z M2 12 12 17 22 12 M2 17 12 22 22 17',
  directory: 'M2 5H9L11 8H22V20H2Z',
  file: 'M7 6 2 12 7 18 M17 6 22 12 17 18 M14 3 10 21',
  thread: 'M2 3H22V17H9L3 22V17H2Z M6 8H18 M6 12H14',
  review: 'M21 12A9 9 0 1 1 13 3 M8 11 12 15 22 4',
};

type Section = 'review' | 'history';
type TreeNode = { path: string; type: string; children?: TreeNode[] };
type ReviewAction = { kind: 'all' | 'items'; items: Edit[] } | { kind: 'undo'; id: string };
type ActivityProps = SidebarResponses['events'] & {
  project: string;
  file: string;
  platform: string;
  tree: TreeNode[];
  threads: Thread[];
  pending: Edit[];
  counts?: SidebarResponses['review']['counts'];
  undoId?: string;
  busy: boolean;
  walk: Walk | null;
  queueUnconfirmed: boolean;
  onStartReview: () => void;
  showHistory: boolean;
  collapsed: ReadonlySet<string>;
  onFilter: (history: boolean) => void;
  onToggle: (key: string) => void;
  language: (path: string) => string;
  onLocation: (path: string, line: number, end: number, directory: boolean) => void;
  onThread: (thread: Thread) => void;
  onReview: (action: ReviewAction) => void;
  onCopy: (path: string) => void;
  onSetup: () => void;
  onReveal: (path: string) => void;
}

function Icon({ kind }: { kind: keyof typeof shapes }) {
  return <svg className={'activity-icon ' + kind} aria-hidden="true" viewBox="0 0 24 24">
    <path d={shapes[kind]} />
  </svg>;
}

type Menu = { key: string; trigger: HTMLButtonElement; path?: string; available?: boolean; diff?: () => void };

function ActivityMenu({ menu, model, close }: {
  menu: Menu; model: ActivityProps; close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { trigger, path, available } = menu;
  const reveal = model.platform === 'darwin' ? 'Reveal in Finder'
    : model.platform === 'win32' ? 'Show in File Explorer' : 'Show in file manager';

  useLayoutEffect(() => {
    const element = ref.current!;
    const box = trigger.getBoundingClientRect();
    element.style.left = Math.max(4, box.right - element.offsetWidth) + 'px';
    element.style.top = (box.bottom + element.offsetHeight < innerHeight
      ? box.bottom : Math.max(4, box.top - element.offsetHeight)) + 'px';
    element.querySelector('button')?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !element.contains(event.target) && !trigger.contains(event.target)) close();
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', close);
      if (element.contains(document.activeElement)) trigger.focus({ preventScroll: true });
    };
  }, [trigger, close]);

  return <div ref={ref} className="explorer-menu activity-menu">
    {path ? <>
      <small>{path}</small>
      {menu.diff && <button onClick={() => { close(); menu.diff?.(); }}>View diff</button>}
      <button onClick={() => { close(); model.onCopy(path); }}>Copy path</button>
      {available && <button onClick={() => { close(); model.onReveal(path); }}>{reveal}</button>}
    </> : <>
      <strong>Agent setup</strong>
      <small>Run <code>npm run bridge</code> in Commonroom so agents can report their edits. Unattributed changes were detected on disk.</small>
      <button id="copy-bridge" onClick={() => { close(); model.onSetup(); }}>Copy setup</button>
    </>}
  </div>;
}

function SessionList({ model, paths }: { model: ActivityProps; paths: Map<string, string> }) {
  const active = model.sessions.filter(session => !session.stale);
  const stale = model.sessions.filter(session => session.stale);
  if (!active.length && !(model.showHistory && stale.length)) return null;

  function link(path: string) {
    const available = paths.get(path) === 'file';
    return <button disabled={!available} aria-current={model.file === path ? "true" : undefined} title={available ? path : path + ' · Unavailable'}
      onClick={() => model.onLocation(path, 1, 1, false)}>{path}</button>;
  }

  function row(session: AgentSession) {
    const { key, agent, summary, startedAt, intent, files } = session;
    const here = intent === model.file;
    return <details key={key} className="agent-session">
      <summary>
        <span><strong>{agent}</strong> · {summary || 'No task specified'}</span>
        <small>Started <time dateTime={startedAt} title={new Date(startedAt).toLocaleString()}>
          {new Date(startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
          {' · '}{files.length} reported {files.length === 1 ? 'file' : 'files'}</small>
        {intent && <small className="agent-intent" data-current={here}>Plans to edit · {intent}</small>}
      </summary>
      {session.pathsUnavailable && <small>Some reported paths could not be verified.</small>}
      {intent && <div>{link(intent)}</div>}
      <small>Last report · {new Date(session.lastReport).toLocaleString()}</small>
      {files.length > 0 && <small>Recently reported</small>}
      {files.map(({ path, at }) => <div key={path}>{link(path)}
        <Time value={at} identity={key + ':' + path} /></div>)}
    </details>;
  }

  return <section className="agent-sessions" aria-label="Agent sessions">
    {active.length > 0 && <>
      <strong>{active.length} active {active.length === 1 ? 'session' : 'sessions'}</strong>
      {active.map(row)}
    </>}
    {model.showHistory && stale.length > 0 && <details>
      <summary>{stale.length} inactive · No report in 30 min</summary>
      {stale.map(row)}
    </details>}
  </section>;
}

function ActivityPanel({ model }: { model: ActivityProps }) {
  const [comparison, compare] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const close = useCallback(() => setMenu(null), []);
  // A refresh can change which paths exist. Dismiss the menu and return focus
  // to its original trigger instead of acting on a stale selection.
  useLayoutEffect(close, [model, close]);

  const paths = new Map<string, string>();
  function visit(nodes: TreeNode[]) {
    for (const node of nodes) {
      paths.set(node.path, node.type);
      if (node.children) visit(node.children);
    }
  }
  visit(model.tree);
  const pending = new Map<string, Edit[]>();
  for (const event of model.pending) {
    const items = pending.get(event.path) ?? [];
    items.push(event);
    pending.set(event.path, items);
  }
  if (model.walk) return <ReviewPanel walk={model.walk} pending={pending} counts={model.counts} busy={model.busy} />;
  if (model.queueUnconfirmed) return <p role="status">Review saved. Waiting for the latest queue…</p>;
  const threads = new Map(model.threads.map(thread => [thread.id, thread]));

  function more(key: string, path?: string, available?: boolean, diff?: () => void) {
    const expanded = menu?.key === key;
    const label = path ? 'Actions for ' + path : 'Agent setup';
    return <button id={path ? undefined : 'activity-help'} className="activity-more"
      aria-label={label} title={label} aria-expanded={expanded}
      onClick={e => setMenu(expanded ? null : { key, trigger: e.currentTarget, path, available, diff })}>•••</button>;
  }

  function reviewButton(items: Edit[], label: string) {
    if (!items.length) return null;
    return <button className="activity-review-item" title={label} aria-label={label}
      disabled={model.busy} onClick={() => model.onReview({ kind: 'items', items })}>✓</button>;
  }

  function stats(files: string[]) {
    let added = 0, removed = 0;
    for (const path of files) {
      const count = model.counts?.[path];
      if (!count || !Number.isFinite(count.added)) return null;
      added += count.added;
      removed += count.removed;
    }
    return <span className="line-counts">{added ? '+' + added : ''}{removed ? <> <b>−{removed}</b></> : null}</span>;
  }

  function row(event: ActivityEvent, section: Section, group?: Edit[]) {
    const child = !!group;
    const key = section + ':' + event.id;
    const path = 'path' in event ? event.path : undefined;
    const thread = 'threadId' in event ? threads.get(event.threadId) : undefined;
    const [title, detail] = describe(event, thread, child);
    const change = event.kind === 'edit' ? event.changeType : undefined;
    const directory = !!path && paths.get(path) === 'directory';
    const available = !!path && paths.has(path) && change !== 'delete';
    const type = 'threadId' in event ? 'thread' : event.kind === 'review' ? 'review'
      : directory || change === 'directory' ? 'directory' : 'file';
    const line = event.kind === 'edit' ? event.startLine || 1 : 1;
    const end = event.kind === 'edit' ? event.endLine || line : line;
    const date = event.kind === 'edit' ? event.updatedAt || event.createdAt : event.createdAt;
    const action = 'threadId' in event ? (thread && (() => model.onThread(thread)))
      : available ? () => model.onLocation(path, line, end, directory) : undefined;
    const items = section === 'review' && path ? pending.get(path) || [] : [];
    const description = join(detail, path && !available && change !== 'delete' && 'Unavailable');
    const content = <>
      <Icon kind={type} />
      <span className="event-copy"><strong>{title}</strong><small>{description}</small></span>
      {path && items.length > 0 && stats([path])}
    </>;
    const tooltip = join(path, title, description);
    return <div key={key} className={available && path === model.file ? 'event-row current' : 'event-row'}
      data-event-id={event.id} data-section={section}>
      {action ? <button className="event-card" onClick={action} title={tooltip}>{content}</button>
        : <div className="event-card" title={tooltip}>{content}</div>}
      {path && more(key, path, available, event.kind === 'edit'
        ? () => compare(group?.filter(item => item.path === path).map(item => item.id).join(',') || event.id)
        : undefined)}
      {!child && <Time value={date} identity={key} />}
      {path && reviewButton(items, 'Mark all current changes in ' + path + ' reviewed')}
    </div>;
  }

  function list(events: ActivityEvent[], section: Section) {
    return visibleEvents(events, model.summaries).map(event => {
      if (event.kind !== 'summary') return row(event, section);
      const key = section + ':' + event.id;
      const open = !model.collapsed.has(key);
      const { files, reviewable } = summaryFiles(event.events, pending, section === 'review');
      return <Fragment key={key}>
        <div className="event-row activity-summary" data-event-id={event.id} data-section={section}>
          <button className="event-card" aria-expanded={open} title={join(event.title, event.description)}
            onClick={() => model.onToggle(key)}>
            <Icon kind="summary" />
            <span className="event-copy"><strong>{event.title}</strong>
              <small>{event.actor} · {files.size} file{files.size === 1 ? '' : 's'} {reviewable.length > 0 && stats([...files.keys()])}</small>
            </span>
          </button>
          <Time value={event.createdAt} identity={key} />
          {reviewButton(reviewable, 'Mark ' + event.title + ' reviewed')}
        </div>
        {open && <div className="activity-summary-files">
          {[...files.values()].map(item => row(item, section, event.events))}
        </div>}
      </Fragment>;
    });
  }

  const history = model.showHistory ? historyEvents(model.events, model.pending, model.summaries) : [];
  const count = pending.size;
  const { undoId } = model;
  return <>
    <div className="activity-toolbar"><button className="compare-trigger" title="Compare changes · Since review" onClick={() => compare('')}>Compare ▾</button>
      <div>
        <button id="activity-all" aria-pressed={model.showHistory} onClick={() => model.onFilter(true)}>All</button>{' '}
        <button id="activity-pending" aria-pressed={!model.showHistory} onClick={() => model.onFilter(false)}>Pending{count ? ' ' + count : ''}</button>
      </div>
      {more('setup')}
    </div>
    <SessionList model={model} paths={paths} />
    <div className="activity-list" tabIndex={0} role="region" aria-label="Activity entries" onScroll={close}>
      {undoId && <div className="activity-section" role="status">Marked reviewed
        <button id="undo-review" disabled={model.busy} onClick={() => model.onReview({ kind: 'undo', id: undoId })}>Undo</button>
      </div>}
      {count ? <>
        <div className="activity-section">
          <button className="start-review" disabled={model.busy} onClick={model.onStartReview}>Start review · {count}</button>
          <button id="mark-reviewed" disabled={model.busy} onClick={() => model.onReview({ kind: 'all', items: model.pending })}>Mark all reviewed</button>
        </div>
        {list(model.pending, 'review')}
      </> : <div className="empty-panel">You’re caught up.</div>}
      {history.length > 0 && <><div className="activity-section">History</div>{list(history, 'history')}</>}
    </div>
    {comparison !== null && <Comparison project={model.project} edits={comparison} language={model.language}
      paths={paths} close={() => compare(null)} open={path => model.onLocation(path, 1, 1, false)} />}
    {menu && <ActivityMenu menu={menu} model={model} close={close} />}
  </>;
}

export function mountActivity(container: HTMLElement) {
  const root = createRoot(container);
  return {
    render(model: ActivityProps) { root.render(<ActivityPanel key={model.project} model={model} />); },
    unmount() { root.unmount(); },
  };
}
