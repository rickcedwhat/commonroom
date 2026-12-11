import * as monaco from 'monaco-editor';
import EditorWorker from '../node_modules/monaco-editor/esm/vs/editor/editor.worker.js?worker';
import TsWorker from '../node_modules/monaco-editor/esm/vs/language/typescript/ts.worker.js?worker';
import JsonWorker from '../node_modules/monaco-editor/esm/vs/language/json/json.worker.js?worker';
import CssWorker from '../node_modules/monaco-editor/esm/vs/language/css/css.worker.js?worker';
import HtmlWorker from '../node_modules/monaco-editor/esm/vs/language/html/html.worker.js?worker';
import './style.css';

self.MonacoEnvironment = { getWorker(_, label) {
  if (label === 'typescript' || label === 'javascript') return new TsWorker();
  if (label === 'json') return new JsonWorker();
  if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
  if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
  return new EditorWorker();
} };

const qs = new URLSearchParams(location.search);
const state = {
  project: qs.get('project') || localStorage.getItem('commonroom-project') || 'career-hub',
  file: qs.get('file') || '', lineTarget: Number(qs.get('line')) || null, branch: '', projects: [], tree: [], threads: [], events: [], summaries: [], contextNotes: [],
  panel: 'activity', panelOpen: true, threadsScope: 'file', activeThread: qs.get('thread') || null,
  anchor: null, hash: '', savedContent: '', loading: false, saveTimer: null, saving: false,
  reviewedId: '', pending: [], showHistory: false, conflict: false,
};
const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const api = async (url, options = {}) => {
  const response = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: response.status, data });
  return data;
};
const projectQuery = () => `project=${encodeURIComponent(state.project)}`;
const fileQuery = file => `${projectQuery()}&path=${encodeURIComponent(file)}`;
const stamp = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '';
const fileLanguage = file => ({ ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', json: 'json', py: 'python', md: 'markdown', css: 'css', html: 'html', mjs: 'javascript' })[file.split('.').pop()] || 'plaintext';

$('#app').innerHTML = `
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">commonroom<span class="brand-dot">.</span></div>
      <div class="project-picker"><label for="project-select">Project</label><select id="project-select" aria-label="Project"></select></div>
      <span id="branch" class="branch"></span><span class="top-spacer"></span>
      <button id="files-toggle" class="top-action mobile-files" type="button">Files</button>
      <span class="local-status"><span class="live-dot"></span> Local workspace</span>
      <button id="questions-shortcut" class="top-action" type="button">Questions <span id="question-count">0</span></button>
    </header>
    <div class="work-area">
      <aside class="explorer"><div class="explorer-head"><span>EXPLORER</span><span id="file-count"></span></div><div id="file-tree" class="file-tree"></div></aside>
      <main class="main-area">
        <div class="filebar"><div class="filebar-title"><span class="file-icon">{ }</span><strong id="file-name">Choose a file</strong><span id="file-path"></span></div><span class="filebar-spacer"></span><span id="save-state" class="save-state"></span><button id="panel-open" class="icon-button hidden" type="button" aria-label="Show side panel" title="Show side panel">▤</button></div>
        <div id="notice" class="notice hidden" role="status"></div>
        <div id="editor" class="editor" aria-label="Code editor"></div>
        <div id="empty-editor" class="empty-editor">Select a file to read and edit local code.<br><span>Comments, questions, and changes stay connected to this project.</span></div>
        <div class="statusbar"><span id="cursor-position">Line 1, Column 1</span><span class="status-spacer"></span><span id="language-label">Text</span><span>⌘⌥M to comment</span></div>
      </main>
      <aside id="side-panel" class="side-panel"><div class="panel-head"><div class="panel-tabs"><button data-panel="activity" class="selected">Activity</button><button data-panel="threads">Threads</button><button data-panel="context">Context</button></div><button id="panel-close" class="icon-button" type="button" aria-label="Hide side panel" title="Hide side panel">⟩</button></div><div id="panel-content" class="panel-content"></div></aside>
    </div>
  </div>`;

const editor = monaco.editor.create($('#editor'), {
  value: '', language: 'plaintext', theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'vs-dark' : 'vs',
  automaticLayout: true, minimap: { enabled: false }, fontSize: 14, lineHeight: 22,
  glyphMargin: true, lineNumbersMinChars: 3, scrollBeyondLastLine: false, smoothScrolling: true,
  renderWhitespace: 'selection', bracketPairColorization: { enabled: true },
  padding: { top: 14, bottom: 14 }, wordWrap: 'off',
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => monaco.editor.setTheme(e.matches ? 'vs-dark' : 'vs'));

function notice(message, type = 'info') {
  const el = $('#notice'); el.textContent = message; el.className = `notice ${type}`;
}
function clearNotice() { $('#notice').className = 'notice hidden'; }
function updateUrl() {
  const url = new URL(location.href); url.searchParams.set('project', state.project);
  if (state.file) url.searchParams.set('file', state.file); else url.searchParams.delete('file');
  if (state.lineTarget) url.searchParams.set('line', String(state.lineTarget)); else url.searchParams.delete('line');
  if (state.activeThread) url.searchParams.set('thread', state.activeThread); else url.searchParams.delete('thread');
  history.replaceState(null, '', url);
}
function renderProjects() {
  $('#project-select').innerHTML = state.projects.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');
  $('#project-select').value = state.project;
}
function countFiles(nodes) { return nodes.reduce((n, item) => n + (item.type === 'file' ? 1 : countFiles(item.children || [])), 0); }
function pendingEvents() {
  return state.pending;
}
function renderTree() {
  const expanded = new Map([...document.querySelectorAll('#file-tree details.folder')].map(el => [el.dataset.folder, el.open]));
  const changed = new Set(pendingEvents().map(e => e.path));
  function node(item, depth) {
    if (item.type === 'directory') return `<details class="folder" data-folder="${escapeHtml(item.path)}" ${expanded.has(item.path) ? expanded.get(item.path) ? 'open' : '' : depth < 2 ? 'open' : ''}><summary style="--depth:${depth}"><span class="folder-icon">▾</span>${escapeHtml(item.name)}</summary>${(item.children || []).map(child => node(child, depth + 1)).join('')}</details>`;
    return `<button class="tree-file ${item.path === state.file ? 'active' : ''}" data-file="${escapeHtml(item.path)}" style="--depth:${depth}" title="${escapeHtml(item.path)}"><span class="tree-file-name">${escapeHtml(item.name)}</span>${changed.has(item.path) ? '<span class="change-dot" aria-label="Changed since review"></span>' : ''}</button>`;
  }
  $('#file-tree').innerHTML = state.tree.map(item => node(item, 0)).join('');
  $('#file-count').textContent = countFiles(state.tree);
  $('#branch').textContent = state.branch ? `⎇ ${state.branch}` : '';
}
function renderQuestionsCount() { $('#question-count').textContent = state.threads.filter(t => t.status === 'open' && t.messages.length === 1).length; }
function eventSummary(event) {
  if (event.kind === 'context') return `${event.actor} added project context`;
  if (event.kind === 'summary') return event.title;
  if (event.kind === 'review') return 'Cedrick marked the project reviewed';
  if (event.kind === 'edit') return event.actor === 'Unknown' ? `Unattributed ${event.changeType === 'directory' ? 'directory' : 'change'}: ${event.path}` : event.actor === 'Cedrick' ? `Edited ${event.path}` : `${event.actor} ${event.changeType === 'directory' || event.changeType === 'create' ? 'created' : 'edited'} ${event.path}`;
  if (event.kind === 'thread') return `${event.actor} started a thread`;
  if (event.kind === 'reply') return `${event.actor} replied to a thread`;
  return event.kind;
}
function eventCard(event) {
  return `<div class="event-row ${event.actor === 'Unknown' ? 'unattributed' : ''}"><button class="event-card" data-event-file="${event.changeType === 'directory' ? '' : escapeHtml(event.path || '')}" data-event-directory="${event.changeType === 'directory' ? escapeHtml(event.path) : ''}" data-event-line="${event.startLine || 1}" data-event-thread="${escapeHtml(event.threadId || '')}"><span class="event-glyph ${event.actor === 'Cedrick' ? 'human' : event.actor === 'Unknown' ? 'unknown' : 'agent'}"></span><span class="event-copy"><strong>${escapeHtml(eventSummary(event))}</strong>${event.kind === 'summary' ? `<span class="event-description">${escapeHtml(event.description)}${event.paths?.length > 1 ? ` · ${event.paths.length} files` : ''}</span>` : ''}<small>${event.kind === 'summary' ? 'Agent summary · ' : ''}${escapeHtml(event.actor)} · ${stamp(event.updatedAt || event.createdAt)}${event.count > 1 ? ` · ${event.count} saves` : ''}${event.observedAs ? ' · first observed as Unknown' : ''}</small></span></button>${event.actor === 'Unknown' ? `<button class="unknown-info" title="This change was observed on disk but was not reported through the Commonroom agent bridge. If an agent made it, ask that agent to use the bridge." aria-label="Why is this change Unknown?">ⓘ</button><button class="copy-agent" data-copy-path="${escapeHtml(event.path)}">Copy instructions for agent</button>` : ''}</div>`;
}
function visibleEvents(events) {
  const byId = new Map();
  for (const summary of state.summaries) for (const id of summary.eventIds) byId.set(id, summary);
  const shown = new Set();
  return events.flatMap(event => {
    const summary = byId.get(event.id);
    if (!summary || event.actor === 'Unknown') return [event];
    if (shown.has(summary.id)) return [];
    shown.add(summary.id);
    return [{ ...summary, kind: 'summary' }];
  });
}
function threadCard(thread) {
  const first = thread.messages[0];
  return `<button class="thread-card ${thread.id === state.activeThread ? 'active' : ''}" data-thread="${thread.id}"><span class="thread-card-top"><span class="thread-badge ${thread.anchor?.uncertain ? '' : thread.messages.length > 1 ? 'answered' : ''}">${thread.anchor?.uncertain ? 'Reattach' : thread.messages.length > 1 ? 'Answered' : 'Question'}</span><small>${escapeHtml(thread.path)} · ${thread.anchor?.line || 1}</small></span><strong>${escapeHtml(first?.text || '')}</strong><small>${thread.messages.length} ${thread.messages.length === 1 ? 'message' : 'messages'} · ${stamp(thread.createdAt)}</small></button>`;
}
function currentThreads() { return state.threads.filter(t => t.projectId === state.project && (state.threadsScope === 'all' || t.path === state.file || !state.file)); }
function symbolOptions() {
  const lines = editor.getValue().split('\n');
  const line = state.anchor?.line || 1;
  const found = [];
  for (let i = line - 1; i >= Math.max(0, line - 100); i--) {
    const match = lines[i]?.match(/\b(?:export\s+)?(?:async\s+)?(?:function|class|const|let|interface|type)\s+([A-Za-z_$][\w$]*)/);
    if (match) { found.push(match[1]); if (found.length === 2) break; }
  }
  return found;
}
function renderThreadDetail(thread) {
  if (!thread) return '';
  return `<div class="thread-detail"><button class="back-button" data-back-threads>← All threads</button><div class="thread-location">${escapeHtml(thread.path)} · ${thread.anchor.kind === 'symbol' ? escapeHtml(thread.anchor.symbol) : `line ${thread.anchor.line}`}${thread.anchor.uncertain ? ' · anchor needs reattachment' : ''}</div>${thread.messages.map(message => `<div class="message"><div class="message-meta"><strong>${escapeHtml(message.author)}</strong><small>${stamp(message.createdAt)}</small></div><p>${escapeHtml(message.text)}</p>${message.chatId ? `<small>Linked to Codex chat ${escapeHtml(message.chatId.slice(0, 8))}</small>` : ''}</div>`).join('')}<label class="field-label" for="reply-input">Reply</label><textarea id="reply-input" placeholder="Continue this thread"></textarea><div class="thread-actions"><button class="secondary-button" data-resolve="${thread.id}">Resolve</button><button class="primary-button" data-reply="${thread.id}">Post reply</button></div></div>`;
}
function renderComposer() {
  if (!state.anchor) return '';
  const symbols = symbolOptions();
  return `<div class="composer"><div class="composer-title"><strong>New comment</strong><button class="icon-button" data-close-composer aria-label="Close comment">×</button></div><div class="field-label">Attach to</div><div class="anchor-options"><label><input type="radio" name="anchor" value="line" checked> Line ${state.anchor.line}</label>${state.anchor.endLine > state.anchor.line ? `<label><input type="radio" name="anchor" value="range"> Lines ${state.anchor.line}–${state.anchor.endLine}</label>` : ''}${symbols.map(symbol => `<label><input type="radio" name="anchor" value="symbol:${escapeHtml(symbol)}"> ${escapeHtml(symbol)}</label>`).join('')}</div><textarea id="comment-input" placeholder="Ask a question or leave feedback"></textarea><div class="composer-foot"><span>Starts a thread that Codex can answer</span><button class="primary-button" id="post-comment">Post thread</button></div></div>`;
}
function renderPanel() {
  $('.panel-tabs [data-panel="activity"]').classList.toggle('selected', state.panel === 'activity');
  $('.panel-tabs [data-panel="threads"]').classList.toggle('selected', state.panel === 'threads');
  $('.panel-tabs [data-panel="context"]').classList.toggle('selected', state.panel === 'context');
  const panel = $('#panel-content');
  if (state.panel === 'activity') {
    const recent = pendingEvents();
    const visible = visibleEvents(recent);
    panel.innerHTML = `<div class="panel-section-head"><div><h2>Review changes</h2><p>${visible.length} agent or unattributed activities</p></div>${visible.length ? '<button class="secondary-button" id="mark-reviewed">Mark reviewed</button>' : ''}</div><div class="bridge-help">Agent bridge: <code>npm run bridge</code> <button id="copy-bridge">Copy setup</button></div>${visible.length ? visible.map(eventCard).join('') : '<div class="empty-panel">You are caught up.</div>'}<button class="history-toggle" id="history-toggle">${state.showHistory ? 'Hide history' : 'Show history'}</button>${state.showHistory ? visibleEvents(state.events.filter(e => !recent.includes(e)).slice(0, 30)).map(eventCard).join('') : ''}`;
  } else if (state.panel === 'threads') {
    const selected = state.threads.find(t => t.id === state.activeThread);
    const threads = currentThreads();
    panel.innerHTML = selected ? renderThreadDetail(selected) : `${renderComposer()}<div class="panel-section-head"><div><h2>${state.threadsScope === 'all' ? 'Project questions' : 'File threads'}</h2><p>${threads.filter(t => t.status === 'open' && t.messages.length === 1).length} unanswered</p></div></div>${threads.length ? threads.map(threadCard).join('') : '<div class="empty-panel">No threads here yet. Select code and press ⌘⌥M, or click the gutter.</div>'}`;
  } else {
    panel.innerHTML = `<div class="panel-section-head"><div><h2>Shared context</h2><p>Project notes visible to you and agents</p></div></div>${state.contextNotes.slice().reverse().map(note => `<div class="context-card"><span class="context-label">${escapeHtml(note.author)} · ${stamp(note.createdAt)}</span><strong>${escapeHtml(note.title)}</strong><p>${escapeHtml(note.text)}</p></div>`).join('') || '<div class="empty-panel">No context notes yet. Add a decision, constraint, or project goal.</div>'}<div class="context-composer"><input id="context-title" maxlength="160" placeholder="Title, such as a decision or constraint" aria-label="Context note title"><textarea id="context-text" placeholder="What should you and the agents remember?" aria-label="Context note text"></textarea><button id="add-context" class="primary-button">Add context</button></div>`;
  }
}
function showPanel(panel) { state.panel = panel; state.panelOpen = true; $('#side-panel').classList.remove('collapsed'); $('#panel-open').classList.add('hidden'); renderPanel(); editor.layout(); }
function hidePanel() { state.panelOpen = false; $('#side-panel').classList.add('collapsed'); $('#panel-open').classList.remove('hidden'); editor.layout(); }
async function refreshSide() {
  const [threads, events, review, context] = await Promise.all([api(`/api/threads?${projectQuery()}`), api(`/api/events?${projectQuery()}`), api(`/api/review?${projectQuery()}`), api(`/api/context?${projectQuery()}`)]);
  const draftIds = ['comment-input', 'reply-input', 'context-title', 'context-text'];
  const drafts = Object.fromEntries(draftIds.map(id => [id, document.getElementById(id)?.value]));
  const focusedId = draftIds.includes(document.activeElement?.id) ? document.activeElement.id : null;
  const selection = focusedId ? { start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
  state.threads = threads.threads; state.events = events.events; state.summaries = events.summaries || []; state.contextNotes = context.notes;
  state.reviewedId = review.checkpoint?.id || ''; state.pending = review.pending || [];
  renderQuestionsCount(); renderPanel(); renderTree(); renderDecorations();
  for (const [id, value] of Object.entries(drafts)) if (value !== undefined && document.getElementById(id)) document.getElementById(id).value = value;
  if (focusedId && document.getElementById(focusedId)) { const input = document.getElementById(focusedId); input.focus(); input.setSelectionRange(selection.start, selection.end); }
}
let decorations = [];
let hoverLine = 0;
function renderDecorations() {
  const threadLines = new Set(state.threads.filter(t => t.path === state.file && t.status === 'open').map(t => t.anchor.line));
  const markers = [...threadLines].map(line => ({ range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, glyphMarginClassName: 'comment-glyph', glyphMarginHoverMessage: { value: 'Open comment thread' } } }));
  if (hoverLine && !threadLines.has(hoverLine)) markers.push({ range: new monaco.Range(hoverLine, 1, hoverLine, 1), options: { isWholeLine: true, glyphMarginClassName: 'add-comment-glyph', glyphMarginHoverMessage: { value: 'Add comment to line ' + hoverLine } } });
  decorations = editor.deltaDecorations(decorations, markers);
}
async function openFile(file, line = null) {
  if (!file) return;
  if (editor.getValue() !== state.savedContent && !(await saveFile())) return;
  state.loading = true; clearNotice();
  try {
    const data = await api(`/api/file?${fileQuery(file)}`);
    state.file = file; state.lineTarget = line; state.activeThread = null;
    state.hash = data.hash; state.savedContent = data.content; state.conflict = false; hoverLine = 0;
    const model = monaco.editor.createModel(data.content, fileLanguage(file), monaco.Uri.parse(`commonroom:///${state.project}/${file}`));
    const old = editor.getModel(); editor.setModel(model); old?.dispose();
    $('#file-name').textContent = file.split('/').at(-1); $('#file-path').textContent = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
    $('#language-label').textContent = fileLanguage(file); $('#save-state').textContent = 'Saved';
    $('#empty-editor').classList.add('hidden'); $('#editor').classList.remove('hidden');
    if (line) editor.revealLineInCenter(line), editor.setPosition({ lineNumber: line, column: 1 });
    updateUrl(); renderTree(); renderPanel(); renderDecorations(); editor.focus();
  } catch (error) { notice(error.message, 'error'); }
  finally { state.loading = false; }
}
async function saveFile() {
  if (state.saving) { await new Promise(resolve => setTimeout(resolve, 100)); return saveFile(); }
  if (!state.file || state.loading || state.conflict) return false;
  const content = editor.getValue(); if (content === state.savedContent) return true;
  state.saving = true; $('#save-state').textContent = 'Saving…';
  try {
    const result = await api('/api/file', { method: 'PUT', body: JSON.stringify({ project: state.project, path: state.file, content, baseHash: state.hash }) });
    state.hash = result.hash; state.savedContent = content; $('#save-state').textContent = 'Saved';
    await refreshSide();
    if (editor.getValue() !== content) scheduleSave();
    return true;
  } catch (error) {
    state.conflict = error.status === 409;
    $('#save-state').textContent = 'Unsaved';
    notice(state.conflict ? 'This file changed on disk while you were editing. Your text is still here. Copy it before reloading the file.' : error.message, 'error');
    return false;
  } finally { state.saving = false; }
}
function scheduleSave() { clearTimeout(state.saveTimer); $('#save-state').textContent = 'Editing'; state.saveTimer = setTimeout(saveFile, 650); }
editor.onDidChangeModelContent(() => { if (!state.loading && state.file) scheduleSave(); });
editor.onDidChangeCursorPosition(e => { $('#cursor-position').textContent = `Line ${e.position.lineNumber}, Column ${e.position.column}`; });
function openComposer(line = null) {
  if (!state.file) return;
  const selection = editor.getSelection();
  state.anchor = { line: line || selection.startLineNumber, endLine: line || selection.endLineNumber, snippet: editor.getModel()?.getLineContent(line || selection.startLineNumber) || '', revision: state.hash };
  state.activeThread = null; state.threadsScope = 'file'; showPanel('threads'); $('#comment-input')?.focus();
}
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyM, () => openComposer());
editor.onMouseMove(e => {
  const line = e.target.position?.lineNumber || 0;
  if (line !== hoverLine) { hoverLine = line; renderDecorations(); }
});
editor.onMouseLeave(() => { if (hoverLine) { hoverLine = 0; renderDecorations(); } });
editor.onMouseDown(e => {
  if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
    const thread = state.threads.find(t => t.path === state.file && t.anchor.line === e.target.position?.lineNumber && t.status === 'open');
    if (thread) { state.activeThread = thread.id; showPanel('threads'); updateUrl(); }
    else openComposer(e.target.position?.lineNumber);
  }
});
$('#panel-close').onclick = hidePanel;
$('#panel-open').onclick = () => showPanel(state.panel);
$('#questions-shortcut').onclick = () => { state.activeThread = null; state.anchor = null; state.threadsScope = 'all'; showPanel('threads'); };
$('#project-select').onchange = async e => { if (editor.getValue() !== state.savedContent && !(await saveFile())) { e.target.value = state.project; return; } state.project = e.target.value; state.file = ''; state.lineTarget = null; state.activeThread = null; state.reviewedId = ''; localStorage.setItem('commonroom-project', state.project); await loadProject(); };
$('#file-tree').addEventListener('click', e => { const file = e.target.closest('[data-file]')?.dataset.file; if (file) { $('.explorer').classList.remove('mobile-open'); openFile(file); } });
$('#files-toggle').onclick = () => $('.explorer').classList.toggle('mobile-open');
$('.panel-tabs').addEventListener('click', e => { const panel = e.target.closest('[data-panel]')?.dataset.panel; if (panel) { state.activeThread = null; if (panel === 'threads') state.threadsScope = 'file'; showPanel(panel); updateUrl(); } });
$('#panel-content').addEventListener('click', async e => {
  const target = e.target.closest('button'); if (!target) return;
  if (target.id === 'mark-reviewed') { await api('/api/review', { method: 'POST', body: JSON.stringify({ project: state.project }) }); await refreshSide(); return; }
  if (target.classList.contains('unknown-info')) { notice('Observed on disk without an agent bridge report. Ask the agent to use the bridge and report this path.'); return; }
  if (target.id === 'copy-bridge' || target.dataset.copyPath) {
    const directory = state.projects.find(p => p.id === state.project)?.directory || state.project;
    const instructions = target.dataset.copyPath
      ? `Commonroom observed an unattributed change in ${directory}/${target.dataset.copyPath}. Connect/register the Commonroom MCP bridge (run npm run bridge in the Commonroom project), read this file through Commonroom before editing, start an attributable agent session, report every changed file through report_change, and submit a concise activity summary. Do not claim edits you did not make.`
      : `Connect the Commonroom MCP bridge by running npm run bridge from the Commonroom project. Open project ${directory}, read files through Commonroom, start an agent session, report every changed file, and submit a concise activity summary.`;
    try { await navigator.clipboard.writeText(instructions); notice('Agent instructions copied.'); } catch { notice('Could not copy instructions.', 'error'); }
    return;
  }
  if (target.id === 'history-toggle') { state.showHistory = !state.showHistory; renderPanel(); return; }
  if (target.id === 'add-context') { const title = $('#context-title')?.value.trim(), text = $('#context-text')?.value.trim(); if (!title || !text) return; try { await api('/api/context', { method: 'POST', body: JSON.stringify({ project: state.project, title, text }) }); await refreshSide(); } catch (error) { notice(error.message, 'error'); } return; }
  if (target.dataset.eventDirectory) { const folder = [...document.querySelectorAll('#file-tree details.folder')].find(el => el.dataset.folder === target.dataset.eventDirectory); if (folder) { folder.open = true; folder.scrollIntoView({ block: 'nearest' }); } return; }
  if (target.dataset.eventFile) { await openFile(target.dataset.eventFile, Number(target.dataset.eventLine) || 1); if (target.dataset.eventThread) { state.activeThread = target.dataset.eventThread; showPanel('threads'); updateUrl(); } return; }
  if (target.dataset.thread) { const thread = state.threads.find(t => t.id === target.dataset.thread); if (thread) await openFile(thread.path, thread.anchor.line); state.activeThread = target.dataset.thread; showPanel('threads'); updateUrl(); return; }
  if (target.hasAttribute('data-back-threads')) { state.activeThread = null; showPanel('threads'); updateUrl(); return; }
  if (target.hasAttribute('data-close-composer')) { state.anchor = null; renderPanel(); return; }
  if (target.id === 'post-comment') {
    const text = $('#comment-input')?.value.trim(); if (!text) return;
    const choice = document.querySelector('input[name="anchor"]:checked')?.value || 'line';
    const anchor = { ...state.anchor, kind: choice.startsWith('symbol:') ? 'symbol' : choice, symbol: choice.startsWith('symbol:') ? choice.slice(7) : null };
    try { const result = await api('/api/threads', { method: 'POST', body: JSON.stringify({ project: state.project, path: state.file, text, anchor }) }); state.anchor = null; state.activeThread = result.thread.id; await refreshSide(); updateUrl(); } catch (error) { notice(error.message, 'error'); }
    return;
  }
  if (target.dataset.reply) {
    const text = $('#reply-input')?.value.trim(); if (!text) return;
    try { await api(`/api/threads/${target.dataset.reply}/reply`, { method: 'POST', body: JSON.stringify({ text }) }); await refreshSide(); } catch (error) { notice(error.message, 'error'); }
    return;
  }
  if (target.dataset.resolve) { await api(`/api/threads/${target.dataset.resolve}/resolve`, { method: 'POST', body: '{}' }); state.activeThread = null; await refreshSide(); }
});

async function loadProject() {
  try {
    const data = await api(`/api/tree?${projectQuery()}`); state.tree = data.tree; state.branch = data.branch; renderTree();
    await refreshSide(); updateUrl();
    if (state.file) await openFile(state.file, state.lineTarget);
    else {
      const allFiles = (items) => items.flatMap(item => item.type === 'file' ? [item.path] : allFiles(item.children || []));
      const files = allFiles(state.tree).filter(file => !file.split('/').some(part => part.startsWith('.')));
      const first = ['README.md', 'src/App.tsx', 'src/App.jsx', 'src/main.tsx', 'src/main.jsx'].find(file => files.includes(file))
        || files.find(file => /\.(tsx?|jsx?|mjs|py|md|css|html|json)$/.test(file));
      if (first) await openFile(first);
    }
  } catch (error) { notice(error.message, 'error'); }
}
async function init() {
  try {
    if (window.innerWidth < 900) hidePanel();
    state.projects = (await api('/api/projects')).projects;
    if (!state.projects.some(p => p.id === state.project)) state.project = state.projects[0]?.id;
    state.reviewedId = '';
    renderProjects(); await loadProject();
    if (qs.get('thread')) { state.activeThread = qs.get('thread'); showPanel('threads'); }
    setInterval(async () => { try { const data = await api(`/api/tree?${projectQuery()}`); state.tree = data.tree; state.branch = data.branch; await refreshSide(); if (!state.file || editor.getValue() !== state.savedContent) return; const file = await api(`/api/file?${fileQuery(state.file)}`); if (file.hash !== state.hash) { state.hash = file.hash; state.savedContent = file.content; state.loading = true; editor.setValue(file.content); state.loading = false; $('#save-state').textContent = 'Updated on disk'; await refreshSide(); } } catch {} }, 3000);
  } catch (error) { notice(error.message, 'error'); }
}
init();
