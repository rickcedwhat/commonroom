import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useLayoutEffect, useRef, useState } from 'react';
import { FileIcon } from './file-tree';
import './search.css';

type Mode = 'files' | 'text';
type Result = { path: string; line?: number; column?: number; match?: string; before?: string; after?: string };
type Response = { results: Result[]; truncated: boolean };
type Actions = {
  search(mode: Mode, query: string, signal: AbortSignal): Promise<Response>;
  open(result: Result): void;
  prepare(): void;
  focusEditor(): void;
};
type Snapshot = { response: Response; index: number; collapsed: Set<string> };
type Props = {
  snapshot?: Snapshot;
  mode: Mode; initial: string; palette: boolean; actions: Actions;
  change(value: string): void; move(state?: Snapshot): void; close(): void; switchMode(mode: Mode): void;
};

function Search({ snapshot, mode, initial, palette, actions, change, move, close, switchMode }: Props) {
  const [query, setQuery] = useState(initial);
  const [response, setResponse] = useState<Response | undefined>(snapshot?.response);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState('');
  const [index, setIndex] = useState(snapshot?.index ?? 0);
  const [collapsed, collapse] = useState(snapshot?.collapsed ?? new Set<string>());
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const text = mode === 'text';
  const empty = text && !query;
  const results = response?.results ?? [];
  const visible = results.filter(item => !collapsed.has(item.path));
  const count = new Map<string, number>();
  for (const item of results) count.set(item.path, (count.get(item.path) ?? 0) + 1);
  const active = visible[index];

  useLayoutEffect(() => {
    if (empty || response) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const data = await actions.search(mode, query, signal);
        if (!signal.aborted) setResponse(data);
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : 'Search failed');
      }
    }, query ? 160 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [mode, query, actions, empty, response, revision]);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function update(value: string) {
    if (value === query) return;
    setResponse(undefined); setError(''); setIndex(0); collapse(new Set());
    setQuery(value); change(value);
  }
  function select(item: Result) {
    if (palette) close();
    else setIndex(visible.indexOf(item));
    actions.open(item);
  }
  const summary = error || (empty ? 'Search saved files' : !response ? 'Searching…' :
    !results.length ? (response.truncated ? 'No matches in scanned files' : 'No matches') :
    (text ? results.length + (results.length === 1 ? ' match in ' : ' matches in ') : '') +
    count.size + (count.size === 1 ? ' file' : ' files'));
  return <div className="project-search" onKeyDown={e => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); input.current?.focus();
      if (visible.length) setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length);
    }
    if (e.target === input.current && e.key === 'Enter' && active) { e.preventDefault(); select(active); }
  }}>
    <div className="search-modes">
      <button aria-pressed={!text} onClick={() => switchMode('files')}>{palette ? 'Files' : 'Explorer'}</button>
      <button aria-pressed={text} onClick={() => switchMode('text')}>{palette ? 'Text' : 'Search'}</button>
      {palette && text && <button className="move-results" onClick={() => move(response ? { response, index, collapsed } : undefined)}>Move to Explorer</button>}
      <button className="end-search" aria-label="Close search" onClick={close}>×</button>
    </div>
    <div className="search-field">
      <input ref={input} value={query} maxLength={256} autoComplete="off" spellCheck={false}
        aria-label={text ? 'Search project text' : 'Find a file'} placeholder={text ? 'Search saved files' : 'File name or path'}
        onChange={e => update(e.target.value)} />
      {query && <button aria-label="Clear search" onClick={() => { update(''); input.current?.focus(); }}>×</button>}
    </div>
    <div className="search-summary">
      <span role="status">{summary}{response?.truncated && ' · Limit reached. Refine search.'}</span>
      {!palette && !empty && <button aria-label="Refresh results" title="Refresh results" onClick={() => {
        setResponse(undefined); setError(''); setIndex(0); refresh(value => value + 1); input.current?.focus();
      }}>↻</button>}
    </div>
    <div ref={list} className="search-list">
      {Array.from(count, ([path, total]) => {
        const name = path.split('/').pop()!;
        const folder = path.slice(0, -name.length) || './';
        const folded = collapsed.has(path);
        const label = <><FileIcon name={name}/><strong>{name}</strong><small>{folder}</small></>;
        const items = results.filter(r => r.path === path);
        const preview = (s = '', prefix = false) => {
          if (palette || s.length <= 22) return s;
          return prefix ? '…' + s.slice(-21) : s.slice(0, 21) + '…';
        };
        return <div key={path}>
          {text && <button className="search-group" aria-expanded={!folded} title={path} onClick={() => {
            const next = new Set(collapsed);
            if (folded) next.delete(path); else next.add(path);
            collapse(next); setIndex(0);
          }}>{label}<span>{total}</span></button>}
          {!folded && items.map(item => <button key={item.line + '-' + item.column}
            className={text ? 'search-hit' : 'search-file'} aria-current={active === item}
            title={text ? path + ':' + item.line : path} onClick={() => select(item)}>
            {text ? <><small>{item.line}</small><code>{preview(item.before, true)}<mark>{item.match}</mark>{preview(item.after)}</code></> : label}
          </button>)}
        </div>;
      })}
    </div>
    <div className="search-keys">↑ ↓ Move &nbsp; ↵ Open &nbsp; Esc Back</div>
  </div>;
}

export function mountSearch(side: HTMLElement, dialog: HTMLDialogElement, actions: Actions) {
  const panel = createRoot(side), palette = createRoot(dialog);
  let sideQuery = '', panelVersion = 0;
  const queries = { files: '', text: '' };
  let origin: HTMLElement | null = null;
  const explorer = side.closest('aside')!;
  const focus = (el: HTMLElement) => {
    const input = el.querySelector('input');
    input?.focus(); input?.select();
  };
  function restore() {
    if (origin?.isConnected && origin.getClientRects().length) origin.focus();
    else actions.focusEditor();
  }
  function hidePanel() {
    flushSync(() => panel.render(null));
    explorer.classList.remove('searching');
  }
  function closePalette() {
    dialog.close();
    flushSync(() => palette.render(null));
  }
  let panelOrigin: HTMLElement | null = null;
  function showPanel(fromPalette = false, snapshot?: Snapshot) {
    if (!explorer.classList.contains('searching')) panelOrigin = dialog.open ? origin : document.activeElement as HTMLElement;
    actions.prepare();
    if (fromPalette) { sideQuery = queries.text; closePalette(); }
    if (matchMedia('(max-width:900px)').matches) explorer.classList.add('mobile-open');
    if (!explorer.classList.contains('searching') || fromPalette) {
      explorer.classList.add('searching');
      panelVersion++;
      flushSync(() => panel.render(<Search key={panelVersion} snapshot={snapshot} actions={actions} palette={false} mode="text" initial={sideQuery}
        change={q => { sideQuery = q; }} move={() => {}} close={() => {
          hidePanel();
          if (panelOrigin?.isConnected && panelOrigin.getClientRects().length && !explorer.contains(panelOrigin)) panelOrigin.focus();
          else actions.focusEditor();
          explorer.classList.remove('mobile-open');
        }} switchMode={next => next === 'files' ? hidePanel() : focus(side)} />));
    }
    focus(side);
  }
  function showPalette(next: Mode) {
    if (!dialog.open) {
      origin = document.activeElement as HTMLElement;
      dialog.showModal();
    }
    const mode = next;
    flushSync(() => palette.render(<Search key={mode} actions={actions} palette mode={mode} initial={queries[mode]}
      change={q => { queries[next] = q; }} move={state => showPanel(true, state)} close={() => { closePalette(); restore(); }}
      switchMode={showPalette} />));
    focus(dialog);
  }
  dialog.oncancel = e => { e.preventDefault(); closePalette(); restore(); };
  dialog.onclick = e => { if (e.target === dialog) { closePalette(); restore(); } };
  document.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing || document.querySelector('dialog[open]:not(#quick-open)')) return;
    const key = e.key.toLowerCase();
    if (key === 'p' && !e.shiftKey || key === 'f' && e.shiftKey) {
      e.preventDefault(); e.stopPropagation();
      if (key === 'p') showPalette('files');
      else {
        const move = dialog.querySelector<HTMLButtonElement>('.move-results');
        if (dialog.open && move) move.click();
        else { if (dialog.open) closePalette(); showPanel(); }
      }
    }
  }, true);
  return {
    quick: () => showPalette('files'), search: () => showPanel(),
    reset() { closePalette(); hidePanel(); sideQuery = queries.files = queries.text = ''; origin = null; },
  };
}
