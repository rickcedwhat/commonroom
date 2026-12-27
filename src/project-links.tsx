import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { AgentLinks, invalidateLink, withCurrentLinks } from './agent-links';
import type { ConfirmAction } from './workspace-feedback';
import { useDashboard, type Destination, type Service } from './dashboard';

type Link = { id: string; name: string; url: string };
type Row = Link & { imported?: boolean; service?: Service };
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
    const pins = [...new Set<string>(data.pins)].filter(id => typeof id === 'string' && (ids.has(id) || id.startsWith('dashboard:'))).slice(0, 2);
    return { links, pins, collapsed: data.collapsed === true };
  } catch { return empty; }
}

const shapes = {
  server: 'M3 4h18v6H3zM3 14h18v6H3zM7 7h1M7 17h1',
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
  dialog: Dialog; pinned: Link[]; close: () => void; save: (link: Link) => Promise<string | undefined>;
  replace: (id: string) => void; remove: (link: Link) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  async function submit(action: () => Promise<string | void>) {
    if (saving) return;
    setSaving(true);
    try { setProblem(await action() || ''); }
    catch { setProblem('Could not verify agent access. Please retry.'); }
    finally { setSaving(false); }
  }
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const link = dialog.link;
  return <dialog ref={ref} className="link-dialog" aria-labelledby="link-heading"
    onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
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
      void submit(() => save({ id: link?.id ?? crypto.randomUUID(), name: name.value.trim(), url: url.href }));
    }}>
      <h2 id="link-heading">{link ? 'Edit project link' : 'Add project link'}</h2>
      <label>Name<input disabled={saving} required name="name" defaultValue={link?.name} maxLength={80} placeholder="Web app"/></label>
      <label>URL<input disabled={saving} required name="url" type="url" defaultValue={link?.url} placeholder="http://localhost:5173"/></label>
      {link && <p>Editing or removing this link stops sharing it with agents.</p>}
      {problem && <p role="alert">{problem}</p>}
      <footer>
        {link && <button disabled={saving} type="button" className="remove-link" onClick={() => submit(() => remove(link))}>Remove</button>}
        <button disabled={saving} type="button" onClick={close}>Cancel</button>
        <button disabled={saving} className="save-link">{link ? 'Save' : 'Add link'}</button>
      </footer>
    </form>}
  </dialog>;
}

function ProjectLinks({ project, scope, report, confirmAction }: { confirmAction: ConfirmAction; project: string; scope: string; report: (text: string) => void }) {
  const key = 'commonroom-checkout-links:' + scope;
  const [raw, setRaw] = useState(() => {
    try { return localStorage.getItem(key); } catch { return null; }
  });
  const source = { project, scope, key, raw };
  const prefs = read(raw);
  const { links, collapsed } = prefs;
  const { snapshot, busy, failure, start, offline } = useDashboard(project, scope);
  // Imported destinations are read-only. Keep the user's label and edit controls on duplicates.
  const rows = new Map<string, Row>();
  const identity = (href: string) => {
    const url = new URL(href);
    if (url.hostname === '127.0.0.1') url.hostname = 'localhost';
    return url.href;
  };
  // Older preferences can contain multiple saved names for one loopback URL.
  // Prefer the first explicit pin, then the first saved link.
  const rank = (id: string) => {
    const index = prefs.pins.indexOf(id);
    return index < 0 ? Infinity : index;
  };
  for (const link of links) {
    const key = identity(link.url);
    const existing = rows.get(key);
    if (!existing || rank(link.id) < rank(existing.id)) rows.set(key, link);
  }
  function addImported(item: Destination, service?: Service) {
    const key = identity(item.url);
    const existing = rows.get(key);
    if (existing && !service) return;
    const link = existing ?? { id: 'dashboard:' + key, name: item.name, url: item.url, imported: true };
    rows.set(key, service ? { ...link, service } : link);
  }
  snapshot?.services.forEach(service => addImported(service, service));
  snapshot?.links.forEach(link => addImported(link));
  const all = [...rows.values()];
  const servers = all.filter(link => link.service);
  const shortcuts = all.filter(link => !link.service);
  const aliases = new Map(links.map(link => [link.id, rows.get(identity(link.url))!.id]));
  for (const [key, row] of rows) aliases.set('dashboard:' + key, row.id);
  const pins = raw === null ? servers.slice(0, 2).map(link => link.id) :
    [...new Set(prefs.pins.filter(id => !snapshot?.connected || offline || aliases.has(id))
      .map(id => aliases.get(id) ?? id))];
  // Missing imports still occupy a slot until the dashboard confirms removal.
  const slots = pins.map((id, index) => all.find(link => link.id === id) ??
    { id, name: 'Unavailable shortcut ' + (index + 1), url: '' });
  const pinned = slots.filter(link => link.url);
  const [access, setAccess] = useState(false);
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
      const next = JSON.stringify({ ...prefs, pins, ...changes });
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
      await withCurrentLinks(source, async () => {
        await invalidateLink(source, link.id);
        write({ links: links.filter(item => item.id !== link.id), pins: pins.filter(id => id !== link.id) }, back.current);
      });
    }
  }

  function row(link: Row) {
    const url = destination(link.url)!;
    const service = link.service;
    const status = !service ? undefined : offline ? 'Unknown' : busy === service.id ? 'Starting' : service.status;
    const reachable = !status || status === 'Running' || status === 'External' || (offline && !link.imported);
    const isPinned = pins.includes(link.id);
    const pinLabel = (isPinned ? 'Unpin ' : 'Pin ') + link.name;
    const label = <>
      <span className="link-symbol"><Icon name={service ? "server" : "link"}/></span>
      <span><strong>{link.name}</strong><small>{service ?
        <><i className="server-dot" data-state={status}/>{status} · {service.port}</> :
        url.host + (url.pathname === '/' ? '' : url.pathname)}</small></span>
      {!full && reachable && <Icon name="external"/>}
    </>;
    return <div key={link.id} className="project-link">
      {reachable ? <a href={url.href} target="_blank" rel="noopener noreferrer" title={url.href}>{label}</a> :
        <div className="server-label" title={link.name + ' · ' + status + ' · ' + service?.port}>{label}</div>}
      {service?.canStart && status === 'Stopped' &&
        <button className="start-service" disabled={!!busy} aria-label={'Start ' + link.name}
          onClick={() => start(service)}>Start</button>}
      {full && <>
        {!link.imported && <button title={'Edit ' + link.name} aria-label={'Edit ' + link.name}
          onClick={() => setDialog({ kind: 'edit', link })}><Icon name="edit"/></button>}
        <button title={pinLabel} aria-label={pinLabel} aria-pressed={isPinned} onClick={() => {
          if (isPinned) write({ pins: pins.filter(id => id !== link.id) });
          else if (pins.length === 2) setDialog({ kind: 'replace', link });
          else write({ pins: [...pins, link.id], collapsed: false });
        }}><Icon name="pin"/></button>
      </>}
    </div>;
  }
  const message = <div className="service-note" role="status">
    {offline ? 'Dashboard unavailable' : failure}
  </div>;
  const add = <button className="add-link" onClick={() => setDialog({ kind: 'edit' })}><Icon name="add"/>Add link</button>;
  return <div ref={host} className={full ? 'links-full' : 'links-dock'} onKeyDown={event => {
    if (event.key === 'Escape' && full && !dialog && !access) { event.preventDefault(); setFull(false); }
  }}>
    {full ? <>
      <div className="links-header"><button id="back-to-files" ref={back} aria-label="Back to files" title="Back to files"
        onClick={() => setFull(false)}><Icon name="back"/></button>Project links</div>
      <div className="links-list">
        {message}
        {servers.length > 0 && <>
          <div className="links-caption">Local servers</div>
          {servers.map(row)}
          {!offline && project !== 'commonroom' && servers.some(link => link.service?.status === 'Running') &&
            <p className="service-note">Restart unavailable until the dashboard can verify port ownership.</p>}
          <div className="links-caption">Links</div>
        </>}
        {shortcuts.map(row)}{add}
        <button className="agent-access" onClick={() => setAccess(true)}>Agent access</button>
      </div>
    </> : <>
      <div className="links-header">
        <button aria-expanded={!collapsed} onClick={() => write({ collapsed: !collapsed })}>
          <Icon name={collapsed ? 'right' : 'down'}/>Project links</button>
        <button ref={viewAll} onClick={() => {
          offset.current = document.getElementById('file-tree')?.scrollTop ?? 0;
          setFull(true);
        }}>View all</button>
      </div>
      {!collapsed && (pinned.length > 0 || failure) && message}
      {!collapsed && (pinned.length ? pinned.map(row) : all.length ?
        <small>Pin links from View all</small> : add)}
    </>}
    {access && <AgentLinks source={source} links={shortcuts} services={offline ? [] : snapshot?.services ?? []} close={() => setAccess(false)}/>}
    {dialog && <LinkDialog dialog={dialog} pinned={slots} close={() => setDialog(undefined)}
      remove={remove} replace={id => write({ pins: pins.map(pin => pin === id ? dialog.link!.id : pin), collapsed: false })}
      save={async link => {
        const duplicate = all.find(item => item.id !== link.id && identity(item.url) === identity(link.url));
        if (duplicate && !duplicate.imported) return 'This link is already saved.';
        const nextPins = [...new Set(pins.map(id => id === duplicate?.id ? link.id : id))];
        if (!dialog.link && nextPins.length < 2 && !nextPins.includes(link.id)) nextPins.push(link.id);
        const previous = dialog.link;
        const commit = () => write({ links: previous ? links.map(item => item.id === link.id ? link : item) : [...links, link],
          pins: nextPins, collapsed: false }, viewAll.current);
        if (!previous) { commit(); return; }
        await withCurrentLinks(source, async () => {
          await invalidateLink(source, previous.id);
          commit();
        });
      }}/>}
  </div>;
}

export function mountProjectLinks(container: HTMLElement, confirmAction: ConfirmAction, report: (message: string) => void) {
  const root = createRoot(container);
  let mounted: string | undefined;
  return (project: string, scope?: string) => {
    if (scope === mounted) return;
    mounted = scope;
    flushSync(() => root.render(null));
    if (!scope) return;
    // Adopt pre-scope browser preferences once, never copy them to a reassigned project ID.
    void navigator.locks.request('commonroom-links:' + project, () => {
      if (mounted !== scope) return;
      try {
        const legacy = 'commonroom-links:' + project;
        const key = 'commonroom-checkout-links:' + scope;
        const raw = localStorage.getItem(legacy);
        if (raw !== null && localStorage.getItem(key) === null) {
          localStorage.setItem(key, raw);
          localStorage.removeItem(legacy);
        }
      } catch { report('Could not load saved links in this browser.'); }
      root.render(<ProjectLinks key={scope} project={project} scope={scope} report={report} confirmAction={confirmAction}/>);
    });
  };
}
