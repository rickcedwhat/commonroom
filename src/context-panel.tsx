import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ContextNote } from './sidebar-api';
import './context-panel.css';

type Action = 'edit' | 'supersede' | 'archive';
type Draft = { title: string; text: string; target?: ContextNote; action?: Action };
type Model = {
  project: string;
  notes: ContextNote[];
  draft: Draft;
  busy: boolean;
  change: (draft: Draft) => void;
  submit: (draft: Draft) => void;
  loadHistory: () => Promise<{ notes: ContextNote[] }>;
};

const stamp = (date: string) => new Date(date).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
const status = { active: 'Current', archived: 'Archived', superseded: 'Superseded' };

function Wording({ note }: { note: ContextNote }) {
  return <>
    <small>{note.editedBy || note.author} · {stamp(note.editedAt || note.createdAt)}{note.editedAt && ' · Edited'}</small>
    <strong>{note.title}</strong>
    <p>{note.text}</p>
  </>;
}

function History({ model, focus }: { model: Model; focus: string }) {
  const [notes, setNotes] = useState<ContextNote[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const signature = JSON.stringify(model.notes.map(note => [note.id, note.revision]));
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setError('');
    model.loadHistory().then(result => {
      if (live) setNotes(result.notes.slice().reverse());
    }).catch(error => { if (live) setError(error.message); });
    return () => { live = false; };
  }, [signature, retry]);
  function jump(id: string) {
    const card = Array.from(list.current?.querySelectorAll('article') || []).find(el => el.dataset.note === id);
    card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: 'nearest' });
  }
  useEffect(() => { if (focus && notes) jump(focus); }, [focus, !!notes]);
  if (error) return <p role="alert">{error} <button onClick={() => setRetry(retry + 1)}>Retry</button></p>;
  if (!notes) return <p role="status">Loading history…</p>;
  const byId = new Map(notes.map(note => [note.id, note]));
  function link(id: string, label: string) {
    const other = byId.get(id);
    return other && <button className="context-link" onClick={() => jump(id)}>
      {label} · {other.title} ({status[other.status]})
    </button>;
  }
  return <div ref={list}>
    {!notes.length && <p>No history yet.</p>}
    {notes.map(note => <article className="context-card" key={note.id} data-note={note.id} tabIndex={-1}>
      <b data-status={note.status}>{status[note.status]}</b>
      <Wording note={note} />
      {note.closedAt && <small>{status[note.status]} by {note.closedBy} · {stamp(note.closedAt)}</small>}
      {note.replacedBy && link(note.replacedBy, 'Replaced by')}
      {note.supersedes && link(note.supersedes, 'Replaces')}
      {!!note.history?.length && <details>
        <summary>Earlier versions ({note.history.length})</summary>
        {note.history.slice().reverse().map(version =>
          <div className="context-version" key={version.revision}><Wording note={version} /></div>)}
      </details>}
    </article>)}
  </div>;
}

function ContextPanel({ model }: { model: Model }) {
  const [history, showHistory] = useState<string | null>(null);
  const { draft, change, submit, busy, notes } = model;
  const { target, action } = draft;
  const latest = target && notes.find(note => note.id === target.id);
  const stale = target && target.revision !== latest?.revision;
  const archive = action === 'archive';
  const label = archive ? 'Archive note' : action === 'edit' ? 'Save changes' : action === 'supersede' ? 'Replace note' : 'Add context';
  return <>
    <header>
      <button aria-pressed={history === null} onClick={() => showHistory(null)}>Current · {notes.length}</button>
      <button aria-pressed={history !== null} onClick={() => showHistory('')}>History</button>
    </header>
    {history !== null ? <History model={model} focus={history} /> : <>
      {!target && <>
        <p>Current guidance shared with agents</p>
        {notes.slice().reverse().map(note => <article className="context-card" key={note.id}>
          <Wording note={note} />
          {(note.supersedes || note.editedAt) && <button className="context-link"
            onClick={() => showHistory(note.id)}>{note.supersedes ? 'View replacement history' : 'View versions'}</button>}
          <footer>{(['edit', 'supersede', 'archive'] as const).map(kind =>
            <button key={kind} disabled={busy} onClick={() => change({
              action: kind, target: note, title: note.title, text: note.text,
            })}>{kind === 'edit' ? 'Edit' : kind === 'supersede' ? 'Replace' : 'Archive'}</button>)}</footer>
        </article>)}
      </>}
      <form key={target?.id || 'new'} className="context-composer" onSubmit={event => {
        event.preventDefault();
        if (!stale && !busy) submit(draft);
      }}>
        {target && <>
          <strong>{archive ? 'Archive' : action === 'edit' ? 'Edit' : 'Replace'} · {target.title}</strong>
          {archive && <><p>{target.text}</p><p>Agents will stop receiving this note. Its wording stays in History.</p></>}
          {action === 'supersede' && <p>Publish new guidance and link the original note in History.</p>}
        </>}
        {!archive && <>
          <input id="context-title" maxLength={160} placeholder="Decision, constraint or goal" aria-label="Context note title"
            required autoFocus={!!target} value={draft.title} onChange={e => change({ ...draft, title: e.target.value })} />
          <textarea id="context-text" maxLength={5000} placeholder="What should you and agents remember?" aria-label="Context note text"
            required value={draft.text} onChange={e => change({ ...draft, text: e.target.value })} />
        </>}
        {stale && <div role="alert">This note changed. Your draft has been kept.
          {latest ? <><Wording note={latest} />{!archive && <button type="button" onClick={() => change({ ...draft, target: latest })}>
            Apply my draft to this version</button>}</> : <p>This note is no longer current. Check History.</p>}
        </div>}
        <footer>
          {target && <button type="button" disabled={busy} onClick={() => change({ title: '', text: '' })}>Cancel</button>}
          <button id="add-context" className="primary-button" disabled={busy || !!stale || !draft.title.trim() || !draft.text.trim()}>{label}</button>
        </footer>
      </form>
    </>}
  </>;
}

export function mountContext(container: HTMLElement) {
  const root = createRoot(container);
  return {
    render(model: Model) { root.render(<ContextPanel key={model.project} model={model} />); },
    unmount() { root.unmount(); },
  };
}
