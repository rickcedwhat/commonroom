#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const origin = process.env.COMMONROOM_URL || 'http://127.0.0.1:4011';
const server = new McpServer({ name: 'commonroom', version: '0.1.0' });
const result = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
async function request(route, method = 'GET', payload) {
  const response = await fetch(`${origin}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Commonroom API returned ${response.status}`);
  return data;
}
const register = (name, description, inputSchema, handler, readOnly = false) => {
  server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: readOnly } }, async args => {
    try { return result(await handler(args)); }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
  });
};

register('commonroom_projects', 'List local projects registered in Commonroom.', {}, () => request('/api/projects'), true);
register('commonroom_context', 'Read open code questions, shared context notes, and recent activity for a project.', { project: z.string() }, ({ project }) => request(`/api/agent/context?project=${encodeURIComponent(project)}`), true);
register('commonroom_read_file', 'Read a project-relative text file before editing or asking a question. Returns path, content and revision hash.', {
  project: z.string().min(1), path: z.string().min(1),
}, args => request('/api/file?' + new URLSearchParams(args)), true);

register('commonroom_create_thread', 'Ask the human a question at a line, range or unique declaration. Immediately before asking, call commonroom_read_file again. Choose the anchor from its content and use its hash as revision.', {
  sessionId: z.string().min(1), project: z.string().optional(), path: z.string().min(1),
  text: z.string().trim().min(1).max(10000), revision: z.string().min(1),
  anchor: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('line'), line: z.number().int().positive() }),
    z.object({ kind: z.literal('range'), line: z.number().int().positive(), endLine: z.number().int().positive() }),
    z.object({ kind: z.literal('symbol'), symbol: z.string().min(1) }),
  ]),
}, async ({ revision, anchor, ...args }) => {
  const { thread } = await request('/api/agent/threads', 'POST', { ...args, anchor: { ...anchor, revision } });
  const url = new URL(origin);
  url.search = new URLSearchParams({ project: thread.projectId, file: thread.path, thread: thread.id });
  return { threadId: thread.id, url: url.href, thread };
});

register('commonroom_events', 'Read edit activity and agent summaries for a project.', { project: z.string() }, ({ project }) => request(`/api/events?project=${encodeURIComponent(project)}`), true);
register('commonroom_start_session', 'Start an attributable agent session before changing project files or answering IDE threads.', { project: z.string(), agent: z.string(), chatId: z.string().optional(), summary: z.string().optional() }, args => request('/api/agent/session', 'POST', args));
register('commonroom_report_change', 'Report a file changed by the active agent session after writing it.', { sessionId: z.string(), path: z.string() }, args => request('/api/agent/change', 'POST', args));
register('commonroom_reply', 'Post an answer to an IDE comment thread and associate it with the active Codex chat.', { threadId: z.string(), sessionId: z.string(), text: z.string() }, ({ threadId, sessionId, text }) => request(`/api/threads/${encodeURIComponent(threadId)}/reply`, 'POST', { author: 'agent', sessionId, text }));
register('commonroom_summarize_edits', 'Publish one readable activity summary for selected raw edit events. Raw events remain available.', { sessionId: z.string(), eventIds: z.array(z.string()), title: z.string(), description: z.string() }, args => request('/api/agent/activity-summary', 'POST', args));
register('commonroom_add_context', 'Add a project decision, goal, or constraint to the shared context pane.', { project: z.string(), sessionId: z.string(), title: z.string(), text: z.string() }, args => request('/api/context', 'POST', args));
register('commonroom_end_session', 'End an agent session after its work is reported.', { sessionId: z.string() }, ({ sessionId }) => request(`/api/agent/session/${encodeURIComponent(sessionId)}/end`, 'POST', {}));
register('commonroom_link', 'Create a local IDE link to a project file, code line, or comment thread for a clickable chat card.', { project: z.string(), file: z.string().optional(), line: z.number().int().positive().optional(), thread: z.string().optional() }, ({ project, file, line, thread }) => {
  const url = new URL(origin);
  url.searchParams.set('project', project);
  if (file) url.searchParams.set('file', file);
  if (line) url.searchParams.set('line', String(line));
  if (thread) url.searchParams.set('thread', thread);
  return { url: url.toString() };
}, true);

await server.connect(new StdioServerTransport());
