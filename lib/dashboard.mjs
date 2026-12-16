import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { connect } from 'node:net';
import { createHash } from 'node:crypto';

const dashboardPort = Number(process.env.LOCAL_DEV_DASHBOARD_PORT || 4000);
const base = 'http://127.0.0.1:' + dashboardPort;
const starting = new Set();
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function dashboard(route, options) {
  try {
    const res = await fetch(base + route, { ...options, signal: AbortSignal.timeout(3500), redirect: 'error' });
    if (!res.ok) throw new Error();
    return await res.json();
  } catch {
    fail(503, options ? 'Start failed. Check the dashboard and retry.' : 'Dashboard unavailable');
  }
}

export function safeUrl(value, port) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    if (port && (!loopback.has(url.hostname) || Number(url.port || (url.protocol === 'https:' ? 443 : 80)) !== port)) return;
    url.search = '';
    url.hash = '';
    return url.href;
  } catch { return; }
}

function state(service) {
  const { isStarting, isExternal, isPortOpen, dashboardRunning, httpHealth } = service;
  if ([isStarting, isExternal, isPortOpen, dashboardRunning].some(flag => typeof flag !== 'boolean')) return 'Unknown';
  if (isStarting && dashboardRunning && !isPortOpen && !isExternal) return 'Starting';
  if (!isPortOpen && !dashboardRunning && !isExternal && !isStarting) return 'Stopped';
  if (!isPortOpen || isStarting || isExternal === dashboardRunning || httpHealth?.responsive === false) return 'Unknown';
  return isExternal ? 'External' : 'Running';
}

export async function dashboardFor(project, ownPort, checkout) {
  const { projects } = await dashboard('/api/status');
  if (!Array.isArray(projects)) fail(503, 'Dashboard unavailable');
  const matches = projects.filter(p => p?.id === project.id);
  const selected = matches[0];
  if (matches.length !== 1 || typeof selected.directory !== 'string' || !isAbsolute(selected.directory) ||
      await realpath(selected.directory).catch(() => null) !== (checkout ?? await realpath(project.directory))) {
    return { connected: false, services: [], links: [] };
  }

  const services = [];
  const links = [];
  const urls = new Set();
  const registry = projects.flatMap(p => Array.isArray(p?.services) ? p.services : []);
  for (const service of Array.isArray(selected.services) ? selected.services : []) {
    const { id, name, port } = service ?? {};
    if (typeof id !== 'string' || !id || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    const url = safeUrl(service.url || 'http://localhost:' + port, port);
    if (!url || urls.has(url)) continue;
    const unique = registry.filter(s => s?.id === id).length === 1 && registry.filter(s => s?.port === port).length === 1;
    const status = state(service);
    const canStart = unique && status === 'Stopped' && port !== ownPort && port !== dashboardPort && project.id !== 'commonroom';
    const revision = createHash('sha256').update(JSON.stringify([project.directory, id, port, url, name,
      service.command, service.args, service.cwd])).digest('hex');
    services.push({ id, name: typeof name === 'string' && name.trim() ? name : 'Port ' + port,
      port, url, status, canStart, revision });
    urls.add(url);
  }
  for (const item of Array.isArray(selected.links) ? selected.links : []) {
    const url = safeUrl(item?.url);
    if (!url || urls.has(url)) continue;
    links.push({ name: typeof item.label === 'string' && item.label.trim() ? item.label : new URL(url).host, url });
    urls.add(url);
  }
  return { connected: true, services, links };
}

// Dashboard status is sampled. Refuse a start if a listener appeared since its last sample.
function portFree(host, port) {
  return new Promise(resolve => {
    const socket = connect({ host, port });
    const finish = free => { socket.destroy(); resolve(free); };
    socket.setTimeout(750, () => finish(false));
    socket.once('connect', () => finish(false));
    socket.once('error', error => finish(error.code === 'ECONNREFUSED' ||
      (host === '::1' && ['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'ENETUNREACH'].includes(error.code))));
  });
}

export async function startService(project, ownPort, data, checkout) {
  const { serviceId, revision } = data;
  if (typeof serviceId !== 'string' || !serviceId || typeof revision !== 'string' ||
      Object.keys(data).some(key => !['project', 'serviceId', 'revision'].includes(key))) fail(400, 'Invalid service request');
  if (starting.has(serviceId)) fail(409, 'Start already in progress');
  starting.add(serviceId);
  try {
    const { services } = await dashboardFor(project, ownPort, checkout);
    const service = services.find(s => s.id === serviceId);
    if (!service?.canStart || service.revision !== revision) fail(409, 'Service changed or unavailable. Refresh and try again.');
    if (!(await portFree('127.0.0.1', service.port)) || !(await portFree('::1', service.port))) {
      fail(409, 'Port is in use or unavailable. Check the dashboard.');
    }
    const result = await dashboard('/api/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serviceId }),
    });
    if (!result?.success) fail(502, 'Start failed. Check the dashboard and retry.');
    return { accepted: true };
  } finally { starting.delete(serviceId); }
}
