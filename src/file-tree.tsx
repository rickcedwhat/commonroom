import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { KeyboardEvent } from 'react';
import { useRef, useEffect } from 'react';

interface Entry {
  type: 'directory' | 'file';
  name: string;
  path: string;
  children?: Entry[];
}

interface TreeProps {
  previews: boolean;
  entries: Entry[];
  current: string;
  pending: Set<string>;
  folders: Map<string, boolean>;
  open(path: string, keep: boolean): void;
  toggle: (path: string, open: boolean) => void;
}

const types = new Map([
  ['ts', 'TS'], ['tsx', 'TSX'], ['js', 'JS'], ['jsx', 'JSX'], ['mjs', 'JS'],
  ['json', '{}'], ['md', 'M↓'], ['css', '#'], ['html', '<>'], ['py', 'Py'],
  ['svg', '◇'], ['png', '◇'], ['jpg', '◇'], ['webp', '◇'],
]);

export function FileIcon({ name }: { name: string }) {
  const type = types.get(name.split('.').pop()!.toLowerCase());
  return <span aria-hidden="true" className="file-type" data-type={type}>{type ??
    <svg viewBox="0 0 16 16"><path d="M3 1.5h6l4 4v9H3zM9 2v4h4"/></svg>}</span>;
}

function Tree({ entries, pending, current, folders, previews, open: openFile, toggle }: TreeProps) {
  const pendingClick = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!previews) return;
    const cancel = () => window.clearTimeout(pendingClick.current);
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('keydown', cancel, true);
    window.addEventListener('resize', cancel);
    return () => {
      cancel();
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('keydown', cancel, true);
      window.removeEventListener('resize', cancel);
    };
  }, [previews]);
  const counts = new Map<string, number>();
  for (const path of pending) {
    for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) {
      const parent = path.slice(0, i);
      counts.set(parent, (counts.get(parent) ?? 0) + 1);
    }
  }
  function row(item: Entry, depth: number): React.ReactNode {
    const { name, path } = item;
    const label = <span className="tree-file-name">{name}</span>;
    if (item.type === 'file') {
      const changed = pending.has(path);
      return <button key={path} data-file={path} onClick={event => {
        const button = event.currentTarget;
        const keep = event.detail >= 2 || event.shiftKey;
        // In a drawer, opening on the first mouse click removes the double-click target.
        if (previews && !keep && event.detail === 1 && matchMedia('(max-width:900px)').matches &&
            (event.nativeEvent as PointerEvent).pointerType !== 'touch') {
          pendingClick.current = window.setTimeout(() => {
            if (button.isConnected && !inClosedFolder(button) && button.getClientRects().length) openFile(path, false);
          }, 400);
        } else openFile(path, keep);
      }} className={'tree-file' + (current === path ? ' active' : '')}
        aria-current={current === path ? 'page' : undefined} title={path + (changed ? ' · Pending review' : '')}>
        <FileIcon name={name}/>{label}
        {changed && <span className="change-dot" role="img" aria-label="Pending review"/>}
      </button>;
    }
    const open = folders.get(path) ?? depth < 2;
    const count = counts.get(path) ?? 0;
    const description = count + (count === 1 ? ' file pending review' : ' files pending review');
    return <details key={path} className="folder" data-folder={path} open={open}>
      <summary title={path + (count ? ' · ' + description : '')} onClick={event => {
        event.preventDefault();
        toggle(path, !open);
      }}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M1.5 12V3a1 1 0 0 1 1-1H6l2 2h5a1 1 0 0 1 1 1v1"/>
          <path d={open ? 'M1.5 12l2-5h12l-2 6h-11z' : 'M14 6v6a1 1 0 0 1-1 1H2.5l-1-1'}/>
        </svg>{label}
        {count > 0 && <span className="folder-count" role="img" aria-label={description}>{count}</span>}
      </summary>
      <div className="folder-children">{item.children?.map(child => row(child, depth + 1))}</div>
    </details>;
  }
  return <div onKeyDown={navigate}>{entries.map(item => row(item, 0))}</div>;
}

// Closed details can retain layout rectangles for their hidden children.
export function inClosedFolder(row: Element) {
  return !!row.closest('details:not([open]) > .folder-children');
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  const row = event.target as HTMLElement;
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !event.key.startsWith('Arrow')) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('summary, [data-file]'))
    .filter(el => !inClosedFolder(el));
  const index = rows.indexOf(row);
  if (index < 0) return;
  event.preventDefault();
  const folder = row.closest('details');
  if (event.key === 'ArrowDown') rows[index + 1]?.focus();
  if (event.key === 'ArrowUp') rows[index - 1]?.focus();
  if (event.key === 'ArrowRight' && row.matches('summary')) {
    if (!folder?.open) row.click();
    else folder.querySelector<HTMLElement>('.folder-children summary, .folder-children [data-file]')?.focus();
  }
  if (event.key === 'ArrowLeft') {
    if (row.matches('summary') && folder?.open) row.click();
    else row.closest('.folder-children')?.parentElement?.querySelector('summary')?.focus();
  }
}

export function mountFileTree(container: HTMLElement) {
  const root = createRoot(container);
  // Reveal and project switching read the new rows immediately after rendering.
  return (props: TreeProps) => flushSync(() => root.render(<Tree {...props}/>));
}
