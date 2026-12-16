import { useLayoutEffect, useRef } from 'react';
import type { Edit, SidebarResponses } from './sidebar-api';
import './review-panel.css';

export type Walk = {
  summaries: SidebarResponses['review']['summaries'];
  path: string;
  done: number;
  unconfirmed: boolean;
  index: number;
  hunks: number;
  message: string;
  canMark: boolean;
  canReload: boolean;
  act: (action: string, path?: string) => void;
};

type Props = {
  walk: Walk;
  pending: Map<string, Edit[]>;
  counts?: SidebarResponses['review']['counts'];
  busy: boolean;
};

export function ReviewPanel({ walk, pending, counts, busy }: Props) {
  const root = useRef<HTMLElement>(null);
  const files = [...pending.keys()];
  const position = files.indexOf(walk.path);
  const { act, hunks, index } = walk;
  const actions: Record<string, [string, string, boolean]> = {
    ArrowLeft: ['Previous file', '←', position > 0],
    ArrowRight: ['Next file', '→', position < files.length - 1],
    ArrowUp: ['Previous hunk', '↑', index > 0 && hunks > 0],
    ArrowDown: ['Next hunk', '↓', index + 1 < hunks],
    e: ['Edit file', 'E', walk.canMark],
    c: ['Comment on hunk', 'C', !!hunks],
    r: ['Mark file reviewed', 'R', walk.canMark],
    Escape: ['Exit review', 'Esc', true],
  };
  useLayoutEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    root.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [walk.path]);
  function button(key: string) {
    const [label, shortcut, enabled] = actions[key]!;
    return <button title={label + ' (' + shortcut + ')'} aria-label={label} aria-keyshortcuts={key}
      disabled={busy || !enabled} onClick={() => act(key)}>
      {!key.startsWith('Arrow') && label} <kbd>{shortcut}</kbd>
    </button>;
  }
  return <section className="review-walk" aria-label="Pending file review" tabIndex={-1} ref={root}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
      const key = event.key;
      if (!Object.hasOwn(actions, key) || (walk.unconfirmed && key !== 'Escape')) return;
      event.preventDefault();
      event.stopPropagation();
      if (actions[key]![2] && !busy && !(event.repeat && ['r', 'c', 'Escape'].includes(key))) act(key);
    }}>
    <header><strong>Review</strong>{button('Escape')}</header>
    {walk.unconfirmed ? <p role="status">Review saved. Waiting for the latest queue…</p> : <>
    <div className="walk-status" aria-live="polite">
      {walk.done} reviewed · {files.length} pending
      <progress aria-label="Review progress" value={walk.done} max={Math.max(1, walk.done + files.length)} />
    </div>
    {files.length ? <>
      <div className="walk-controls">
        <div>{button('ArrowLeft')}<span>{position < 0 ? 'Select file' : 'File ' + (position + 1) + ' of ' + files.length}</span>{button('ArrowRight')}</div>
        <div>{button('ArrowUp')}<span>{hunks ? 'Hunk ' + (index + 1) + ' of ' + hunks : 'Hunks'}</span>{button('ArrowDown')}</div>
      </div>
      {walk.message && <div className="walk-message" role="status">{walk.message}
        {walk.canReload && <button disabled={busy} onClick={() => act('select', walk.path)}>Reload review</button>}
      </div>}
      <nav aria-label="Pending files">
        {files.map(path => {
          const items = pending.get(path)!;
          const actors = [...new Set(items.map(item => item.actor))].join(', ');
          const count = counts?.[path];
          const groups = walk.summaries.filter(group => items.some(item => group.eventIds.includes(item.id)));
          return <button key={path} aria-current={walk.path === path} disabled={busy} onClick={() => act('select', path)}>
            <strong>{path}</strong>
            <small>{actors}{count && <span>+{count.added} <b>−{count.removed}</b></span>}</small>
            {groups.map(group => <small key={group.id} title={group.description}>{group.title}{path === walk.path && group.description && ' · ' + group.description}</small>)}
          </button>;
        })}
      </nav>
      <footer>
        <div>{button('e')}{button('c')}</div>{button('r')}
        <small>Shortcuts work here. Press Ctrl/⌘ + Alt + Y in the editor to return.</small>
      </footer>
    </> : <p role="status">No pending changes. You’re caught up.</p>}
    </>}
  </section>;
}
