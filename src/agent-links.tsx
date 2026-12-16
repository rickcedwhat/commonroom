import type { Service } from './dashboard';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

type Link = { id: string; name: string; url: string };
type Snapshot = { revision: string; links: Link[] };

async function sharing(project: string, change?: object): Promise<Snapshot> {
  const response = await fetch('/api/link-sharing?' + new URLSearchParams({ project }), {
    method: change ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Commonroom': 'link-sharing' },
    body: change ? JSON.stringify(change) : undefined,
  });
  if (!response.ok) throw new Error(response.status === 409 ?
    'Sharing changed. Reopen Agent access and try again.' : 'Could not check link sharing. Try again.');
  return response.json();
}

// Never transfer a previous approval to an edited destination.
export async function revokeIfShared(project: string, id: string) {
  const snapshot = await sharing(project);
  if (snapshot.links.some(link => link.id === id)) {
    await sharing(project, { action: 'revoke', id, revision: snapshot.revision });
  }
}

function preview({ id, name, url }: Link) {
  const safe = new URL(url);
  safe.search = '';
  safe.hash = '';
  return { id, name, url: safe.href };
}

export function AgentLinks({ project, links, services, close }: {
  project: string; links: Link[]; services: Service[]; close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    sharing(project).then(data => { if (active) setSnapshot(data); })
      .catch(() => { if (active) setError('Could not load shared links. Reopen to retry.'); });
    return () => { active = false; };
  }, [project]);

  async function change(link: Link, shared: boolean) {
    if (!snapshot || busy) return;
    setBusy(true);
    setError('');
    try {
      const change = shared ? { action: 'revoke', id: link.id } : { action: 'share', ...preview(link) };
      setSnapshot(await sharing(project, { ...change, revision: snapshot.revision }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update sharing.');
    } finally { setBusy(false); }
  }

  // Include shared copies even if their original browser or dashboard is unavailable.
  const rows = new Map(links.map(link => [link.id, preview(link)]));
  for (const link of snapshot?.links ?? []) rows.set(link.id, link);
  return <dialog className="link-dialog agent-links" ref={ref} aria-labelledby="access-heading"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="access-heading">Agent access</h2>
    <p>Agents can read this project’s registered server addresses and status. They can’t start or restart servers through this lookup.</p>
    {services.map(service => <div className="access-row" key={service.url}>
      <div><strong>{service.name}</strong><small>{service.url}</small></div>
      <small>{service.status}</small>
    </div>)}
    <h3>Additional links</h3>
    <p>Share the name and address shown below. Query strings and fragments are removed. Check the path for secrets. Shared copies stay available until revoked.</p>
    {error && <p role="alert">{error}</p>}
    {!snapshot && !error && <p role="status">Loading links…</p>}
    {snapshot && !rows.size && <p>No additional links to share.</p>}
    {snapshot && Array.from(rows.values(), link => {
      const shared = snapshot.links.some(item => item.id === link.id);
      const action = shared ? 'Stop sharing' : 'Share';
      return <div key={link.id} className="access-row">
        <div><strong>{link.name}</strong><small>{link.url}</small></div>
        <button disabled={busy} aria-label={action + ' ' + link.name} onClick={() => change(link, shared)}>{action}</button>
      </div>;
    })}
    <footer><button disabled={busy} onClick={close}>Done</button></footer>
  </dialog>;
}
