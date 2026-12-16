import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Thread } from './sidebar-api';
import { pendingRequest, threadStatus, threadViews } from './threads.js';
import { Time } from './time-stamp';

type Filter = keyof ReturnType<typeof threadViews>;
type Scope = 'all' | 'file';
type Message = Thread['messages'][number];

interface ComposerDraft {
  reviewContext?: string;
  key: string;
  focusRequest: number;
  file: string;
  line: number;
  endLine: number;
  symbols: string[];
  choice: string;
  text: string;
  thread: string | null;
}

interface ThreadsModel {
  project: string;
  visible: boolean;
  file: string;
  threads: Thread[];
  selected: string | null;
  scope: Scope;
  filter: Filter;
  draft: ComposerDraft | null;
  scroll: Map<string, number>;
  unread: (thread: Thread) => Message[];
  replyDraft: (id: string) => string;
  posting: boolean;
  changingStatus: boolean;
  deleting: boolean;
  onDelete: (thread: Thread, message?: Message) => void;
  replySent: number;
  onRead: (thread: Thread, messages: Message[]) => void;
  onScope: (scope: Scope) => void;
  onFilter: (filter: Filter) => void;
  onOpen: (thread: Thread) => void;
  onBack: () => void;
  onStatus: (thread: Thread) => void;
  onReattach: (id: string) => void;
  onReplyText: (id: string, text: string) => void;
  onReply: (id: string) => void;
  onChoice: (value: string) => void;
  onComment: (text: string) => void;
  onRetarget: () => void;
  onDiscard: () => void;
  onPost: () => void;
  onPreview: () => void;
}

function location({ path, anchor }: Thread) {
  const label = anchor.uncertain ? 'Needs reattachment' : anchor.kind === 'symbol' ? anchor.symbol
    : anchor.kind === 'range' ? 'L' + anchor.line + '–' + anchor.endLine : 'L' + anchor.line;
  return path + ' · ' + label;
}

function Badge({ thread }: { thread: Thread }) {
  const status = threadStatus(thread);
  const tone = status === 'Answered' ? ' answered' : status === 'Resolved' ? ' resolved' : '';
  return <span className={'thread-badge' + tone}>{status}</span>;
}

function useConversationScroll(positions: Map<string, number>, key: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.scrollTop = positions.get(key) ?? el.scrollHeight;
    return () => { positions.set(key, el.scrollTop); };
  }, [positions, key]);
  return ref;
}

function Composer({ draft, model }: { draft: ComposerDraft; model: ThreadsModel }) {
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { input.current?.focus(); }, [draft.focusRequest]);
  const options = new Map([['line', 'Line ' + draft.line]]);
  if (draft.endLine > draft.line) options.set('range', 'Lines ' + draft.line + '–' + draft.endLine);
  for (const name of draft.symbols) options.set('symbol:' + name, name);
  return <div className="composer">
    <div className="composer-title">
      <strong>{draft.thread ? 'Reattach thread' : 'New comment'}</strong>
      <button className="icon-button" aria-label="Discard comment" title="Discard comment" disabled={model.posting} onClick={model.onDiscard}>×</button>
    </div>
    <div className="field-label">Attach to {draft.file}</div>
    {draft.reviewContext && <pre className="review-excerpt">{draft.reviewContext}</pre>}
    <div className="anchor-options">{[...options].map(([value, label]) =>
      <label key={value}><input type="radio" name="anchor" value={value} checked={draft.choice === value}
        onChange={() => model.onChoice(value)} /> {label}</label>)}</div>
    {!draft.thread && <textarea id="comment-input" aria-label="New comment" ref={input}
      placeholder="Ask a question or leave feedback" value={draft.text} onChange={e => model.onComment(e.target.value)} />}
    <div className="composer-foot">
      <button className="back-button" onClick={model.onRetarget}>Use current selection</button>
      <button className="primary-button" id="post-comment" disabled={model.posting}
        onClick={model.onPost}>{draft.thread ? 'Reattach' : 'Post thread'}</button>
    </div>
  </div>;
}

function ThreadCard({ thread, model }: { thread: Thread; model: ThreadsModel }) {
  const first = pendingRequest(thread) || thread.messages[0];
  const last = thread.messages.at(-1);
  if (!first || !last) return null;
  const draft = model.replyDraft(thread.id);
  const preview = draft ? 'Draft · ' + draft : first === last ? (thread.openingDeleted ? 'Reply by ' : 'Asked by ') + first.author : last.author + ' · ' + last.text;
  const label = location(thread);
  return <div className="timed-card">
    <button className="thread-card" data-thread={thread.id} onClick={() => model.onOpen(thread)}>
      <span className="thread-card-top">
        {model.unread(thread).length > 0 && <span className="unread-dot" aria-label="Unread" title="Unread" />}
        <small title={label}>{label}</small>
      </span>
      <strong>{first.text}</strong>
      <span className="thread-card-top">
        <Badge thread={thread} /><small className={draft ? 'draft-text' : ''}>{preview}</small>
        {thread.messages.length > 1 && <span>{thread.messages.length} msgs</span>}
      </span>
    </button>
    <Time value={last.createdAt} identity={'thread:' + thread.id} />
  </div>;
}

const filters: Record<Filter, string> = { open: 'Open', needs: 'Needs you', unread: 'Unread', resolved: 'Resolved' };

function Inbox({ model }: { model: ThreadsModel }) {
  const project = model.scope === 'all' || !model.file;
  const file = project ? null : model.file;
  const views = threadViews(model.threads, file, thread => model.unread(thread).length > 0);
  const rows = views[model.filter];
  const groups = [
    ['Needs your reply', rows.filter(pendingRequest)],
    ['Other conversations', rows.filter(thread => !pendingRequest(thread))],
  ] as const;
  const listKey = JSON.stringify([model.project, 'list', model.filter, file]);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    list.current!.scrollTop = model.scroll.get(listKey) ?? 0;
  }, [model.scroll, listKey]);
  return <>
    {model.draft && <Composer key={model.draft.key} draft={model.draft} model={model} />}
    <div className="inbox-head">
      <div className="inbox-scope"><strong>Threads</strong><div>
        <button id="scope-all" aria-pressed={project} onClick={() => model.onScope('all')}>Project</button>
        <button id="scope-file" aria-pressed={!project} disabled={!model.file} onClick={() => model.onScope('file')}>Current file</button>
      </div></div>
      <div className="thread-filters">{(Object.keys(filters) as Filter[]).map(key =>
        <button key={key} id={'filter-' + key} aria-pressed={model.filter === key} onClick={() => model.onFilter(key)}>
          {filters[key]}{views[key].length ? ' ' + views[key].length : ''}
        </button>)}</div>
    </div>
    {/* Each filter owns its scroll events. A shorter list cannot clamp the outgoing list. */}
    <div key={listKey} className="inbox-list" ref={list}
      onScroll={event => model.scroll.set(listKey, event.currentTarget.scrollTop)}>
      {!rows.length && <div className="empty-panel">No matching threads.</div>}
      {groups.map(([label, threads]) => threads.length > 0 && <Fragment key={label}>
        {groups[0][1].length > 0 && model.filter !== 'needs' &&
          <div className="thread-group">{label} · {threads.length}</div>}
        {threads.map(thread => <ThreadCard key={thread.id} thread={thread} model={model} />)}
      </Fragment>)}
    </div>
  </>;
}

function ThreadDetail({ model, thread }: { model: ThreadsModel; thread: Thread }) {
  const busy = model.deleting || model.posting || model.changingStatus;
  const resolved = thread.status === 'resolved';
  const [expanded, setExpanded] = useState(!!thread.anchor.uncertain);
  const ref = useConversationScroll(model.scroll, JSON.stringify([model.project, 'detail', thread.id]));
  const sent = useRef(model.replySent);
  useLayoutEffect(() => {
    if (sent.current !== model.replySent) {
      sent.current = model.replySent;
      ref.current!.scrollTop = ref.current!.scrollHeight;
    }
  }, [model.replySent, ref]);

  const unread = new Set(model.unread(thread));
  const { onRead, visible } = model;
  useLayoutEffect(() => {
    if (!visible) return;
    const root = ref.current!;
    const observer = new IntersectionObserver(entries => {
      if (document.hidden) return;
      const ids = new Set(entries.filter(e => e.isIntersecting && e.intersectionRect.height && e.target.isConnected)
        .map(e => e.target.getAttribute('data-unread')));
      const seen = thread.messages.filter(message => ids.has(message.id));
      if (seen.length) onRead(thread, seen);
    }, { root });
    function observe() {
      observer.disconnect();
      if (!document.hidden) root.querySelectorAll('[data-unread]').forEach(el => observer.observe(el));
    }
    observe();
    document.addEventListener('visibilitychange', observe);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', observe);
    };
  }, [ref, thread, onRead, visible]);

  return <div className="thread-detail">
    <div className="detail-head">
      <div className="thread-actions">
        <button className="back-button" onClick={model.onBack}>‹ Threads</button>
        <Badge thread={thread} />
        <button className="secondary-button" disabled={busy}
          onClick={() => model.onStatus(thread)}>{resolved ? 'Reopen' : 'Resolve'}</button>
      </div>
      {thread.anchor.uncertain ? <div className="thread-location">{location(thread)}</div>
        : <button className="back-button" onClick={() => model.onOpen(thread)}>{location(thread)} ↗</button>}
      <div className="discussion-tools">
      <details className="anchor-menu" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
        <summary>Anchor</summary>
        {thread.anchor.uncertain && <pre className="anchor-preview">{thread.anchor.snippet}</pre>}
        <button className="back-button" onClick={() => model.onReattach(thread.id)}>Reattach to editor selection</button>
      </details>
      <button className="delete-thread" disabled={busy} onClick={() => model.onDelete(thread)}>Delete thread</button>
      </div>
    </div>
    <div className="messages" ref={ref}>
      {thread.openingDeleted && <small className="removed-opening">Opening comment deleted</small>}
      {thread.messages.map(message => <div key={message.id} className="message"
        data-unread={unread.has(message) ? message.id : undefined}>
        <div className="message-meta"><strong>{message.author}</strong>
          {unread.has(message) && <span className="new-reply">Unread</span>}
          <Time value={message.createdAt} identity={'message:' + thread.id + ':' + message.id} />
          <button className="delete-comment" aria-label={'Delete comment by ' + message.author}
            disabled={busy} title="Delete comment" onClick={() => model.onDelete(thread, message)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
            </svg>
          </button>
        </div>
        <p>{message.text}</p>
        {message.chatId && <small>Linked to Codex chat {message.chatId.slice(0, 8)}</small>}
      </div>)}
    </div>
    {!resolved && <div className="reply-box">
      <textarea aria-label="Reply" id="reply-input" readOnly={model.deleting} placeholder="Write a reply…"
        value={model.replyDraft(thread.id)} onChange={e => model.onReplyText(thread.id, e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!busy) model.onReply(thread.id);
          }
        }} />
      <div className="thread-actions"><small>⌘/Ctrl + Enter</small>
        <button className="primary-button" disabled={busy} onClick={() => model.onReply(thread.id)}>Reply</button>
      </div>
    </div>}
  </div>;
}

function ThreadsPanel({ model }: { model: ThreadsModel }) {
  useLayoutEffect(() => { model.onPreview(); });
  const thread = model.threads.find(t => t.id === model.selected);
  return thread ? <ThreadDetail key={thread.id} model={model} thread={thread} /> : <Inbox model={model} />;
}

export function mountThreads(container: HTMLElement) {
  const root = createRoot(container);
  return {
    render(model: ThreadsModel) { root.render(<ThreadsPanel key={model.project} model={model} />); },
    unmount() { root.unmount(); },
  };
}
