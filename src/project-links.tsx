import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { confirmAction } from './confirm.js';

type Link = { id: string; name: string; url: string };
type Preferences = { links: Link[]; pins: string[]; collapsed: boolean };
type Dialog = { kind: 'edit'; link?: Link } | { kind: 'replace'; link: Link };

function destination(value: string) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Incomplete or invalid URL. */ }
}

function read(raw: string | null): Preferences {
  const empty = { links: [], pins: [], collapsed: false };
  try {
    const data = JSON.parse(raw ?? 'null');
    if (!Array.isArray(data?.links) || !Array.isArray(data.pins)) return empty;
    const ids = new Set<string>();
    const links = data.links.filter((item: Link) => {
      if (typeof item?.id !== 'string' || ids.has(item.id) || typeof item.name !== 'string' ||
        !item.name.trim() || typeof item.url !== 'string' || !destination(item.url)) return false;
      ids.add(item.id);
      return true;
    });
    const pins = [...new Set<string>(data.pins)].filter(id => ids.has(id)).slice(0, 2);
    return { links, pins, collapsed: data.collapsed === true };
  } catch { return empty; }
}

const shapes = {
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  external: 'M6 18 18 6M7 6h11v11',
  edit: 'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
  pin: 'm14 3 7 7-4 1-5 6v4l-9-9h4l6-5zM8 16l-5 5',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  back: 'M20 12H4m7-7-7 7 7 7',
  add: 'M12 4v16M4 12h16',
};

function Icon({ name }: { name: keyof typeof shapes }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={shapes[name]}/></svg>;
}

function LinkDialog({ dialog, pinned, close, save, replace, remove }: {
  dialog: Dialog; pinned: Link[]; close: () => void; save: (link: Link) => void;
  replace: (id: string) => void; remove: (link: Link) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const link = dialog.link;
  return <dialog ref={ref} className="link-dialog" aria-labelledby="link-heading"
    onCancel={event => { event.preventDefault(); close(); }}>
    {dialog.kind === 'replace' ? <>
      <h2 id="link-heading">Pin {dialog.link.name}</h2>
      <p>Which shortcut should this replace?</p>
      {pinned.map(item => <button className="replace-pin" key={item.id} onClick={() => replace(item.id)}>{item.name}</button>)}
      <footer><button onClick={close}>Cancel</button></footer>
    </> : <form onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const name = form.querySelector('input[name=name]') as HTMLInputElement;
      const address = form.querySelector('input[name=url]') as HTMLInputElement;
      const url = destination(address.value);
      if (!name.value.trim() || !url) {
        const invalid = name.value.trim() ? address : name;
        invalid.setCustomValidity(invalid === name ? 'Enter a name.' : 'Use an HTTP or HTTPS URL without credentials.');
        invalid.reportValidity();
        invalid.setCustomValidity('');
        return;
      }
      save({ id: link?.id ?? crypto.randomUUID(), name: name.value.trim(), url: url.href });
    }}>
      <h2 id="link-heading">{link ? 'Edit project link' : 'Add project link'}</h2>
      <label>Name<input required name="name" defaultValue={link?.name} maxLength={80} placeholder="Web app"/></label>
      <label>URL<input required name="url" type="url" defaultValue={link?.url} placeholder="http://localhost:5173"/></label>
      <footer>
        {link && <button type="button" className="remove-link" onClick={() => remove(link)}>Remove</button>}
        <button type="button" onClick={close}>Cancel</button>
        <button className="save-link">{link ? 'Save' : 'Add link'}</button>
      </footer>
    </form>}
  </dialog>;
}

function ProjectLinks({ project, report }: { project: string; report: (text: string) => void }) {
  const key = 'commonroom-links:' + project;
  const [raw, setRaw] = useState(() => {
    try { return localStorage.getItem(key); } catch { return null; }
  });
  const prefs = read(raw);
  const { links, pins, collapsed } = prefs;
  const pinned = pins.map(id => links.find(item => item.id === id)!);
  const [full, setFull] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const host = useRef<HTMLDivElement>(null);
  const viewAll = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const offset = useRef(0);
  const wasFull = useRef(false);
  useLayoutEffect(() => {
    if (full) back.current?.focus();
    else if (wasFull.current) {
      const tree = document.getElementById('file-tree');
      if (tree) tree.scrollTop = offset.current;
      const previous = restore.current;
      (previous?.getClientRects().length ? previous : viewAll.current)?.focus({ preventScroll: true });
    }
    wasFull.current = full;
  }, [full]);
  useLayoutEffect(() => {
    function remember(event: FocusEvent) {
      if (event.target instanceof HTMLElement && event.target.closest('#file-tree')) restore.current = event.target;
    }
    document.addEventListener('focusin', remember);
    function refresh(event: StorageEvent) {
      if (event.key !== key && event.key !== null) return;
      // Don't dismiss an editor while the user is typing. A write checks its snapshot.
      if (!dialog) setRaw(localStorage.getItem(key));
    }
    if (!dialog) {
      try { setRaw(localStorage.getItem(key)); } catch { /* Storage is unavailable. */ }
    }
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      document.removeEventListener('focusin', remember);
    };
  }, [key, dialog]);

  function write(changes: Partial<Preferences>, focusAfter: HTMLButtonElement | null = null) {
    if (!host.current?.isConnected) return;
    try {
      const latest = localStorage.getItem(key);
      if (latest !== raw) {
        setRaw(latest);
        setDialog(undefined);
        report('Project links changed in another window. Please try again.');
        return;
      }
      const next = JSON.stringify({ ...prefs, ...changes });
      localStorage.setItem(key, next);
      const commit = () => {
        setRaw(next);
        setDialog(undefined);
      };
      // First pin and removal unmount the opener. Focus a surviving control after the dialog closes.
      if (focusAfter) {
        flushSync(commit);
        if (focusAfter.isConnected) focusAfter.focus();
      } else commit();
    } catch { report('Could not save project links in this browser.'); }
  }

  async function remove(link: Link) {
    if (await confirmAction({ title: 'Remove project link?', path: link.name, quote: link.url,
      detail: 'This removes the shortcut from this project in this browser.', action: 'Remove link' })) {
      write({ links: links.filter(item => item.id !== link.id), pins: pins.filter(id => id !== link.id) }, back.current);
    }
  }

  function row(link: Link) {
    const url = destination(link.url)!;
    const isPinned = pins.includes(link.id);
    const pinLabel = (isPinned ? 'Unpin ' : 'Pin ') + link.name;
    return <div key={link.id} className="project-link">
      <a href={url.href} target="_blank" rel="noopener noreferrer" title={url.href}>
        <span className="link-symbol"><Icon name="link"/></span>
        <span><strong>{link.name}</strong><small>{url.host + (url.pathname === '/' ? '' : url.pathname)}</small></span>
        {!full && <Icon name="external"/>}
      </a>
      {full && <>
        <button title={'Edit ' + link.name} aria-label={'Edit ' + link.name}
          onClick={() => setDialog({ kind: 'edit', link })}><Icon name="edit"/></button>
        <button title={pinLabel} aria-label={pinLabel} aria-pressed={isPinned} onClick={() => {
          if (isPinned) write({ pins: pins.filter(id => id !== link.id) });
          else if (pins.length === 2) setDialog({ kind: 'replace', link });
          else write({ pins: [...pins, link.id], collapsed: false });
        }}><Icon name="pin"/></button>
      </>}
    </div>;
  }
  const add = <button className="add-link" onClick={() => setDialog({ kind: 'edit' })}><Icon name="add"/>Add link</button>;
  return <div ref={host} className={full ? 'links-full' : 'links-dock'} onKeyDown={event => {
    if (event.key === 'Escape' && full && !dialog) { event.preventDefault(); setFull(false); }
  }}>
    {full ? <>
      <div className="links-header"><button id="back-to-files" ref={back} aria-label="Back to files" title="Back to files"
        onClick={() => setFull(false)}><Icon name="back"/></button>Project links</div>
      <div className="links-list">{links.map(row)}{add}</div>
    </> : <>
      <div className="links-header">
        <button aria-expanded={!collapsed} onClick={() => write({ collapsed: !collapsed })}>
          <Icon name={collapsed ? 'right' : 'down'}/>Project links</button>
        <button ref={viewAll} onClick={() => {
          offset.current = document.getElementById('file-tree')?.scrollTop ?? 0;
          setFull(true);
        }}>View all</button>
      </div>
      {!collapsed && (pinned.length ? pinned.map(row) : links.length ?
        <small>Pin links from View all</small> : add)}
    </>}
    {dialog && <LinkDialog dialog={dialog} pinned={pinned} close={() => setDialog(undefined)}
      remove={remove} replace={id => write({ pins: pins.map(pin => pin === id ? dialog.link!.id : pin), collapsed: false })}
      save={link => write(dialog.link ? { links: links.map(item => item.id === link.id ? link : item) }
        : { links: [...links, link], pins: pins.length < 2 ? [...pins, link.id] : pins, collapsed: false }, viewAll.current)}/>}
  </div>;
}

export function mountProjectLinks(container: HTMLElement, report: (message: string) => void) {
  const root = createRoot(container);
  let mounted: string | undefined;
  return (project: string) => {
    if (project === mounted) return;
    mounted = project;
    flushSync(() => root.render(<ProjectLinks key={project} project={project} report={report}/>));
  };
}
