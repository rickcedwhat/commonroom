import { realpath } from 'node:fs/promises';
import { digest } from './core.mjs';
import { dashboardFor, safeUrl } from './dashboard.mjs';

// A registration can be reused for another checkout. Never transfer consent with the ID.
export function sharingScope(project, checkout) {
  return digest(JSON.stringify([project.id, checkout]));
}

function destination(item) {
  const url = typeof item?.url === 'string' && safeUrl(item.url);
  const name = typeof item?.name === 'string' && item.name.trim();
  if (!url || !name || name.length > 160 || url.length > 4096) return null;
  return { name, url };
}

export function sharingSnapshot(state, scope) {
  const links = state.sharedLinks?.[scope] ?? [];
  const generation = state.sharingGenerations?.[scope] ?? 0;
  return { links, revision: digest(JSON.stringify([scope, generation, links])) };
}

export async function changeSharing(store, scope, data) {
  const { id, action } = data ?? {};
  const link = action === 'share' && destination(data);
  if (typeof id !== 'string' || !id || id.length > 4200 ||
      !(action === 'revoke' || (link && typeof data.revision === 'string'))) {
    throw Object.assign(new Error('Invalid project link.'), { status: 400 });
  }
  return store.updateAtomic(state => {
    const current = sharingSnapshot(state, scope);
    if (data.revision !== current.revision) {
      throw Object.assign(new Error('Sharing changed. Reopen Agent access and try again.'), { status: 409 });
    }
    const links = current.links.filter(item => item.id !== id);
    if (link) links.push({ id, ...link });
    (state.sharedLinks ??= {})[scope] = links;
    // Even revoking an absent link invalidates requests from previously opened dialogs.
    const generations = state.sharingGenerations ??= {};
    generations[scope] = (generations[scope] ?? 0) + 1;
    return sharingSnapshot(state, scope);
  });
}

export async function agentLinks(store, project, ownPort) {
  const checkout = await realpath(project.directory);
  const scope = sharingScope(project, checkout);
  const snapshot = await dashboardFor(project, ownPort, checkout).catch(() => null);
  const checkedAt = new Date().toISOString();
  const dashboard = !snapshot ? 'unavailable' : snapshot.connected ? 'connected' : 'unmatched';
  const services = [];
  const links = [];
  const seen = new Set();
  function unique(item) {
    const safe = destination(item);
    if (!safe || seen.has(safe.url)) return null;
    seen.add(safe.url);
    return safe;
  }
  // Never reuse a previous sample or forward IDs, commands, logs or controls.
  for (const service of snapshot?.services ?? []) {
    const safe = unique(service);
    if (safe) services.push({ ...safe, status: service.status });
  }
  await store.queue;
  for (const item of sharingSnapshot(store.state, scope).links) {
    const safe = unique(item);
    if (safe) links.push(safe);
  }
  return { dashboard, checkedAt, services, links };
}
