import { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { bulkTargets, canBulkClose } from './tabs.js';

type FileAction = 'create-file' | 'create-directory' | 'rename' | 'delete';
type Kind = 'file' | 'directory' | 'root';
type Tab = {
  path: string;
  pinned?: boolean;
  preview?: boolean;
  writing?: boolean;
  conflict?: boolean;
  loadPromise?: Promise<unknown> | null;
  model?: { getValue(): string };
  savedContent?: string;
};
type Target = { type: 'tab'; tab: Tab } | { type: Kind; path: string };
type Menu = { target: Target; x: number; y: number };
type Action = { label: string; id?: FileAction; disabled?: boolean; run(): void | Promise<void> };
interface Workspace {
  tabs(): Tab[];
  active(): Tab | undefined;
  close(path: string): Promise<void>;
  changed(): void;
  file(action: FileAction, path: string, type: Kind): void;
}

function actionsFor(target: Target, workspace: Workspace): Action[] {
  if (target.type !== 'tab') {
    const { path, type } = target;
    const item = (id: FileAction, label: string) => ({ label, id, run: () => workspace.file(id, path, type) });
    return [
      ...(type === 'file' ? [] : [item('create-file', 'New File'), item('create-directory', 'New Folder')]),
      ...(type === 'root' ? [] : [item('rename', 'Rename'), item('delete', 'Move to Trash')]),
    ];
  }
  const { tab } = target;
  const { tabs, active, close, changed } = workspace;
  const bulk = (mode: 'others' | 'right' | 'all', label: string) => ({
    label, disabled: bulkTargets(tabs(), tab, mode).length === 0,
    async run() {
      const candidates: Tab[] = bulkTargets(tabs(), tab, mode);
      const selected = active();
      // Closing the active file opens its neighbor. Leave it until last.
      candidates.sort((a, b) => Number(a === selected) - Number(b === selected));
      for (const item of candidates) {
        if (tabs().includes(item) && canBulkClose(item)) await close(item.path);
      }
    },
  });
  return [
    ...(tab.preview ? [{ label: 'Keep Open', run() { tab.preview = false; changed(); } }] : []),
    { label: tab.pinned ? 'Unpin' : 'Pin', run() {
      tab.preview = false;
      tab.pinned = !tab.pinned;
      tabs().sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
      changed();
    } },
    { label: 'Close', run: () => close(tab.path) },
    bulk('others', 'Close Others'), bulk('right', 'Close to the Right'), bulk('all', 'Close All'),
  ];
}

interface Props {
  trigger(target: Target): Element | undefined | null;
  menu: Menu;
  actions: Action[];
  choose(action: Action): void;
  dismiss(restore?: boolean): void;
}

function WorkspaceMenu({ menu, actions, choose, dismiss, trigger }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const tabs = menu.target.type === 'tab';
  useLayoutEffect(() => {
    const el = ref.current!;
    function place() {
      el.style.left = Math.max(0, Math.min(menu.x, innerWidth - el.offsetWidth - 8)) + 'px';
      el.style.top = Math.max(0, Math.min(menu.y, innerHeight - el.offsetHeight - 8)) + 'px';
    }
    function resize() {
      if (!tabs && !trigger(menu.target)?.getClientRects().length) {
        dismiss();
        return;
      }
      place();
    }
    function outside(event: Event) {
      if (event.target instanceof Node && !el.contains(event.target)) dismiss();
    }
    place();
    el.querySelector('button')?.focus({ preventScroll: true });
    window.addEventListener('resize', resize);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    return () => {
      window.removeEventListener('resize', resize);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [menu, dismiss, tabs, trigger]);

  return <div ref={ref} className="explorer-menu workspace-menu" id={tabs ? undefined : 'explorer-menu'}
    role="menu" aria-label={tabs ? 'File tab actions' : 'Explorer actions'} onKeyDown={event => {
      const key = event.key;
      if (key === 'Escape') { event.preventDefault(); dismiss(true); return; }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
      event.preventDefault();
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
      const i = items.findIndex(button => button === event.target);
      const next = i + (key === 'ArrowUp' ? -1 : 1);
      items[key === 'Home' ? 0 : key === 'End' ? items.length - 1 : (next + items.length) % items.length]?.focus();
    }}>
    {actions.map(action => <button key={action.label} type="button" role="menuitem" data-fs-action={action.id}
      disabled={action.disabled} onClick={() => choose(action)}>{action.label}</button>)}
    {tabs && <small className="tab-menu-hint">Bulk close keeps pinned, unsaved, busy and conflicted tabs.</small>}
  </div>;
}

export function mountMenus(container: HTMLElement, strip: HTMLElement, tree: HTMLElement, add: HTMLElement, workspace: Workspace) {
  const root = createRoot(container);
  let current: Menu | null = null;
  function trigger(target: Target) {
    if (target.type === 'root') return add;
    if (target.type === 'tab') return Array.from(strip.querySelectorAll<HTMLElement>('[data-tab]'))
      .find(el => el.dataset.tab === target.tab.path);
    const row = Array.from(tree.querySelectorAll<HTMLElement>('[data-file], [data-folder]'))
      .find(el => (target.type === 'file' ? el.dataset.file : el.dataset.folder) === target.path);
    return target.type === 'file' ? row : row?.querySelector('summary');
  }
  function dismiss(restore = false) {
    if (!current) return;
    const { target } = current;
    current = null;
    flushSync(() => root.render(null));
    if (restore) (trigger(target) ?? add).focus();
  }
  async function choose(action: Action) {
    if (!current) return;
    const { target } = current;
    dismiss();
    if (target.type === 'tab' && !workspace.tabs().includes(target.tab)) return;
    await action.run();
    if (target.type === 'tab' && document.activeElement === document.body) {
      const tab = workspace.tabs().includes(target.tab) ? target.tab : workspace.active();
      if (tab) trigger({ type: 'tab', tab })?.focus();
    }
  }
  function refresh() {
    const menu = current;
    if (!menu) return;
    const { target } = menu;
    if (target.type === 'tab' ? !workspace.tabs().includes(target.tab) : !trigger(target)) {
      dismiss(true);
      return;
    }
    flushSync(() => root.render(<WorkspaceMenu menu={menu} actions={actionsFor(target, workspace)}
      choose={choose} dismiss={dismiss} trigger={trigger}/>));
    if (document.activeElement === document.body || container.querySelector('button:disabled:focus'))
      container.querySelector('button')?.focus();
  }
  function show(target: Target, origin: HTMLElement, pointer?: MouseEvent) {
    const rect = origin.getBoundingClientRect();
    current = { target, x: pointer?.clientX ?? rect.left, y: pointer?.clientY ?? rect.bottom };
    refresh();
  }
  function open(event: KeyboardEvent | MouseEvent) {
    if (!(event.target instanceof Element)) return;
    const pointer = event instanceof MouseEvent ? event : undefined;
    if (event instanceof KeyboardEvent && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    if (event.currentTarget === strip) {
      const button = event.target.closest('.file-tab')?.querySelector<HTMLElement>('[data-tab]');
      const tab = workspace.tabs().find(item => item.path === button?.dataset.tab);
      if (!button || !tab) return;
      event.preventDefault();
      show({ type: 'tab', tab }, button, pointer);
    } else {
      const file = event.target.closest<HTMLElement>('[data-file]');
      const folder = event.target.closest<HTMLElement>('[data-folder]');
      if (!pointer && !file && !folder) return;
      event.preventDefault();
      show({ type: file ? 'file' : folder ? 'directory' : 'root', path: file?.dataset.file ?? folder?.dataset.folder ?? '' },
        file ?? folder?.querySelector('summary') ?? add, pointer);
    }
  }
  for (const host of [tree, strip]) {
    host.addEventListener('contextmenu', open);
    host.addEventListener('keydown', open);
  }
  add.addEventListener('click', () => show({ type: 'root', path: '' }, add));
  return { dismiss, refresh, trigger };
}
