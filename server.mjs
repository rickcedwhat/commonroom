import { isUtf8 } from 'node:buffer';
import { readContext, changeContext } from './lib/context.mjs';
import { diagnostics } from './lib/diagnostics.mjs';
import { searchProject } from './lib/search.mjs';
import { normalizeReportPath, projectSessions, reconcileSessions, reportFile } from './lib/sessions.mjs';
import { activityComparison, choices, gitComparison } from './lib/comparisons.mjs';
import { recordText } from './lib/history.mjs';
import { agentLinks, sharingScope, sharingSnapshot, changeSharing } from './lib/agent-links.mjs';
import { dashboardFor, startService } from './lib/dashboard.mjs';
import { makeAnchor } from './lib/anchors.mjs';
import http from 'node:http';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import { digest, changedLines, recordEdit, pendingReviewEvents } from './lib/core.mjs';
import { StateStore, reviewBase, scopedBase } from './lib/state.mjs';
import { lineDiff } from './lib/line-diff.mjs';
import { readLimitedBytes } from './lib/media.mjs';
import { ignoredPaths } from './lib/git-ignore.mjs';

const execFileAsync = promisify(execFile);
const root = path.dirname(fileURLToPath(import.meta.url));
const store = new StateStore(process.env.COMMONROOM_STATE_PATH || path.join(root, '.commonroom', 'state.json'));
await store.load();
const port = Number(process.env.PORT || 4011);
const host = '127.0.0.1';
const dashboardConfig = process.env.LOCAL_DEV_DASHBOARD_CONFIG || path.join(os.homedir(), 'Documents/Projects/local-dev-dashboard/projects.json');
const ignored = new Set(['.git', 'node_modules', 'dist', '.next', '.commonroom', '.commonroom-trash', 'coverage']);
const imageTypes = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.avif', 'image/avif']]);
const imageType = relative => imageTypes.get(path.extname(relative || '').toLowerCase());
const maxImageBytes = 20_000_000;
function matchesImageType(bytes, mime) {
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mime === 'image/gif') return ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6));
  if (mime === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (mime === 'image/avif') return bytes.toString('ascii', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(bytes.toString('ascii', 8, 12));
  return false;
}
const projectLocks = new Map();
function withProjectLock(id, operation) {
  const previous = projectLocks.get(id) || Promise.resolve();
  const current = previous.then(operation);
  const settled = current.then(() => {}, () => {});
  projectLocks.set(id, settled);
  settled.then(() => { if (projectLocks.get(id) === settled) projectLocks.delete(id); });
  return current;
}

function fail(status, message) { const error = new Error(message); error.status = status; throw error; }
function json(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
async function body(req) {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 2_000_000) fail(413, 'Request is too large'); }
  try { return JSON.parse(raw || '{}'); } catch { fail(400, 'Invalid JSON'); }
}
async function projects() {
  let configured = [];
  try { configured = JSON.parse(await fs.readFile(dashboardConfig, 'utf8')).projects || []; } catch {}
  const values = [{ id: 'commonroom', name: 'Commonroom', directory: root }, ...configured]
    .filter(p => p.id && p.directory && path.isAbsolute(p.directory));
  const unique = new Map();
  for (const item of values) {
    try { if ((await fs.stat(item.directory)).isDirectory()) unique.set(item.id, { id: item.id, name: item.name || item.id, directory: item.directory }); } catch {}
  }
  return [...unique.values()];
}
async function projectFor(id) {
  const project = (await projects()).find(p => p.id === id);
  if (!project) fail(404, 'Project not found');
  project.checkout = sharingScope(project, await fs.realpath(project.directory));
  return project;
}
async function safeFile(project, relative) {
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).some(part => !part || part === '..' || ignored.has(part))) fail(400, 'Invalid file path');
  if (imageType(relative)) fail(415, 'Open images in the preview pane');
  const base = await fs.realpath(project.directory);
  const full = await fs.realpath(path.resolve(base, relative)).catch(() => fail(404, 'File not found'));
  if (!full.startsWith(`${base}${path.sep}`)) fail(403, 'File is outside the project');
  const stat = await fs.stat(full);
  if (!stat.isFile() || stat.size > 1_000_000) fail(413, 'Only text files up to 1 MB are supported');
  return full;
}
async function safeImage(project, relative, includeBytes = false) {
  const mime = imageType(relative);
  if (!mime) fail(415, 'Preview is available for PNG, JPEG, GIF, WebP, and AVIF images');
  const { full } = await projectPath(project, relative);
  const handle = await fs.open(full, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) fail(415, 'Only image files can be previewed');
    if (stat.size > maxImageBytes) fail(413, 'Image is too large to preview (20 MB limit)');
    const bytes = Buffer.alloc(16);
    await handle.read(bytes, 0, bytes.length, 0);
    if (!matchesImageType(bytes, mime)) fail(415, 'File content does not match its image format');
    let content = null;
    if (includeBytes) {
      const result = await readLimitedBytes(handle, maxImageBytes);
      if (result.exceeded) fail(413, 'Image is too large to preview (20 MB limit)');
      content = result.bytes;
    }
    return { mime, size: content?.length ?? stat.size, modifiedAt: stat.mtimeMs, bytes: content };
  } finally { await handle.close(); }
}
function validPath(relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.includes('\\')
    || relative.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\0') || ignored.has(part))) fail(400, 'Invalid path');
  return relative;
}
async function projectPath(project, relative, existing = true) {
  validPath(relative);
  const base = await fs.realpath(project.directory);
  const full = path.resolve(base, relative);
  if (!full.startsWith(`${base}${path.sep}`)) fail(403, 'Path is outside the project');
  const parent = await fs.realpath(path.dirname(full)).catch(() => fail(404, 'Parent folder not found'));
  if (!parent.startsWith(`${base}${path.sep}`) && parent !== base) fail(403, 'Parent folder is outside the project');
  if (parent !== path.dirname(full)) fail(400, 'Symlinked folders are not supported');
  if (!(await fs.stat(parent)).isDirectory()) fail(400, 'Parent is not a folder');
  if (!existing) return full;
  const stat = await fs.lstat(full).catch(() => fail(404, 'Path not found'));
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) fail(400, 'Unsupported path');
  return { full, stat };
}
// Include nested changes and replacements without opening file contents or following symlinks.
async function trashRevision(full) {
  const hash = createHash('sha256');
  let restricted = 0;
  async function visit(entry) {
    let children;
    try {
      const info = await fs.lstat(entry, { bigint: true });
      hash.update(JSON.stringify([entry, String(info.dev), String(info.ino), String(info.ctimeNs), String(info.size)]));
      if (!info.isDirectory()) return;
      children = await fs.readdir(entry);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') fail(409, 'This path changed. Review it before moving it to Trash.');
      if (error.code !== 'EACCES' && error.code !== 'EPERM') throw error;
      if (entry === full) fail(403, 'Cannot inspect this folder. Restore read access and try again.');
      // Keep any available metadata and distinguish a denied read from an empty directory.
      hash.update(JSON.stringify([entry, 'restricted', error.syscall]));
      restricted++;
      return;
    }
    for (const name of children.sort()) await visit(path.join(entry, name));
  }
  await visit(full);
  return { revision: hash.digest('hex'), restricted };
}

async function moveNoReplace(source, destination, isDirectory) {
  try {
    if (isDirectory) {
      try { await execFileAsync('python3', [path.join(root, 'bin/rename-no-replace.py'), source, destination], { timeout: 10000 }); }
      catch (error) { if (error.code === 17) fail(409, 'Name already exists'); throw error; }
    } else {
      await fs.link(source, destination);
      try { await fs.unlink(source); }
      catch (error) { await fs.unlink(destination).catch(() => {}); throw error; }
    }
  } catch (error) { if (error.code === 'EEXIST' || error.code === 'ENOTEMPTY') fail(409, 'Name already exists'); throw error; }
}
function pathMetadata(state, projectId, relative) {
  const selected = key => key === relative || key.startsWith(`${relative}/`);
  const snapshots = Object.fromEntries(Object.entries(state.snapshots).filter(([key]) => key.startsWith(`${projectId}:`) && selected(key.slice(projectId.length + 1))));
  const seenPaths = Object.fromEntries(Object.entries(state.seenPaths?.[projectId] || {}).filter(([key]) => selected(key)));
  const reviewBases = Object.fromEntries(Object.entries(state.reviewBases?.[projectId] || {}).filter(([key]) => selected(key)));
  return { snapshots, seenPaths, reviewBases };
}
function moveStoredPaths(state, project, from, to) {
  const projectId = project.id;
  const move = value => value === from ? to : value?.startsWith(`${from}/`) ? `${to}${value.slice(from.length)}` : value;
  const prefix = `${projectId}:`;
  for (const [key, value] of Object.entries(state.snapshots)) {
    if (!key.startsWith(prefix)) continue;
    const next = move(key.slice(prefix.length).replace(/\/$/, ''));
    if (next === key.slice(prefix.length).replace(/\/$/, '')) continue;
    delete state.snapshots[key]; state.snapshots[`${prefix}${next}${key.endsWith('/') ? '/' : ''}`] = value;
  }
  for (const collection of [state.seenPaths?.[projectId], state.reviewBases?.[projectId]]) {
    if (!collection) continue;
    for (const [key, value] of Object.entries(collection)) {
      const next = move(key);
      if (next !== key) { delete collection[key]; collection[next] = value; }
    }
  }
  for (const thread of state.threads) if (thread.projectId === projectId) thread.path = move(thread.path);
  for (const event of state.events) if (event.projectId === projectId && event.path) {
    if (event.kind === 'edit') event.originalPath ??= event.path;
    event.path = move(event.path);
  }
  for (const summary of state.summaries) if (summary.projectId === projectId) {
    summary.path = move(summary.path);
    if (summary.paths) summary.paths = summary.paths.map(move);
  }
}
async function searchText(project, relative) {
  if (imageType(relative)) return;
  try {
    const { full, stat } = await projectPath(project, relative);
    if (!stat.isFile() || stat.size > 1_000_000) return;
    const handle = await fs.open(full, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size ||
          await fs.realpath(full) !== full) return;
      const { bytes, exceeded } = await readLimitedBytes(handle, stat.size);
      if (!exceeded && !bytes.includes(0) && isUtf8(bytes)) return bytes.toString('utf8');
    } finally { await handle.close(); }
  } catch { /* Skip inaccessible files and files removed during the scan. */ }
}
async function historicalText(project, relative) {
  try { return await readText(await safeFile(project, relative)); }
  catch { return undefined; }
}
async function readText(file) {
  const bytes = await fs.readFile(file);
  if (bytes.includes(0)) fail(415, 'Binary file');
  return bytes.toString('utf8');
}
async function tree(directory, prefix = '', depth = 0) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const result = [];
  for (const entry of entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))) {
    if (ignored.has(entry.name) || entry.isSymbolicLink()) continue;
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) result.push({ name: entry.name, path: relative, type: 'directory', children: await tree(path.join(directory, entry.name), relative, depth + 1) });
    else if (entry.isFile() && !entry.name.endsWith('.lock')) result.push({ name: entry.name, path: relative, type: 'file' });
  }
  return result;
}
async function projectTree(project) {
  const nodes = await tree(project.directory);
  const paths = [];
  const collect = items => { for (const item of items) { paths.push(item.path); if (item.children) collect(item.children); } };
  collect(nodes);
  const excluded = await ignoredPaths(project.directory, paths);
  const visible = items => items.filter(item => !excluded.has(item.path)).map(item => item.children ? { ...item, children: visible(item.children) } : item);
  return visible(nodes);
}
// Keep only the most recent review per project, for this server session.
const lastReviews = new Map();
function reviewSnapshot(state, project, id) {
  return { id, checkpoint: state.checkpoints[project], reviewed: [...(state.reviewedEvents[project] || [])],
    bases: { ...state.reviewBases[project] } };
}

const countsCache = new Map();
function pendingCounts(project, pending) {
  const counts = Object.create(null);
  const next = new Map();
  const first = new Map();
  for (const item of pending) if (!first.has(item.path)) first.set(item.path, item);
  for (const [relative, event] of first) {
    const base = reviewBase(store.state, project, relative, event);
    const key = store.key(project.id, relative);
    const current = store.state.snapshots[key]?.content;
    if (typeof base !== 'string' || typeof current !== 'string') continue;
    const prior = countsCache.get(key);
    if (prior && prior.base === base && prior.current === current) {
      next.set(key, prior);
      counts[relative] = prior.count;
      continue;
    }
    const hunks = lineDiff(base, current);
    const count = hunks?.reduce((sum, h) => ({ added: sum.added + h.newLines, removed: sum.removed + h.oldLines }), { added: 0, removed: 0 });
    next.set(key, { base, current, count });
    counts[relative] = count;
  }
  countsCache.clear();
  for (const [key, value] of next) countsCache.set(key, value);
  return counts;
}

async function projectActivity(project) {
  const events = store.state.events.filter(event => event.projectId === project.id).map(event => ({ ...event }));
  const summaries = store.state.summaries.filter(summary => summary.projectId === project.id);
  const checkpoint = store.state.checkpoints[project.id] || null;
  const reviewedIds = [...(store.state.reviewedEvents?.[project.id] || [])];
  const queryPath = event => event.changeType === 'directory' || event.entryType === 'directory' || event.beforeHash === 'directory' || event.afterHash === 'directory' ? `${event.path}/` : event.path;
  const excludedQueries = await ignoredPaths(project.directory, [
    ...events.filter(event => event.path).map(queryPath),
  ]);
  const visibleEvents = events.filter(event => !event.path || !excludedQueries.has(queryPath(event)));
  const visibleIds = new Set(visibleEvents.map(event => event.id));
  const eventsById = new Map(visibleEvents.map(event => [event.id, event]));
  for (const event of visibleEvents) {
    if (event.kind !== 'review' || !event.eventIds?.length) continue;
    const paths = new Set(event.eventIds.map(id => eventsById.get(id)?.path));
    if (paths.size === 1 && !paths.has(undefined)) event.path = [...paths][0];
  }
  const visibleSummaries = summaries.map(summary => {
    const eventIds = summary.eventIds?.filter(id => visibleIds.has(id)) || [];
    const includedEvents = eventIds.map(id => eventsById.get(id)).filter(Boolean);
    const includedPaths = new Set(includedEvents.map(event => event.path));
    const paths = (summary.paths || (summary.path ? [summary.path] : [])).filter(relative => includedPaths.has(relative));
    const firstEvent = includedEvents[0];
    return { ...summary, paths, path: firstEvent?.path || paths[0], startLine: firstEvent?.startLine, eventIds, events: includedEvents };
  }).filter(summary => summary.eventIds.length);
  return { events: visibleEvents, summaries: visibleSummaries, checkpoint, reviewedIds, allEventIds: events.map(event => event.id) };
}
// Historical content requires ownership and visibility at both endpoints.
// Never release a previous checkout's revisions through a reused dashboard ID.
async function comparisonEvents(project) {
  const candidates = store.state.events.filter(event => event.projectId === project.id && event.kind === 'edit'
    && (event.checkout === project.checkout || (!event.checkout && !event.revisions))).map(event => ({ ...event }));
  const paths = event => {
    const names = [event.path, event.originalPath];
    if (event.changeType === 'rename') names.push(event.beforeHash, event.afterHash);
    const directory = event.entryType === 'directory' || event.changeType === 'directory'
      || (event.changeType !== 'rename' && event.beforeHash === 'directory');
    return names.filter(Boolean).map(name => directory ? name + '/' : name);
  };
  const hidden = await ignoredPaths(project.directory, candidates.flatMap(paths), { strict: true, allowNonGit: true })
    .catch(() => fail(503, 'Could not verify history exclusions.'));
  return candidates.filter(event => paths(event).every(name =>
    !hidden.has(name) && !name.split('/').some(part => ignored.has(part))));
}

async function scanProject(project, nodes) {
  const files = [];
  const directories = [];
  const visit = items => { for (const item of items) { if (item.type === 'directory') { directories.push(item.path); visit(item.children || []); } else files.push(item.path); } };
  visit(nodes);
  const initial = !store.state.scannedProjects?.[project.id] || !store.state.seenPaths?.[project.id];
  const seen = store.state.seenPaths?.[project.id] || {};
  const newFiles = new Set(files.filter(relative => !seen[relative]));
  if (newFiles.size || initial) await store.update(state => {
    const paths = (state.seenPaths ||= {})[project.id] ||= {};
    for (const relative of newFiles) paths[relative] = initial ? 'baseline' : 'pending-create';
    (state.scannedProjects ||= {})[project.id] = true;
  });
  if (directories.some(relative => !store.state.snapshots[store.key(project.id, `${relative}/`)])) await store.update(state => {
    for (const relative of directories) {
      const key = store.key(project.id, `${relative}/`);
      if (!state.snapshots[key]) {
        if (!initial) recordEdit(state.events, { projectId: project.id, path: relative, actor: 'Unknown', source: 'external', sessionId: null, beforeHash: null, afterHash: 'directory', changeType: 'directory' });
        state.snapshots[key] = { hash: 'directory', observedAt: new Date().toISOString() };
      }
    }
  });
  const observations = [];
  for (const relative of files) {
    if (imageType(relative)) continue;
    try {
      const content = await readText(await safeFile(project, relative));
      const previous = store.state.snapshots[store.key(project.id, relative)];
      if (!previous || previous.hash !== digest(content) || previous.content === undefined || previous.checkout !== project.checkout) observations.push({ relative, content, created: !previous && store.state.seenPaths[project.id][relative] === 'pending-create' });
    } catch (error) { if (error.status === 403) throw error; }
  }
  await store.observeMany(project.id, observations, project.checkout);
}
async function gitBranch(directory) {
  try { return (await execFileAsync('git', ['branch', '--show-current'], { cwd: directory, timeout: 2500 })).stdout.trim(); }
  catch { return ''; }
}

async function checkedAnchor(project, data) {
  const content = await readText(await safeFile(project, data.path));
  const revision = digest(content);
  if (data.anchor?.revision != null && data.anchor.revision !== revision) fail(409, 'File changed. Select the target again.');
  const anchor = makeAnchor(data.anchor, content, revision);
  if (!anchor) fail(400, 'Choose a valid line, range or unique declaration');
  await store.observe(project.id, data.path, content, undefined, null, false, project.checkout);
  return anchor;
}

async function api(req, res, url) {
  const route = url.pathname;
  if (route === '/api/projects' && req.method === 'GET') {
    const catalog = await projects();
    for (const project of catalog) {
      const checkout = await fs.realpath(project.directory).catch(() => null);
      if (checkout) project.linkScope = sharingScope(project, checkout);
    }
    return json(res, 200, { projects: catalog, platform: process.platform });
  }
  if (route === '/api/agent/links' && req.method === 'GET') {
    const project = await projectFor(url.searchParams.get('project'));
    return json(res, 200, await agentLinks(store, project, req.socket.localPort));
  }
  if (route === '/api/link-sharing' && ['GET', 'POST'].includes(req.method)) {
    if (req.headers['x-commonroom'] !== 'link-sharing' ||
        (req.method === 'POST' && req.headers.origin !== 'http://' + req.headers.host)) fail(403, 'Use Commonroom to manage link sharing');
    const change = req.method === 'POST' ? await body(req) : null;
    const project = await projectFor(url.searchParams.get('project'));
    const scope = sharingScope(project, await fs.realpath(project.directory));
    if (req.headers['x-link-scope'] !== scope) fail(409, 'Project changed. Reload Commonroom.');
    if (req.method === 'POST') return json(res, 200, await changeSharing(store, scope, change));
    await store.queue;
    return json(res, 200, sharingSnapshot(store.state, scope));
  }
  if (route === '/api/dashboard' && req.method === 'GET') {
    const project = await projectFor(url.searchParams.get('project'));
    const checkout = await fs.realpath(project.directory);
    if (req.headers['x-link-scope'] && req.headers['x-link-scope'] !== sharingScope(project, checkout)) fail(409, 'Project changed. Reload Commonroom.');
    return json(res, 200, await dashboardFor(project, req.socket.localPort, checkout));
  }
  if (route === '/api/dashboard/start' && req.method === 'POST') {
    if (req.headers.origin !== 'http://' + req.headers.host || req.headers['x-commonroom'] !== 'start') fail(403, 'Use Commonroom to start services');
    const data = await body(req);
    if (typeof data?.project !== 'string') fail(400, 'Invalid project');
    const project = await projectFor(data.project);
    const checkout = await fs.realpath(project.directory);
    if (req.headers['x-link-scope'] && req.headers['x-link-scope'] !== sharingScope(project, checkout)) fail(409, 'Project changed. Reload Commonroom.');
    return json(res, 202, await startService(project, req.socket.localPort, data, checkout));
  }
  if (route === '/api/reveal' && req.method === 'POST') {
    if (req.headers.origin !== 'http://' + req.headers.host || req.headers['x-commonroom'] !== 'reveal') fail(403, 'Use Commonroom to reveal files');
    const data = await body(req);
    const { full } = await projectPath(await projectFor(data.project), data.path);
    const [command, args] = process.platform === 'darwin' ? ['/usr/bin/open', ['-R', full]]
      : process.platform === 'win32' ? ['explorer.exe', ['/select,', full]] : ['xdg-open', [path.dirname(full)]];
    try { await execFileAsync(command, args, { timeout: 5000 }); }
    catch (error) {
      if (process.platform !== 'win32' || error.code !== 1) fail(500, 'Could not reveal this path in the local file manager');
    }
    return json(res, 200, { ok: true });
  }
  const projectId = url.searchParams.get('project') || (req.method === 'GET' ? '' : undefined);
  if ((route === '/api/media/info' || route === '/api/media') && req.method === 'GET') {
    const project = await projectFor(projectId);
    const image = await safeImage(project, url.searchParams.get('path'), route === '/api/media');
    if (route === '/api/media/info') return json(res, 200, { mime: image.mime, size: image.size, modifiedAt: image.modifiedAt });
    const bytes = image.bytes;
    res.writeHead(200, { 'Content-Type': image.mime, 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Disposition': 'inline' });
    return res.end(bytes);
  }
  if (route === '/api/search' && req.method === 'POST') {
    const { project: id, checkout, query, mode } = await body(req);
    if (!['files', 'text'].includes(mode) || typeof query !== 'string' || query.length > 256 ||
        /[\r\n]/.test(query) || (mode === 'text' && !query)) fail(400, 'Invalid search');
    const project = await projectFor(id);
    project.directory = await fs.realpath(project.directory);
    if (checkout !== sharingScope(project, project.directory)) fail(409, 'Project changed. Reload before searching.');
    const nodes = await projectTree(project);
    const matches = await searchProject(nodes, mode, query, file => searchText(project, file), () => res.destroyed);
    if (!res.destroyed) return json(res, 200, matches);
    return;
  }
  if (route === '/api/tree' && req.method === 'GET') {
    const project = await projectFor(projectId);
    return withProjectLock(project.id, async () => {
    const nodes = await projectTree(project);
    await scanProject(project, nodes);
    return json(res, 200, { tree: nodes, branch: await gitBranch(project.directory) });
    });
  }
  if (route === '/api/fs' && req.method === 'POST') {
    const data = await body(req);
    const project = await projectFor(data.project);
    return withProjectLock(project.id, async () => {
    if (data.action === 'create-file' || data.action === 'create-directory') {
      const full = await projectPath(project, data.path, false);
      if (data.path.endsWith('.lock')) fail(400, 'Lock files are hidden from Explorer');
      try {
        if (data.action === 'create-file') { const handle = await fs.open(full, 'wx'); await handle.close(); }
        else await fs.mkdir(full);
      } catch (error) { if (error.code === 'EEXIST') fail(409, 'Name already exists'); throw error; }
      await store.update(state => {
        const directory = data.action === 'create-directory';
        state.snapshots[store.key(project.id, directory ? `${data.path}/` : data.path)] = { checkout: project.checkout, hash: directory ? 'directory' : digest(''), content: directory ? undefined : '', observedAt: new Date().toISOString() };
        if (!directory) ((state.seenPaths ||= {})[project.id] ||= {})[data.path] = 'seen';
        recordText(state, { checkout: project.checkout, projectId: project.id, path: data.path, actor: 'Cedrick', source: 'ui', sessionId: null, beforeHash: null, afterHash: directory ? 'directory' : digest(''), changeType: directory ? 'directory' : 'create' }, undefined, directory ? undefined : '');
      });
      return json(res, 201, { path: data.path, type: data.action === 'create-file' ? 'file' : 'directory' });
    }
    if (data.action === 'rename') {
      const { full, stat } = await projectPath(project, data.path);
      const next = await projectPath(project, data.newPath, false);
      if (data.newPath.endsWith('.lock') || data.newPath === data.path || (stat.isDirectory() && data.newPath.startsWith(`${data.path}/`))) fail(400, 'Invalid destination');
      const original = await historicalText(project, data.path);
      await moveNoReplace(full, next, stat.isDirectory());
      try { await store.updateAtomic(state => {
        moveStoredPaths(state, project, data.path, data.newPath);
        recordText(state, { checkout: project.checkout, projectId: project.id, path: data.newPath, actor: 'Cedrick', source: 'ui', sessionId: null, beforeHash: data.path, afterHash: data.newPath, changeType: 'rename', entryType: stat.isDirectory() ? 'directory' : 'file' }, original, original);
        reconcileSessions(state, project.checkout);
      }); }
      catch (error) { await moveNoReplace(next, full, stat.isDirectory()).catch(() => {}); throw error; }
      return json(res, 200, { path: data.newPath, previousPath: data.path, type: stat.isDirectory() ? 'directory' : 'file' });
    }
    if (data.action === 'trash-preview') {
      const { full, stat } = await projectPath(project, data.path);
      return json(res, 200, { directory: stat.isDirectory(), ...await trashRevision(full) });
    }
    if (data.action === 'delete') {
      const { full, stat } = await projectPath(project, data.path);
      const trash = path.join(await fs.realpath(project.directory), '.commonroom-trash');
      await fs.mkdir(trash, { recursive: true, mode: 0o700 });
      if (!(await fs.lstat(trash)).isDirectory()) fail(400, 'Invalid Trash folder');
      const id = randomUUID(), destination = path.join(trash, id);
      if (data.revision !== undefined && data.revision !== (await trashRevision(full)).revision) {
        fail(409, 'This path changed. Review it before moving it to Trash.');
      }
      const original = await historicalText(project, data.path);
      await fs.rename(full, destination);
      const metadata = pathMetadata(store.state, project.id, data.path);
      try { await fs.writeFile(`${destination}.json`, JSON.stringify({ path: data.path, type: stat.isDirectory() ? 'directory' : 'file', metadata }), { flag: 'wx', mode: 0o600 }); }
      catch (error) { await fs.rename(destination, full); throw error; }
      try { await store.updateAtomic(state => {
        const prefix = `${project.id}:${data.path}`;
        for (const key of Object.keys(state.snapshots)) if (key === prefix || key.startsWith(`${prefix}/`)) delete state.snapshots[key];
        for (const collection of [state.seenPaths?.[project.id], state.reviewBases?.[project.id]]) if (collection) for (const key of Object.keys(collection)) if (key === data.path || key.startsWith(`${data.path}/`)) delete collection[key];
        recordText(state, { checkout: project.checkout, projectId: project.id, path: data.path, actor: 'Cedrick', source: 'ui', sessionId: null, beforeHash: stat.isDirectory() ? 'directory' : 'file', afterHash: null, changeType: 'delete' }, original, undefined);
      }); }
      catch (error) { await fs.rename(destination, full); await fs.unlink(`${destination}.json`); throw error; }
      return json(res, 200, { path: data.path, type: stat.isDirectory() ? 'directory' : 'file', trashId: id });
    }
    if (data.action === 'restore') {
      if (typeof data.trashId !== 'string' || !/^[0-9a-f-]{36}$/.test(data.trashId)) fail(400, 'Invalid trash item');
      const trash = path.join(await fs.realpath(project.directory), '.commonroom-trash');
      const source = path.join(trash, data.trashId);
      if (!(await fs.lstat(trash).catch(() => fail(404, 'Trash not found'))).isDirectory()) fail(400, 'Invalid Trash folder');
      if ((await fs.lstat(source).catch(() => fail(404, 'Trash item not found'))).isSymbolicLink()) fail(400, 'Invalid Trash item');
      const manifest = JSON.parse(await fs.readFile(`${source}.json`, 'utf8').catch(() => fail(404, 'Trash item not found')));
      const target = await projectPath(project, manifest.path, false);
      const isDirectory = manifest.type === 'directory';
      await moveNoReplace(source, target, isDirectory);
      const original = await historicalText(project, manifest.path);
      try { await store.updateAtomic(state => {
        Object.assign(state.snapshots, manifest.metadata?.snapshots || {});
        Object.assign(((state.seenPaths ||= {})[project.id] ||= {}), manifest.metadata?.seenPaths || {});
        Object.assign(((state.reviewBases ||= {})[project.id] ||= {}), manifest.metadata?.reviewBases || {});
        recordText(state, { checkout: project.checkout, projectId: project.id, path: manifest.path, actor: 'Cedrick', source: 'ui', sessionId: null, beforeHash: null, afterHash: isDirectory ? 'directory' : 'file', changeType: 'restore', entryType: manifest.type }, undefined, original);
      }); }
      catch (error) { await moveNoReplace(target, source, isDirectory).catch(() => {}); throw error; }
      await fs.unlink(`${source}.json`).catch(() => {});
      return json(res, 200, { path: manifest.path, type: manifest.type });
    }
    fail(400, 'Unknown file action');
    });
  }
  if (route === '/api/diagnostics' && req.method === 'POST') {
    const data = await body(req);
    if (typeof data.path !== 'string' || !/\.[cm]?tsx?$/i.test(data.path) ||
        typeof data.content !== 'string' || data.content.length > 1_000_000) fail(400, 'Expected a TypeScript buffer');
    const project = await projectFor(data.project);
    if (data.checkout !== project.checkout) fail(409, 'Project checkout changed');
    const file = await safeFile(project, data.path);
    const directory = await fs.realpath(project.directory);
    if (!file.startsWith(directory + path.sep) || sharingScope(project, directory) !== data.checkout)
      fail(409, 'Project checkout changed');
    return json(res, 200, { markers: await diagnostics(directory, file, data.content, res) });
  }
  if (route === '/api/file' && req.method === 'GET') {
    const project = await projectFor(projectId);
    return withProjectLock(project.id, async () => {
    const relative = url.searchParams.get('path');
    if (!store.state.snapshots[store.key(project.id, relative)]) await scanProject(project, await projectTree(project));
    const directory = await fs.realpath(project.directory);
    if (sharingScope(project, directory) !== project.checkout) fail(409, 'Project checkout changed');
    const content = await readText(await safeFile({ ...project, directory }, relative));
    const hash = await store.observe(project.id, relative, content, undefined, null, false, project.checkout);
    return json(res, 200, { path: relative, content, hash, checkout: project.checkout });
    });
  }
  if (route === '/api/file' && req.method === 'PUT') {
    const data = await body(req);
    const project = await projectFor(data.project);
    return withProjectLock(project.id, async () => {
      if (data.checkout !== undefined && data.checkout !== project.checkout) fail(409, 'Project checkout changed');
      const full = await safeFile(project, data.path);
      if (typeof data.content !== 'string' || typeof data.baseHash !== 'string') fail(400, 'Content and baseHash required');
      const before = await readText(full);
      if (digest(before) !== data.baseHash) return json(res, 409, { error: 'File changed on disk. Reload before saving.', currentHash: digest(before) });
      if (before === data.content) return json(res, 200, { hash: data.baseHash, changed: false });
      await fs.writeFile(full, data.content);
      const hash = await store.userEdit(project.id, data.path, before, data.content, changedLines(before, data.content), project.checkout);
      return json(res, 200, { hash, changed: true });
    });
  }
  if (route === '/api/comparison' && req.method === 'GET') {
    const project = await projectFor(projectId);
    const mode = url.searchParams.get('mode'), id = url.searchParams.get('id') || '';
    if (mode === 'commit' || mode === 'branch') {
      try {
        const result = await gitComparison(project.directory, mode, id, url.searchParams.get('parent'), ignored, async relative => {
          await projectPath(project, relative);
          return historicalText(project, relative);
        });
        return json(res, 200, result);
      } catch { fail(422, 'Git comparison unavailable. Check the ref and parent or reopen Compare.'); }
    }
    const events = await comparisonEvents(project);
    if (!mode) return json(res, 200, await choices(project.directory, store.state.sessions.filter(s => s.projectId === project.id), events));
    if (mode !== 'session' && mode !== 'edit') fail(400, 'Unknown comparison');
    try { return json(res, 200, activityComparison(store.state, events, mode, id)); }
    catch { fail(404, 'These edits are no longer available.'); }
  }
  if (route === '/api/events' && req.method === 'GET') {
    const project = await projectFor(projectId);
    const [activity, sessions] = await Promise.all([projectActivity(project), projectSessions(project, store.state.sessions)]);
    return json(res, 200, { sessions, events: activity.events.slice(-100).reverse(), summaries: activity.summaries.slice(-30) });
  }
  if (route === '/api/review' && req.method === 'GET') {
    const project = await projectFor(projectId);
    const activity = await projectActivity(project);
    const checkpoint = activity.checkpoint;
    const pending = pendingReviewEvents(activity.events, checkpoint?.id, activity.reviewedIds);
    const ids = new Set(pending.map(item => item.id));
    const summaries = activity.summaries.filter(summary => summary.eventIds.some(id => ids.has(id)))
      .map(({ id, title, description, eventIds }) => ({ id, title, description, eventIds: eventIds.filter(id => ids.has(id)) }));
    return json(res, 200, { checkpoint, pendingCount: pending.length, pending, summaries, counts: pendingCounts(project, pending) });
  }
  if (route === '/api/review/diff' && req.method === 'GET') {
    const project = await projectFor(projectId);
    const relative = url.searchParams.get('path');
    const content = await readText(await safeFile(project, relative));
    const currentHash = digest(content);
    const activity = await projectActivity(project);
    const events = activity.events;
    const pending = pendingReviewEvents(events, activity.checkpoint?.id, activity.reviewedIds).filter(event => event.path === relative);
    const base = reviewBase(store.state, project, relative, pending[0]);
    const actors = [...new Set(pending.map(event => event.actor))];
    const firstPendingIndex = events.findIndex(event => event.id === pending[0]?.id);
    const includesUiEdits = firstPendingIndex >= 0 && events.slice(firstPendingIndex + 1).some(event => event.kind === 'edit' && event.path === relative && event.source === 'ui');
    const hunks = pending.length && typeof base === 'string' ? lineDiff(base, content) : [];
    return json(res, 200, { path: relative, currentHash, checkout: project.checkout, available: pending.length === 0 || hunks !== null && typeof base === 'string', actors, includesUiEdits, hunks: hunks || [] });
  }
  if (route === '/api/review/undo' && req.method === 'POST') {
    const { project, id } = await body(req);
    await projectFor(project);
    await store.updateAtomic(state => {
      const prior = lastReviews.get(project);
      const index = state.events.findLastIndex(event => event.projectId === project);
      if (!prior || prior.id !== id || state.events[index]?.id !== id) fail(409, 'Activity changed. The last review can no longer be undone.');
      state.events.splice(index, 1);
      state.checkpoints[project] = prior.checkpoint;
      state.reviewedEvents[project] = prior.reviewed;
      state.reviewBases[project] = prior.bases;
    });
    lastReviews.delete(project);
    return json(res, 200, { ok: true });
  }
  if (route === '/api/review' && req.method === 'POST') {
    const { project: projectId, versions } = await body(req);
    const project = await projectFor(projectId);
    if (!versions || typeof versions !== 'object' || Array.isArray(versions) ||
        !Object.keys(versions).length || Object.values(versions).some(hash => typeof hash !== 'string')) {
      fail(400, 'Refresh Commonroom to review the current changes.');
    }
    let prior;
    const checkpoint = await store.updateAtomic(async state => {
      // Serialize visibility filtering and checkpoint creation with edits, including merges into existing events.
      const activity = await projectActivity(project);
      const pending = pendingReviewEvents(activity.events, activity.checkpoint?.id, activity.reviewedIds);
      if (pending.length !== Object.keys(versions).length ||
          pending.some(event => !Object.hasOwn(versions, event.id) || versions[event.id] !== event.afterHash)) {
        fail(409, 'Activity changed. Check the updated list before marking all reviewed again.');
      }
      const review = { id: randomUUID(), projectId, kind: 'review', actor: 'Cedrick', createdAt: new Date().toISOString() };
      state.events.push(review);
      prior = reviewSnapshot(state, projectId, review.id);
      state.checkpoints[projectId] = review;
      (state.reviewBases ||= {})[projectId] = {};
      (state.reviewedEvents ||= {})[projectId] = [];
      return review;
    });
    lastReviews.set(projectId, prior);
    return json(res, 201, { checkpoint });
  }
  // A distinct route prevents rollback servers from ignoring the disk guard.
  if (['/api/review/items', '/api/review/file'].includes(route) && req.method === 'POST') {
    const data = await body(req); const project = await projectFor(data.project);
    if (!Array.isArray(data.eventIds) || !data.eventIds.length || data.eventIds.length > 10_000 || data.eventIds.some(id => typeof id !== 'string') || new Set(data.eventIds).size !== data.eventIds.length) fail(400, 'Valid event IDs required');
    if (!data.versions || typeof data.versions !== 'object' || Array.isArray(data.versions) || data.eventIds.some(id => typeof data.versions[id] !== 'string')) fail(400, 'Event versions required');
    const activity = await projectActivity(project);
    let prior;
    const visibleIds = new Set(activity.events.map(event => event.id));
    const result = await store.updateAtomic(async state => {
      const projectEvents = state.events.filter(event => event.projectId === data.project);
      if (projectEvents.length !== activity.allEventIds.length || projectEvents.some((event, index) => event.id !== activity.allEventIds[index])) fail(409, 'Review queue changed; refresh and try again');
      const pending = pendingReviewEvents(projectEvents.filter(event => visibleIds.has(event.id)), state.checkpoints[data.project]?.id, state.reviewedEvents?.[data.project]);
      const selectedIds = new Set(data.eventIds);
      const selected = pending.filter(event => selectedIds.has(event.id));
      if (selected.length !== data.eventIds.length) fail(409, 'Review queue changed; refresh and try again');
      if (selected.some(event => event.afterHash !== data.versions[event.id])) fail(409, 'A reviewed file changed; refresh and try again');
      const paths = [...new Set(selected.map(event => event.path).filter(Boolean))];
      for (const relative of paths) {
        if (pending.some(event => event.path === relative && !selectedIds.has(event.id))) fail(409, 'Review the remaining changes in this file together');
      }
      if (route === '/api/review/file' && data.expectedFile?.checkout !== project.checkout)
        fail(409, 'Review checkout changed. Reload Commonroom.');
      if (data.expectedFile) {
        const { path, hash } = data.expectedFile;
        if (paths.length !== 1 || paths[0] !== path || typeof hash !== 'string') fail(400, 'Invalid review target.');
        const content = await historicalText(project, path);
        if (content === undefined || digest(content) !== hash || state.snapshots[store.key(data.project, path)]?.hash !== hash)
          fail(409, 'File changed on disk. Review the latest changes.');
      }
      prior = reviewSnapshot(state, data.project, randomUUID());
      const reviewed = (state.reviewedEvents ||= {})[data.project] ||= [];
      reviewed.push(...data.eventIds);
      for (const relative of paths) {
        const snapshot = state.snapshots[store.key(data.project, relative)];
        if (snapshot?.content !== undefined) ((state.reviewBases ||= {})[data.project] ||= {})[relative] = scopedBase(snapshot.content, snapshot.checkout);
        else delete state.reviewBases?.[data.project]?.[relative];
      }
      const review = { id: prior.id, projectId: data.project, kind: 'review', actor: 'Cedrick', eventIds: data.eventIds, createdAt: new Date().toISOString() };
      state.events.push(review);
      return review;
    });
    lastReviews.set(data.project, prior);
    return json(res, 201, { review: result });
  }
  if (route === '/api/threads' && req.method === 'GET') {
    await projectFor(projectId);
    return json(res, 200, { threads: store.state.threads.filter(t => t.projectId === projectId).reverse()
      .map(thread => ({ ...thread, revision: digest(JSON.stringify(thread)) })) });
  }
  if (route === '/api/context' && req.method === 'GET') {
    const project = await projectFor(projectId);
    return json(res, 200, readContext(store.state, project, url.searchParams.get('history') === '1'));
  }
  const contextAction = route.match(/^\/api\/context\/([^/]+)\/(edit|archive|supersede)$/);
  if ((route === '/api/context' || contextAction) && req.method === 'POST') {
    const data = await body(req);
    const project = await projectFor(data.project);
    const result = await store.updateAtomic(state => changeContext(state, project, data, contextAction?.[1], contextAction?.[2]));
    return json(res, contextAction ? 200 : 201, result);
  }
  if (['/api/threads', '/api/agent/threads', '/api/review/threads'].includes(route) && req.method === 'POST') {
    const data = await body(req);
    const agentRequest = route === '/api/agent/threads';
    function sessionFor(state) {
      if (!agentRequest) return null;
      const session = state.sessions.find(s => s.id === data.sessionId && !s.endedAt);
      if (!session || (data.project !== undefined && data.project !== session.projectId)) fail(403, 'Active session for this project required');
      return session;
    }
    const project = await projectFor(sessionFor(store.state)?.projectId ?? data.project);
    if (route === '/api/review/threads' && data.reviewCheckout !== project.checkout)
      fail(409, 'Review checkout changed. Open the file in its original project.');
    if (agentRequest && !data.anchor?.revision) fail(400, 'Read the file and supply its revision');
    if (typeof data.path !== 'string' || !data.path || data.path.split('/').includes('.') ||
        typeof data.text !== 'string' || !data.text.trim() || data.text.length > 10_000) fail(400, 'A file and comment are required');
    return withProjectLock(project.id, async () => {
      const anchor = await checkedAnchor(project, data);
      const thread = await store.update(state => {
        // A session may end while waiting for the project or state lock.
        const session = sessionFor(state);
        const actor = session?.agent ?? 'Cedrick';
        const createdAt = new Date().toISOString();
        const message = { id: randomUUID(), source: session ? 'agent' : 'ui', author: actor, text: data.text.trim(), createdAt,
          ...(session?.chatId ? { chatId: session.chatId } : {}) };
        const thread = { id: randomUUID(), projectId: project.id, path: data.path, anchor, status: 'open', createdAt, messages: [message] };
        state.threads.push(thread);
        state.events.push({ id: randomUUID(), kind: 'thread', projectId: project.id, path: data.path, actor,
          ...(session ? { sessionId: session.id } : {}), threadId: thread.id, messageId: thread.messages.at(-1).id, startLine: thread.anchor.uncertain ? undefined : thread.anchor.line, createdAt });
        return thread;
      });
      return json(res, 201, { thread });
    });
  }
  const deletion = route.match(/^\/api\/threads\/([^/]+)\/delete$/);
  if (deletion && req.method === 'POST') {
    const { project, revision, scope, messageId } = await body(req);
    await projectFor(project);
    if (typeof revision !== 'string' || !revision ||
        !(scope === 'thread' && messageId === undefined || scope === 'message' && typeof messageId === 'string' && messageId)) {
      fail(400, 'Specify the current revision and exactly one deletion target.');
    }
    const removed = await store.updateAtomic(state => {
      const thread = state.threads.find(t => t.projectId === project && t.id === deletion[1]);
      if (!thread) fail(404, 'This thread is no longer available.');
      if (digest(JSON.stringify(thread)) !== revision) fail(409, 'The discussion changed. Review it before deleting.');
      const index = scope === 'message' ? thread.messages.findIndex(m => m.id === messageId) : -1;
      if (scope === 'message' && index < 0) fail(404, 'This comment is no longer available.');
      if (scope === 'thread' || thread.messages.length === 1) {
        state.threads.splice(state.threads.indexOf(thread), 1);
        return true;
      }
      // Before message IDs were recorded on events, both arrays were appended in lockstep.
      const events = state.events.filter(e => e.projectId === project && e.threadId === thread.id && !e.messageDeleted);
      const event = events.find(e => e.messageId === messageId) ||
        (events.length === thread.messages.length && !events[index].messageId ? events[index] : null);
      if (event) event.messageDeleted = true;
      if (index === 0) thread.openingDeleted = true;
      thread.messages.splice(index, 1);
      return false;
    });
    return json(res, 200, { threadDeleted: removed });
  }
  const threadRoute = route.match(/^\/api\/threads\/([^/]+)\/(reply|resolve|reopen|reattach)$/);
  if (threadRoute && req.method === 'POST') {
    const data = await body(req);
    const currentThread = state => {
      const thread = state.threads.find(t => t.id === threadRoute[1]);
      if (!thread) fail(404, 'Thread not found');
      return thread;
    };
    const action = threadRoute[2];
    if (action === 'reattach') {
      if (currentThread(store.state).projectId !== data.project || !data.anchor?.revision) fail(400, 'Project and revision required');
      const project = await projectFor(data.project);
      return withProjectLock(project.id, async () => {
        const anchor = await checkedAnchor(project, data);
        const thread = await store.update(state => {
          const current = currentThread(state);
          current.path = data.path;
          current.anchor = anchor;
          return current;
        });
        return json(res, 200, { thread });
      });
    }
    const thread = await store.update(state => {
      const thread = currentThread(state);
      if (action === 'resolve' || action === 'reopen') {
        thread.status = action === 'resolve' ? 'resolved' : 'open';
        if (action === 'resolve') thread.resolvedAt = new Date().toISOString();
        else delete thread.resolvedAt;
      } else {
        if (!data.text?.trim() || data.text.length > 10_000) fail(400, 'Reply text of up to 10,000 characters required');
        const session = data.sessionId && state.sessions.find(s => s.id === data.sessionId && s.projectId === thread.projectId && !s.endedAt);
        if ((data.author === 'agent' || data.sessionId) && !session) fail(403, 'Active agent session required');
        if (thread.status === 'resolved') fail(409, 'Reopen this thread before replying');
        thread.messages.push({ id: randomUUID(), ...(session && data.requestReply === true ? { requestReply: true } : {}), source: session ? 'agent' : 'ui', author: session?.agent || 'Cedrick', text: data.text.trim(), chatId: session?.chatId || null, createdAt: new Date().toISOString() });
        state.events.push({ id: randomUUID(), kind: 'reply', projectId: thread.projectId, path: thread.path, actor: session?.agent || 'Cedrick', threadId: thread.id, messageId: thread.messages.at(-1).id, startLine: thread.anchor.uncertain ? undefined : thread.anchor.line, createdAt: new Date().toISOString() });
      }
      return thread;
    });
    return json(res, 200, { thread });
  }
  if (route === '/api/agent/session' && req.method === 'POST') {
    const data = await body(req);
    const project = await projectFor(data.project);
    if (data.summary != null && typeof data.summary !== 'string') fail(400, 'Task summary must be text');
    if (typeof data.agent !== 'string' || !data.agent.trim()) fail(400, 'Agent name required');
    const session = { id: randomUUID(), projectId: data.project, checkout: project.checkout, agent: data.agent.trim(), chatId: data.chatId || null, summary: data.summary || '', startedAt: new Date().toISOString(), endedAt: null };
    await store.updateAtomic(state => { state.sessions.push(session); reconcileSessions(state, project.checkout); });
    return json(res, 201, { session });
  }
  const endSession = route.match(/^\/api\/agent\/session\/([^/]+)\/end$/);
  if (endSession && req.method === 'POST') {
    const session = await store.updateAtomic(state => {
      const current = state.sessions.find(s => s.id === endSession[1]);
      if (!current) fail(404, 'Session not found');
      current.endedAt = new Date().toISOString();
      return current;
    });
    return json(res, 200, { session });
  }
  if ((route === '/api/agent/change' || route === '/api/agent/working-file') && req.method === 'POST') {
    const data = await body(req);
    const session = store.state.sessions.find(s => s.id === data.sessionId && !s.endedAt);
    if (!session) fail(403, 'Active agent session required');
    const project = await projectFor(session.projectId);
    if (session.checkout !== project.checkout) fail(403, 'Start a session for this checkout');
    function activeSession(state) {
      const current = state.sessions.find(s => s.id === session.id && !s.endedAt);
      if (!current || current.checkout !== project.checkout) fail(403, 'Start a session for this checkout');
      return current;
    }
    return withProjectLock(project.id, async () => {
      const intent = route === '/api/agent/working-file';
      let entry;
      if (!intent || data.path !== null) {
        if (typeof data.path !== 'string') fail(400, 'Invalid path');
        data.path = normalizeReportPath(data.path);
        entry = await projectPath(project, data.path);
      }
      if (intent) {
        if (data.path !== null) await safeFile(project, data.path);
        await store.updateAtomic(state => {
          const current = activeSession(state);
          current.lastReport = new Date().toISOString();
          current.intent = data.path ? { path: data.path, at: current.lastReport } : null;
        });
        return json(res, 200, { ok: true });
      }
      const { stat } = entry;
      const fileContent = stat.isDirectory() ? undefined : await readText(await safeFile(project, data.path));
      const afterHash = stat.isDirectory() ? 'directory' : digest(fileContent);
      await store.updateAtomic(state => {
        const current = activeSession(state);
        if (afterHash !== 'directory') reportFile(current, data.path);
        else current.lastReport = new Date().toISOString();
        const latestForPath = [...state.events].reverse().find(e => e.projectId === project.id && e.path === data.path && e.kind === 'edit');
        const latest = latestForPath?.checkout === project.checkout && latestForPath.afterHash === afterHash && latestForPath.actor === 'Unknown' ? latestForPath : null;
        if (latest) { latest.observedAs = 'Unknown'; latest.actor = session.agent; latest.source = 'agent'; latest.sessionId = session.id; latest.reportedAt = new Date().toISOString(); }
        else {
          const previous = state.snapshots[store.key(project.id, afterHash === 'directory' ? `${data.path}/` : data.path)];
          if (!previous || previous.hash !== afterHash) {
            const unknownBase = !previous && (!state.scannedProjects?.[project.id] || state.seenPaths?.[project.id]?.[data.path] === 'baseline');
            if (afterHash !== 'directory') store.captureReviewBase(state, project.id, data.path, !previous && state.seenPaths?.[project.id]?.[data.path] === 'pending-create', project.checkout);
            recordText(state, { checkout: project.checkout, projectId: project.id, path: data.path, actor: session.agent, source: 'agent', sessionId: session.id, beforeHash: previous?.hash || null, afterHash, changeType: afterHash === 'directory' ? 'directory' : previous || unknownBase ? 'edit' : 'create', ...(afterHash !== 'directory' && (previous?.content !== undefined || !previous) ? changedLines(previous?.content || '', fileContent) : {}) }, previous?.checkout === project.checkout ? previous.content : undefined, fileContent);
            if (afterHash !== 'directory' && !pendingReviewEvents(state.events.filter(event => event.projectId === project.id), state.checkpoints[project.id]?.id, state.reviewedEvents?.[project.id]).some(event => event.path === data.path)) delete state.reviewBases[project.id][data.path];
          }
        }
        state.snapshots[store.key(project.id, afterHash === 'directory' ? `${data.path}/` : data.path)] = { checkout: project.checkout, hash: afterHash, content: fileContent, observedAt: new Date().toISOString() };
      });
      return json(res, 200, { hash: afterHash });
    });
  }
  if (route === '/api/agent/context' && req.method === 'GET') {
    const project = await projectFor(projectId);
    const activity = await projectActivity(project);
    return json(res, 200, { openThreads: store.state.threads.filter(t => t.projectId === projectId && t.status === 'open'), recentEvents: activity.events.slice(-30), contextNotes: readContext(store.state, project).notes, api: { createThread: 'POST /api/agent/threads', startSession: 'POST /api/agent/session', reportChange: 'POST /api/agent/change', reply: 'POST /api/threads/:id/reply', addContext: 'POST /api/context' } });
  }
  if (route === '/api/agent/activity-summary' && req.method === 'POST') {
    const data = await body(req);
    const session = store.state.sessions.find(s => s.id === data.sessionId && !s.endedAt);
    if (!session) fail(403, 'Active agent session required');
    if (!Array.isArray(data.eventIds) || !data.eventIds.length || data.eventIds.length > 30
      || new Set(data.eventIds).size !== data.eventIds.length || !data.title?.trim() || data.title.length > 160
      || typeof data.description !== 'string' || data.description.length > 2000) fail(400, 'Event IDs, title, and description required');
    const events = data.eventIds.map(id => store.state.events.find(e => e.id === id && e.projectId === session.projectId && e.kind === 'edit'));
    if (events.some(e => !e)) fail(400, 'Only edit events from this project can be summarized');
    if (store.state.summaries.some(s => s.eventIds.some(id => data.eventIds.includes(id)))) fail(409, 'An event is already summarized');
    const summary = { id: randomUUID(), projectId: session.projectId, eventIds: data.eventIds, title: data.title.trim(), description: data.description.trim(), actor: session.agent, path: events[0].path, paths: [...new Set(events.map(e => e.path))], startLine: events[0].startLine, createdAt: new Date().toISOString() };
    await store.update(state => { state.summaries.push(summary); });
    return json(res, 201, { summary });
  }
  fail(404, 'Endpoint not found');
}

let vite;
if (process.env.NODE_ENV !== 'production') {
  const { createServer } = await import('vite');
  vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'spa' });
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${host}:${port}`);
    if (req.headers.host && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host)) fail(403, 'Local access only');
    if (req.headers.origin && !new URL(req.headers.origin).hostname.match(/^(127\.0\.0\.1|localhost)$/)) fail(403, 'Local origin required');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (vite) return vite.middlewares(req, res, () => json(res, 404, { error: 'Not found' }));
    const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.resolve(root, 'dist', relative);
    if (!file.startsWith(`${path.resolve(root, 'dist')}${path.sep}`)) fail(403, 'Invalid path');
    const bytes = await fs.readFile(file);
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }); res.end(bytes);
  } catch (error) { json(res, error.status || 500, { error: error.message }); }
});
server.listen(port, host, () => console.log(`Commonroom: http://${host}:${server.address().port}`));
