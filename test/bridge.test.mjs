import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('MCP reads establish baselines and agent questions stay in their session project', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-mcp-'));

  const projects = ['one', 'two'].map(id => ({ id, directory: path.join(root, id) }));
  const file = 'a & b.ts';
  for (const { directory } of projects) {
    await fs.mkdir(directory);
    await fs.writeFile(path.join(directory, file), 'const ready = true;\nrun()');
  }
  const dir = projects[0].directory;
  await fs.writeFile(path.join(dir, 'big'), Buffer.alloc(1000001));
  const config = path.join(root, 'projects.json');
  await fs.writeFile(config, JSON.stringify({ projects }));
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
  const origin = 'http://127.0.0.1:' + port;
  await fs.writeFile(path.join(root, 'state.json'), JSON.stringify({ sessions: [
    { id: 'legacy', agent: 'Prior', projectId: 'one', summary: 'Previous checkout', startedAt: new Date().toISOString() },
  ] }));
  const server = spawn(process.execPath, ['server.mjs'], { env: {
    ...process.env, PORT: String(port), NODE_ENV: 'production',
    LOCAL_DEV_DASHBOARD_CONFIG: config, COMMONROOM_STATE_PATH: path.join(root, 'state.json'),
  } });

  const client = new Client({ name: 'test', version: '1' });
  t.after(async () => {
    await client.close();
    server.kill();
    await fs.rm(root, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['bridge/mcp.mjs'], env: { COMMONROOM_URL: origin } }));
  for (let i = 0; i < 50; i++) {
    if (await fetch(origin + '/api/projects').then(r => r.ok, () => false)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of ['commonroom_read_file', 'commonroom_create_thread']) assert.ok(tools.includes(name));
  async function call(name, args, error = false) {
    const response = await client.callTool({ name: 'commonroom_' + name, arguments: args });
    const text = response.content[0].text;
    assert.equal(!!response.isError, error, text);
    return error ? text : JSON.parse(text);
  }
  const target = { project: 'one', path: file };
  const context = () => call('context', { project: 'one' });
  const before = await call('read_file', target);
  assert.equal(before.content, 'const ready = true;\nrun()');
  assert.deepEqual(await call('read_file', target), before);
  for (const name of ['missing', 'big', '../projects.json']) await call('read_file', { ...target, path: name }, true);
  assert.deepEqual((await context()).recentEvents, []);
  const { session } = await call('start_session', { project: 'one', agent: 'Helper' });
  const sessionId = session.id;
  const sessions = async () => (await call('events', { project: 'one' })).sessions;
  await call('working_file', { sessionId: 'legacy', path: null }, true);
  await call('report_change', { sessionId: 'legacy', path: file }, true);
  assert.deepEqual((await sessions()).map(s => s.agent), ['Helper']);
  await fs.symlink(dir, path.join(dir, 'alias'));
  await call('working_file', { sessionId, path: 'alias/' + file }, true);
  await call('report_change', { sessionId, path: 'alias/' + file }, true);
  await call('working_file', { sessionId, path: './' + file });
  assert.equal((await sessions())[0].intent, file);
  assert.deepEqual((await sessions())[0].files, []);
  await call('working_file', { sessionId, path: null });
  assert.equal((await sessions())[0].intent, null);
  await call('working_file', { sessionId, path: '../projects.json' }, true);
  await call('working_file', { sessionId, path: file });
  const question = { sessionId, path: file, text: 'Why?', revision: before.hash, anchor: { kind: 'symbol', symbol: 'ready' } };
  for (const invalid of [{ project: 'two' }, { sessionId: 'missing' }, { path: '../projects.json' },
    { anchor: { kind: 'range', line: 1, endLine: 3 } }, { anchor: { kind: 'line', line: 3 } }]) {
    await call('create_thread', { ...question, ...invalid }, true);
  }
  const { threadId, url, thread } = await call('create_thread', question);
  assert.equal(thread.messages[0].author, 'Helper');
  assert.equal(thread.messages[0].source, 'agent');
  assert.equal(thread.messages[0].chatId, undefined);
  assert.equal(new URL(url).origin, origin);
  assert.deepEqual(Object.fromEntries(new URL(url).searchParams), { project: 'one', file, thread: threadId });
  assert.deepEqual((await context()).recentEvents.map(e => e.kind), ['thread']);
  assert.deepEqual((await call('context', { project: 'two' })).openThreads, []);
  const reply = await fetch(origin + '/api/threads/' + threadId + '/reply', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Keep it' }),
  });
  assert.ok(reply.ok);
  assert.equal((await context()).openThreads[0].messages[1].text, 'Keep it');
  await fs.writeFile(path.join(dir, file), 'const ready = false;\nrun()');
  await call('create_thread', question, true);
  const after = await call('read_file', target);
  assert.equal((await context()).recentEvents.at(-1).actor, 'Unknown');
  await call('report_change', { sessionId, path: './' + file });
  assert.equal((await sessions())[0].intent, null);
  await call('report_change', { sessionId, path: file });
  assert.equal((await sessions())[0].files.length, 1);
  assert.equal((await sessions())[0].intent, null);
  assert.equal((await sessions())[0].files[0].path, file);
  const edits = (await context()).recentEvents.filter(e => e.kind === 'edit');
  assert.equal(edits.length, 1);
  assert.equal(edits[0].actor, 'Helper');
  assert.equal(edits[0].beforeHash, before.hash);
  assert.equal(edits[0].afterHash, after.hash);
  const diff = await (await fetch(origin + '/api/review/diff?' + new URLSearchParams(target))).json();
  assert.match(JSON.stringify(diff.hunks), /ready = true/);
  assert.match(await call('create_thread', question, true), /File changed/);
  const fresh = await call('read_file', target);
  const line = fresh.content.split('\n').findIndex(text => text.includes('false')) + 1;
  const decision = await call('create_thread', { ...question, revision: fresh.hash, anchor: { kind: 'line', line } });
  assert.equal(decision.thread.anchor.snippet, 'const ready = false;');
  const followUp = await call('reply', { sessionId, threadId, text: 'Another decision', requestReply: true });
  assert.equal(followUp.thread.messages.at(-1).requestReply, true);
  await call('working_file', { sessionId, path: file });
  const renamed = await fetch(origin + '/api/fs', { method: 'POST', body: JSON.stringify({
    project: 'one', action: 'rename', path: file, newPath: 'renamed.ts',
  }) });
  assert.equal(renamed.status, 200);
  assert.equal((await sessions())[0].intent, 'renamed.ts');
  assert.equal((await sessions())[0].files[0].path, 'renamed.ts');
  await call('report_change', { sessionId, path: 'renamed.ts' });
  assert.equal((await sessions())[0].intent, null);
  const { note } = await call('add_context', { sessionId, project: 'one', title: 'Build', text: 'Original' });
  const guidance = async () => (await context()).contextNotes;
  assert.deepEqual(await guidance(), [note]);
  async function change(target, action, data = {}, status = 200) {
    const response = await fetch(origin + '/api/context/' + target.id + '/' + action, {
      method: 'POST', body: JSON.stringify({ project: 'one', revision: target.revision, ...data }),
    });
    assert.equal(response.status, status);
    return (await response.json()).note;
  }
  const edited = await change(note, 'edit', { title: 'Build', text: 'Updated' });
  assert.deepEqual(await guidance(), [edited]);
  assert.equal(edited.author, 'Helper');
  assert.equal(edited.editedBy, 'Cedrick');
  assert.equal(edited.history, undefined);
  await change(note, 'archive', {}, 409);
  await change(edited, 'archive', { project: 'two' }, 404);
  const next = await change(edited, 'supersede', { title: 'Release', text: 'Current', sessionId });
  assert.deepEqual(await guidance(), [next]);
  assert.equal(next.supersedes, note.id);
  await change(next, 'archive');
  assert.deepEqual(await guidance(), []);
  const { notes } = await (await fetch(origin + '/api/context?project=one&history=1')).json();
  assert.equal(notes[0].history[0].text, 'Original');
  assert.equal(notes[0].replacedBy, next.id);
  assert.equal(notes[1].status, 'archived');
  await call('end_session', { sessionId });
  assert.deepEqual(await sessions(), []);
  await call('working_file', { sessionId, path: file }, true);
  await call('create_thread', { ...question, revision: after.hash }, true);
});
