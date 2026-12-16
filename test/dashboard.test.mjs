import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdir, symlink, unlink, readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

test('dashboard scopes status, verifies starts and never forwards dashboard internals', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'room-dashboard-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const listener = createServer();
  const port = await listen(listener);
  t.after(() => listener.close());
  const service = { id: 'web', name: 'Web app', port, isStarting: false, dashboardRunning: false,
    isPortOpen: false, isExternal: false, command: 'private command', recentLogs: ['private logs'] };
  const main = { id: 'sample', directory, services: [service], links: [
    { label: 'Docs', url: 'https://example.test/docs?token=private#private' },
    { label: 'Duplicate', url: 'https://example.test/docs' },
    { label: 'Invalid', url: 'javascript:alert(1)' },
    { label: 'Invalid', url: 'https://user:private@example.test' },
  ] };
  const other = { id: 'other', directory, services: [{ ...service, port: 9999, id: 'other-web' }] };
  const requests = [];
  let offline = false;
  let rejectStart = false;
  let beforeSample;
  const mock = createServer(async (req, res) => {
    if (offline) return res.writeHead(503).end();
    if (req.url === '/api/status') {
      if (beforeSample) await beforeSample();
      return res.end(JSON.stringify({ projects: [main, other] }));
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push([req.url, JSON.parse(raw)]);
    res.end(JSON.stringify({ success: !rejectStart, pid: 1111 }));
  });
  const dashboardPort = await listen(mock);
  t.after(() => { mock.close(); mock.closeAllConnections(); });
  const config = join(directory, 'projects.json');
  await writeFile(config, JSON.stringify({ projects: [main, other] }));
  const child = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: '0', NODE_ENV: 'production',
    LOCAL_DEV_DASHBOARD_CONFIG: config, LOCAL_DEV_DASHBOARD_PORT: String(dashboardPort),
    COMMONROOM_STATE_PATH: join(directory, 'state.json') }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
  });
  let origin;
  for await (const line of createInterface({ input: child.stdout })) {
    origin = line.match(/^Commonroom: (http:\/\/127\.0\.0\.1:\d+)$/)?.[1];
    if (origin) break;
  }
  assert.ok(origin);
  const status = () => fetch(origin + '/api/dashboard?project=sample');
  const get = async () => (await status()).json();
  const initial = await get();
  assert.equal(initial.services.length, 1);
  assert.equal(initial.services[0].status, 'Stopped');
  assert.deepEqual(initial.links, [{ name: 'Docs', url: 'https://example.test/docs' }]);
  assert.doesNotMatch(JSON.stringify(initial), /private|other-web|command|recentLogs|directory/);
  await t.test('MCP shares only sanitized project destinations and never reuses a stale status', async () => {
    const client = new Client({ name: 'test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath, args: ['bridge/mcp.mjs'], env: { COMMONROOM_URL: origin },
    });
    const name = 'commonroom_project_links';
    const lookup = async (project = 'sample') => {
      const result = await client.callTool({ name, arguments: { project } });
      assert.ok(!result.isError);
      return JSON.parse(result.content[0].text);
    };
    const shareURL = origin + '/api/link-sharing?project=sample';
    const catalog = await (await fetch(origin + '/api/projects')).json();
    const scope = catalog.projects.find(p => p.id === 'sample').linkScope;
    const headers = { origin, 'x-link-scope': scope, 'x-commonroom': 'link-sharing', 'content-type': 'application/json' };
    const share = body => fetch(shareURL, { method: 'POST', headers, body: JSON.stringify(body) });
    await client.connect(transport);
    try {
      const tools = (await client.listTools()).tools;
      assert.equal(tools.find(tool => tool.name === name).annotations.readOnlyHint, true);
      assert.equal((await client.callTool({ name, arguments: { project: 'missing' } })).isError, true);
      const sample = await lookup();
      assert.equal(sample.dashboard, 'connected');
      assert.ok(Number.isFinite(Date.parse(sample.checkedAt)));
      assert.deepEqual(sample.services, [{ name: 'Web app', url: 'http://localhost:' + port + '/', status: 'Stopped' }]);
      assert.deepEqual(sample.links, []);
      assert.equal((await fetch(shareURL)).status, 403);
      const readShares = async () => (await fetch(shareURL, { headers })).json();
      const { revision } = await readShares();
      const wrong = { ...headers, 'x-link-scope': 'wrong-checkout' };
      assert.equal((await fetch(shareURL, { headers: wrong })).status, 409);
      const payload = { id: 'local', action: 'share', revision, name: 'Docs', url: 'https://example.test/docs?token=private#private' };
      assert.equal((await share({ ...payload, url: 'https://user:pass@example.test' })).status, 400);
      assert.equal((await share({ ...payload, url: 'javascript:alert(1)' })).status, 400);
      const granted = await (await share(payload)).json();
      assert.equal((await share(payload)).status, 409);
      assert.deepEqual((await lookup()).links, [{ name: 'Docs', url: 'https://example.test/docs' }]);
      assert.deepEqual((await lookup('other')).links, []);
      assert.doesNotMatch(await readFile(join(directory, 'state.json'), 'utf8'), /private/);
      service.isStarting = true;
      assert.equal((await lookup()).services[0].status, 'Unknown');
      service.isStarting = false;
      main.directory = tmpdir();
      const unmatched = await lookup();
      assert.equal(unmatched.dashboard, 'unmatched');
      assert.deepEqual(unmatched.services, []);
      main.directory = directory;
      offline = true;
      const down = await lookup();
      assert.equal(down.dashboard, 'unavailable');
      assert.deepEqual(down.services, []);
      assert.deepEqual(down.links, [{ name: 'Docs', url: 'https://example.test/docs' }]);
      assert.equal((await share({ id: 'local', action: 'revoke', revision: granted.revision })).status, 200);
      assert.deepEqual((await lookup()).links, []);
      assert.equal((await share(payload)).status, 409, 'initial revision stays stale after revocation');
      const empty = await readShares();
      assert.notEqual(empty.revision, revision);
      assert.equal((await share({ action: 'revoke', id: 'local', revision: empty.revision })).status, 200);
      assert.equal((await share({ ...payload, revision: empty.revision })).status, 409, 'absent revocation invalidates pending share');
      const fresh = await readShares();
      assert.equal((await share({ ...payload, revision: fresh.revision })).status, 200);
      assert.deepEqual((await lookup()).links, [{ name: 'Docs', url: 'https://example.test/docs' }]);
      offline = false;
      assert.equal((await lookup()).services[0].status, 'Stopped');
      if (process.platform !== 'win32') {
        const alias = join(directory, 'checkout');
        const next = join(directory, 'other');
        await mkdir(next);
        await symlink(directory, alias);
        main.directory = alias;
        await writeFile(config, JSON.stringify({ projects: [main, other] }));
        const readBeforeMove = await readShares();
        beforeSample = async () => {
          const readBeforeMove = await readShares();
        beforeSample = null;
          await unlink(alias);
          await symlink(next, alias);
        };
        const changed = await lookup();
        assert.equal(changed.dashboard, 'unmatched');
        assert.deepEqual(changed.services, []);
        assert.equal((await share({ ...payload, revision: readBeforeMove.revision })).status, 409);
        assert.deepEqual((await lookup()).links, []);
        main.directory = directory;
        await writeFile(config, JSON.stringify({ projects: [main, other] }));
      }
      assert.equal(requests.length, 0);
    } finally { await client.close(); }
  });
  const start = (extra, source = origin) => fetch(origin + '/api/dashboard/start', { method: 'POST',
    headers: { origin: source, 'x-commonroom': 'start', 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'sample', serviceId: 'web', revision: initial.services[0].revision, ...extra }) });
  assert.equal((await start({}, 'http://localhost:1234')).status, 403);
  assert.equal((await start({ command: 'unexpected' })).status, 400);
  assert.equal((await start({ serviceId: 'other-web' })).status, 409);
  assert.equal((await start()).status, 409); // occupied despite stale dashboard sample
  await new Promise(resolve => listener.close(resolve));
  main.directory = tmpdir();
  assert.deepEqual((await get()).services, []);
  assert.equal((await start()).status, 409);
  main.directory = directory;
  service.command = 'changed';
  assert.equal((await start()).status, 409);
  service.command = 'private command';
  other.services[0].id = 'web';
  assert.equal((await get()).services[0].canStart, false);
  assert.equal((await start()).status, 409);
  other.services[0].id = 'other-web';
  Object.assign(service, { isPortOpen: true, isExternal: true });
  assert.equal((await get()).services[0].status, 'External');
  assert.equal((await start()).status, 409);
  Object.assign(service, { dashboardRunning: true, isExternal: false });
  assert.equal((await get()).services[0].status, 'Running');
  assert.equal((await start()).status, 409);
  Object.assign(service, { isPortOpen: false, isStarting: true });
  assert.equal((await get()).services[0].status, 'Starting');
  assert.equal((await start()).status, 409);
  Object.assign(service, { isStarting: false });
  assert.equal((await get()).services[0].status, 'Unknown');
  service.dashboardRunning = false;
  offline = true;
  assert.equal((await status()).status, 503);
  assert.equal((await start()).status, 503);
  offline = false;
  assert.equal(requests.length, 0);
  rejectStart = true;
  assert.equal((await start()).status, 502);
  rejectStart = false;
  const accepted = await start();
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { accepted: true });
  assert.deepEqual(requests, Array(2).fill(['/api/start', { serviceId: 'web' }]));
});
