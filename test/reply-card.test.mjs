import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('reply cards and plain links target the saved thread without extra posts', async t => {
  const thread = { id: 't1', projectId: 'demo & more', path: 'a#b.ts', anchor: { line: 5 },
    messages: [{ text: 'Why use memo?' }, { text: 'Answer' }] };
  const posts = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    posts.push([req.method, req.url, JSON.parse(body)]);
    if (posts.length > 2) { res.writeHead(403); res.end(JSON.stringify({ error: 'Session ended' })); return; }
    res.end(JSON.stringify({ thread }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const client = new Client({ name: 'test', version: '1' });
  t.after(async () => { await client.close(); server.close(); });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['bridge/mcp.mjs'], env: { COMMONROOM_URL: origin } }));
  const tool = (await client.listTools()).tools.find(t => t.name === 'commonroom_reply');
  const uri = tool._meta.ui.resourceUri;
  const resource = await client.readResource({ uri });
  assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(resource.contents[0].text, /ui\/open-link/);
  for (const linked of [true, false]) {
    const link = await client.callTool({ name: 'commonroom_link', arguments: {
      project: thread.projectId, line: 5, ...(linked ? { thread: thread.id } : {}),
    } });
    assert.equal(new URL(JSON.parse(link.content[0].text).url).searchParams.get('line'), linked ? null : '5');
  }
  assert.equal(posts.length, 0);
  const reply = () => client.callTool({ name: tool.name, arguments: { threadId: 't1', sessionId: 's1', text: 'Answer' } });
  const result = await reply();
  assert.deepEqual(posts, [['POST', '/api/threads/t1/reply', { author: 'agent', sessionId: 's1', text: 'Answer' }]]);
  const card = result.structuredContent;
  assert.equal(card.line, 5);
  assert.equal(card.question, thread.messages[0].text);
  assert.equal(result.content[1].text, card.url);
  assert.equal(new URL(card.url).origin, origin);
  assert.deepEqual(Object.fromEntries(new URL(card.url).searchParams), { project: thread.projectId, file: thread.path, thread: thread.id });
  thread.anchor.uncertain = true;
  assert.equal(new URL((await reply()).structuredContent.url).searchParams.has('line'), false);
  const error = await reply();
  assert.ok(error.isError);
  assert.equal(error.structuredContent, undefined);

  const parent = { postMessage() {} };
  const elements = { button: {}, output: {}, small: {}, strong: {} };
  let receive;
  vm.runInNewContext(resource.contents[0].text.split('<script>')[1].split('</script>')[0], {
    parent, document: { querySelector: key => elements[key], body: { scrollHeight: 60 } },
    window: { addEventListener(type, handler) { receive = handler; } },
  });
  const render = params => receive({ source: parent, data: { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params } });
  render(result);
  assert.equal(elements.button.hidden, false);
  render(error);
  assert.equal(elements.button.hidden, true);
  assert.equal(elements.output.textContent, 'Reply failed. Session ended');
  render({});
  assert.equal(elements.output.textContent, 'Thread link unavailable');
  render(result);
  assert.equal(elements.output.textContent, '');
});
