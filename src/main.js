import { folderChain, installBreadcrumbs } from './explorer.js';
import { installTabMenu, revealActiveTab, tabParents } from './tabs.js';
import { draftStore } from './drafts.js';
import { recoveryDialog } from './recovery.js';
import { isAgentReply, threadStatus, pendingRequest, threadViews, panelDrafts } from './threads.js';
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
const storageGet = key => { try { return localStorage.getItem(key); } catch (error) { console.warn('Commonroom storage read failed', error); return null; } };
const storageSet = (key, value) => { try { localStorage.setItem(key, value); } catch (error) { console.warn('Commonroom storage write failed', error); } };
const state = {
  project: qs.get('project') || storageGet('commonroom-project') || 'career-hub',
  file: qs.get('file') || '', lineTarget: qs.get('thread') ? null : Number(qs.get('line')) || null, branch: '', projects: [], tree: [], threads: [], events: [], summaries: [], contextNotes: [],
  panel: 'activity', panelOpen: true, threadFilter: 'open', threadsScope: 'all', activeThread: qs.get('thread') || null,
  anchor: null, hash: '', savedContent: '', loading: false, saveTimer: null, saving: false,
  reviewedId: '', pending: [], reviewDiff: null, reviewDiffKey: '', reviewRequestId: 0, showHistory: false, conflict: false, tabs: [], openRequestId: 0,
};
const expandedActivity = new Set();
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
const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif']);
const unsupportedMediaExtensions = new Set(['bmp', 'tif', 'tiff', 'ico', 'heic', 'pdf', 'mp3', 'wav', 'ogg', 'mp4', 'mov', 'webm']);
const fileExtension = file => { const name = file.split('/').at(-1), dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''; };
const isImageFile = file => imageExtensions.has(fileExtension(file));
const isUnsupportedMedia = file => unsupportedMediaExtensions.has(fileExtension(file));
const mediaUrl = file => `/api/media?project=${encodeURIComponent(state.project)}&path=${encodeURIComponent(file)}`;

$('#app').innerHTML = `
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">commonroom<span class="brand-dot">.</span></div>
      <div class="project-picker"><label for="project-select">Project</label><select id="project-select" aria-label="Project"></select></div>
      <span id="branch" class="branch"></span><span class="top-spacer"></span>
      <button id="files-toggle" class="top-action mobile-files" type="button">Files</button>
      <span class="local-status"><span class="live-dot"></span> Local workspace</span>
      <button id="recover" class="top-action" hidden>Recover drafts</button>
      <button id="questions-shortcut" class="top-action" type="button"><span id="question-count" title="Project questions">Questions</span></button>
    </header>
    <div class="work-area">
      <aside class="explorer"><div class="explorer-head"><span>EXPLORER</span><span class="explorer-head-actions"><span id="file-count"></span><button id="collapse-folders" disabled type="button" aria-label="Collapse All" title="Collapse All"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><path d="M2 11V2h9"/><rect x="5" y="5" width="9" height="9" rx="1"/><path d="M7 9.5h5"/></svg></button><button id="explorer-add" type="button" aria-label="Add file or folder" title="Add file or folder">+</button></span></div><form id="explorer-form" class="explorer-form hidden"><label id="explorer-form-label" for="explorer-name"></label><input id="explorer-name" autocomplete="off" spellcheck="false" aria-label="File or folder name"><div><button type="submit">Create</button><button type="button" id="explorer-cancel">Cancel</button></div></form><div id="file-tree" class="file-tree" tabindex="0" role="region" aria-label="Explorer files"></div><div id="explorer-menu" class="explorer-menu hidden" role="menu"></div></aside>
      <div id="explorer-resizer" class="pane-resizer" role="separator" aria-label="Resize Explorer" aria-orientation="vertical" tabindex="0"></div>
      <main class="main-area">
        <div class="filebar"><div id="file-tabs" class="file-tabs" role="tablist" aria-label="Open files"><div class="tab-region pinned-tabs" role="presentation"></div><div class="tab-region regular-tabs" role="presentation"></div></div><span id="review-status" class="review-status"></span><button class="secondary-button" id="compare" hidden>Compare and resolve</button><span id="save-state" class="save-state"></span><button id="panel-open" class="icon-button hidden" type="button" aria-label="Show side panel" title="Show side panel">▤</button></div>
        <nav id="breadcrumbs" aria-label="Active file path" hidden></nav>
        <div id="notice" class="notice hidden" role="status"></div>
        <div id="editor" class="editor" aria-label="Code editor"></div>
        <div id="media-preview" class="media-preview hidden" aria-label="Media preview"><div class="media-toolbar"><span id="media-details"></span><span class="media-toolbar-spacer"></span><button id="media-fit" type="button">Fit</button><button id="media-actual" type="button">100%</button><button id="media-zoom-out" type="button" aria-label="Zoom out">−</button><span id="media-zoom-label"></span><button id="media-zoom-in" type="button" aria-label="Zoom in">+</button></div><div id="media-viewport" class="media-viewport" tabindex="0"><div class="media-canvas"><img id="media-image" class="hidden" alt=""><div id="media-message" class="media-message" role="status"></div></div></div></div>
        <div id="empty-editor" class="empty-editor">Select a file to read and edit local code.<br><span>Comments, questions, and changes stay connected to this project.</span></div>
        <div class="statusbar"><span id="cursor-position">Line 1, Column 1</span><span class="status-spacer"></span><span id="language-label">Text</span><span id="status-help">⌘⌥M to comment</span></div>
      </main>
      <div id="panel-resizer" class="pane-resizer" role="separator" aria-label="Resize side panel" aria-orientation="vertical" tabindex="0"></div>
      <aside id="side-panel" class="side-panel"><div class="panel-head"><div class="panel-tabs"><button data-panel="activity" class="selected">Activity</button><button data-panel="threads">Threads</button><button data-panel="context">Context</button></div><button id="panel-close" class="icon-button" type="button" aria-label="Hide side panel" title="Hide side panel">⟩</button></div><div id="panel-content" class="panel-content" tabindex="0" role="region" aria-label="Side panel content"></div></aside>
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

const workArea = $('.work-area');
const paneWidths = {
  explorer: Number(storageGet('commonroom-explorer-width')) || 234,
  panel: Number(storageGet('commonroom-panel-width')) || 326,
};
const preferredWidths = { ...paneWidths };
const paneLimits = { explorer: [170, 500], panel: [240, 600] };
function updatePaneBounds() {
  for (const pane of ['explorer', 'panel']) {
    const [minimum, maximum] = paneLimits[pane];
    const other = pane === 'explorer' ? ($('#side-panel').classList.contains('collapsed') ? 0 : paneWidths.panel) : paneWidths.explorer;
    const available = workArea.clientWidth - other - 320 - 10;
    const handle = $(`#${pane}-resizer`);
    handle.setAttribute('aria-valuemin', String(minimum));
    handle.setAttribute('aria-valuemax', String(Math.max(minimum, Math.min(maximum, available))));
    handle.setAttribute('aria-valuenow', String(paneWidths[pane]));
  }
}
function setPaneWidth(pane, width, persist = false) {
  const [minimum, maximum] = paneLimits[pane];
  const other = pane === 'explorer' ? ($('#side-panel').classList.contains('collapsed') ? 0 : paneWidths.panel) : paneWidths.explorer;
  const available = workArea.clientWidth - other - 320 - 10;
  paneWidths[pane] = Math.max(minimum, Math.min(maximum, available, Math.round(width)));
  workArea.style.setProperty(`--${pane === 'explorer' ? 'explorer' : 'panel'}-width`, `${paneWidths[pane]}px`);
  updatePaneBounds();
  if (persist) { preferredWidths[pane] = paneWidths[pane]; storageSet(`commonroom-${pane}-width`, String(paneWidths[pane])); }
  editor.layout();
}
for (const pane of ['explorer', 'panel']) {
  const handle = $(`#${pane}-resizer`);
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || matchMedia('(max-width: 900px)').matches) return;
    event.preventDefault(); handle.setPointerCapture(event.pointerId);
    workArea.classList.add('resizing');
  });
  handle.addEventListener('pointermove', event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    const rect = workArea.getBoundingClientRect();
    setPaneWidth(pane, pane === 'explorer' ? event.clientX - rect.left : rect.right - event.clientX);
  });
  handle.addEventListener('pointerup', event => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    handle.releasePointerCapture(event.pointerId);
    workArea.classList.remove('resizing');
    setPaneWidth(pane, paneWidths[pane], true);
  });
  handle.addEventListener('lostpointercapture', () => workArea.classList.remove('resizing'));
  handle.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    setPaneWidth(pane, paneWidths[pane] + direction * (pane === 'panel' ? -10 : 10), true);
  });
}
setPaneWidth('explorer', paneWidths.explorer);
setPaneWidth('panel', paneWidths.panel);
window.addEventListener('resize', () => {
  if (matchMedia('(max-width: 900px)').matches) return;
  setPaneWidth('explorer', preferredWidths.explorer);
  setPaneWidth('panel', preferredWidths.panel);
});

function notice(message, type = 'info', action = null) {
  const el = $('#notice'); el.textContent = message; el.className = `notice ${type}`;
  if (action) { const button = document.createElement('button'); button.textContent = action.label; button.onclick = action.run; el.append(button); }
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
const tabStorageKey = () => `commonroom-tabs:${state.project}`;
function activeTab() { return state.tabs.find(tab => tab.path === state.file); }
function persistTabs() {
  storageSet(tabStorageKey(), JSON.stringify({ paths: state.tabs.map(tab => tab.path), pinned: state.tabs.filter(tab => tab.pinned).map(tab => tab.path), active: state.file, positions: Object.fromEntries(state.tabs.filter(tab => tab.position).map(tab => [tab.path, tab.position])) }));
}
const owner = crypto.randomUUID();
const lockName = 'commonroom-draft:' + owner + ':';
if (navigator.locks) {
  navigator.locks.request(lockName, () => new Promise(resolve => window.addEventListener('pagehide', resolve, { once: true }))).catch(() => {});
}
function storageWarning() {
  notice('Draft storage unavailable. Keep this window open until changes are saved.', 'error');
}
const drafts = draftStore(() => localStorage, owner, storageWarning);
const results = draftStore(() => localStorage, owner + ':merge', storageWarning);
let resultFailed = false;
let recoverable = [], draftScan = 0;
function captureDraft(tab) {
  if (!tab?.model) return;
  tab.draftFailed = !drafts.capture(state.project, tab);
}
function draftCount() {
  $('#recover').hidden = !recoverable.length;
  $('#recover').textContent = 'Recover drafts (' + recoverable.length + ')';
}
window.addEventListener('storage', event => {
  if (event.key && !recoverable.some(item => item.id === event.key)) return;
  recoverable = recoverable.filter(item => item.id !== event.key && event.key);
  draftCount();
});
async function findDrafts() {
  const scan = ++draftScan;
  const project = state.project;
  recoverable = [];
  draftCount();
  const locks = await navigator.locks?.query().catch(() => null);
  const items = drafts.list(project).filter(item => !locks?.held.some(lock => lock.name.startsWith('commonroom-draft:') && item.id.startsWith(lock.name)));
  for (const item of items) {
    if (project !== state.project || scan !== draftScan) return;
    try {
      const file = await api('/api/file?' + new URLSearchParams({ project, path: item.path }));
      if (file.content === item.content && drafts.discard(item)) continue;
    } catch { /* Missing or unavailable files still need recovery. */ }
    if (project === state.project && scan === draftScan && storageGet(item.id) === item.raw) recoverable.push(item);
  }
  if (project === state.project) draftCount();
}
function discardRecovery(item) {
  if (!drafts.discard(item)) throw new Error('This draft changed in another window. Refresh before continuing.');
  recoverable = recoverable.filter(other => other.id !== item.id);
  draftCount();
}
function checkTarget(item) {
  const tab = state.tabs.find(t => t.path === item.path);
  if (state.project !== item.project || (item.tab && (tab !== item.tab || tab !== activeTab() || tab.model?.getValue() !== item.content))) {
    throw new Error('The editor changed. Open the comparison again.');
  }
  if (!item.tab && tab?.model && (tab.writing || tab.model.getValue() !== tab.savedContent)) {
    throw new Error('Save or resolve the open editor buffer before restoring a different draft.');
  }
  return tab;
}
const recovery = recoveryDialog({
  monaco, language: fileLanguage, discard: discardRecovery,
  remember(item, disk, content) {
    resultFailed = !results.save({ project: item.project, path: item.path, base: disk.content, hash: disk.hash, content, merge: true });
    return !resultFailed;
  },
  forget(item) {
    results.clear(item.project, item.path);
    resultFailed = false;
  },
  async read(item) {
    let response;
    try { response = await api('/api/file?' + new URLSearchParams({ project: item.project, path: item.path })); }
    finally { checkTarget(item); }
    return response;
  },
  write(item, content, baseHash) {
    checkTarget(item);
    if (item.id && storageGet(item.id) !== item.raw) throw new Error('Draft changed in another window. Refresh before saving.');
    return api('/api/file', { method: 'PUT', body: JSON.stringify({ project: item.project, path: item.path, content, baseHash }) });
  },
  async applied(item, content, hash) {
    if (state.project !== item.project) return;
    const tab = checkTarget(item);
    clearNotice();
    if (tab?.model) {
      const active = tab === activeTab();
      if (active) state.loading = true;
      try { tab.model.setValue(content); } finally { if (active) state.loading = false; }
      Object.assign(tab, { hash, savedContent: content, conflict: false });
      if (active) Object.assign(state, { hash, savedContent: content, conflict: false });
      captureDraft(tab);
    }
    if (item.id) {
      try { discardRecovery(item); } catch (error) { notice(error.message, 'error'); }
    }
    renderTabs();
    if (state.file !== item.path) await openFile(item.path);
    if (activeTab()?.path === item.path) $('#save-state').textContent = 'Saved';
    await refreshSide().catch(() => notice('Saved. Activity refresh failed.', 'error'));
  },
});
$('#recover').onclick = () => recovery.list(recoverable);
$('#compare').onclick = async () => {
  const tab = activeTab();
  if (!tab?.model || !tab.conflict) return;
  const item = { project: state.project, path: tab.path, tab, base: tab.savedContent, content: tab.model.getValue() };
  $('#compare').disabled = true;
  try { await recovery.compare(item); }
  catch (error) { if (activeTab() === tab) notice(error.message, 'error'); }
  finally { $('#compare').disabled = false; }
};

const renderBreadcrumbs = installBreadcrumbs($('#breadcrumbs'), revealFolder);
function renderTabs() {
  renderBreadcrumbs(state.file);
  $('#compare').hidden = !activeTab()?.conflict;
  const strip = $('#file-tabs');
  const parents = tabParents(state.tabs);
  const pinned = [], regular = [];
  state.tabs.forEach((tab, index) => {
    const suffix = parents[index] ? `<span class="tab-parent">· ${escapeHtml(parents[index])}</span>` : '';
    const dirty = tab.model && tab.model.getValue() !== tab.savedContent;
    const status = tab.conflict ? 'Conflict' : dirty ? 'Unsaved' : '';
    const html = `<div class="file-tab ${tab.path === state.file ? 'active' : ''} ${tab.conflict ? 'conflict' : ''}" role="presentation"><button type="button" role="tab" aria-haspopup="menu" aria-selected="${tab.path === state.file}" data-tab="${escapeHtml(tab.path)}" aria-label="${escapeHtml(tab.path)}${tab.pinned ? ', pinned' : ''}${status ? ', ' + status : ''}" title="${escapeHtml(tab.path)}">${tab.pinned ? '<svg class="pin" viewBox="0 0 16 16" role="img" aria-label="Pinned"><path d="M5 1h6v2l-1 1v4l3 2v1H8.6L8 16l-.6-5H3v-1l3-2V4L5 3z"/></svg>' : ''}${isImageFile(tab.path) ? '<span class="media-tab-icon" aria-hidden="true">▧</span>' : ''}<span class="file-tab-name">${escapeHtml(tab.path.split('/').at(-1))}</span>${suffix}${status ? `<span class="tab-indicator" title="${status}" aria-label="${status}"></span>` : ''}</button><button type="button" class="tab-close" data-close-tab="${escapeHtml(tab.path)}" aria-label="Close ${escapeHtml(tab.path)}" title="Close ${escapeHtml(tab.path)}">×</button></div>`;
    (tab.pinned ? pinned : regular).push(html);
  });
  strip.querySelector('.pinned-tabs').innerHTML = pinned.join('');
  strip.querySelector('.regular-tabs').innerHTML = regular.join('');
  revealActiveTab(strip);
}
function countFiles(nodes) { return nodes.reduce((n, item) => n + (item.type === 'file' ? 1 : countFiles(item.children || [])), 0); }
const folderStorageKey = () => `commonroom-folders:${state.project}`;
function readFolderStates() {
  try { return new Map(Object.entries(JSON.parse(storageGet(folderStorageKey()) || '{}')).filter(([, open]) => typeof open === 'boolean')); }
  catch { return new Map(); }
}
let folderStates = readFolderStates();
function setFolders(paths, open) {
  const next = readFolderStates();
  for (const path of paths) next.set(path, open);
  folderStates = next;
  storageSet(folderStorageKey(), JSON.stringify(Object.fromEntries(next)));
}
function missingLocation(message) {
  if (window.matchMedia('(max-width: 900px)').matches) {
    $('.explorer').classList.remove('mobile-open');
    if (state.panelOpen) hidePanel();
  }
  notice(message);
}
function revealFolder(path) {
  const tree = $('#file-tree');
  const folders = new Map([...tree.querySelectorAll('[data-folder]')].map(el => [el.dataset.folder, el]));
  const chain = folderChain(path);
  if (!chain.every(parent => folders.has(parent))) {
    missingLocation(path + ' is no longer in Explorer.');
    return;
  }
  if (window.matchMedia('(max-width: 900px)').matches) $('.explorer').classList.add('mobile-open');
  setFolders(chain, true);
  for (const parent of chain) folders.get(parent).open = true;
  const row = folders.get(path).querySelector('summary');
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
$('#collapse-folders').onclick = () => {
  const folders = [...document.querySelectorAll('#file-tree [data-folder]')];
  setFolders(folders.map(folder => folder.dataset.folder), false);
  for (const folder of folders) folder.open = false;
  $('#file-tree').scrollTop = 0;
};
window.addEventListener('storage', event => {
  if (event.key !== folderStorageKey()) return;
  folderStates = readFolderStates();
  renderTree();
});
function pendingEvents() {
  return state.pending;
}
function renderTree() {
  const tree = $('#file-tree');
  const scrollTop = tree.scrollTop;
  const focusedFile = tree.contains(document.activeElement) ? document.activeElement.closest('[data-file]')?.dataset.file : null;
  const focusedFolder = tree.contains(document.activeElement) ? document.activeElement.closest('[data-folder]')?.dataset.folder : null;
  const changed = new Set(pendingEvents().map(e => e.path));
  function node(item, depth) {
    if (item.type === 'directory') return `<details class="folder" data-folder="${escapeHtml(item.path)}" ${folderStates.has(item.path) ? folderStates.get(item.path) ? 'open' : '' : depth < 2 ? 'open' : ''}><summary style="--depth:${depth}"><span class="folder-icon">▾</span>${escapeHtml(item.name)}</summary>${(item.children || []).map(child => node(child, depth + 1)).join('')}</details>`;
    return `<button class="tree-file ${item.path === state.file ? 'active' : ''}" data-file="${escapeHtml(item.path)}" style="--depth:${depth}" title="${escapeHtml(item.path)}"><span class="tree-file-name">${escapeHtml(item.name)}</span>${changed.has(item.path) ? '<span class="change-dot" aria-label="Changed since review"></span>' : ''}</button>`;
  }
  tree.innerHTML = state.tree.map(item => node(item, 0)).join('');
  const projectId = state.project;
  for (const folder of tree.querySelectorAll('details.folder')) {
    const initiallyOpen = folder.open;
    let firstToggle = true;
    folder.addEventListener('toggle', () => {
      if (!folder.isConnected || projectId !== state.project) return;
      if (firstToggle && folder.open === initiallyOpen) { firstToggle = false; return; }
      firstToggle = false;
      if (folderStates.get(folder.dataset.folder) !== folder.open) setFolders([folder.dataset.folder], folder.open);
    });
  }
  tree.scrollTop = scrollTop;
  if (focusedFile) [...tree.querySelectorAll('[data-file]')].find(el => el.dataset.file === focusedFile)?.focus({ preventScroll: true });
  else if (focusedFolder) [...tree.querySelectorAll('[data-folder]')].find(el => el.dataset.folder === focusedFolder)?.querySelector('summary')?.focus({ preventScroll: true });
  $('#collapse-folders').disabled = !tree.querySelector('[data-folder]');
  $('#file-count').textContent = countFiles(state.tree);
  $('#branch').textContent = state.branch ? `⎇ ${state.branch}` : '';
}
function eventSummary(event) {
  if (event.kind === 'context') return `${event.actor} added project context`;
  if (event.kind === 'summary') return event.title;
  if (event.kind === 'review') return event.eventIds?.length ? `Cedrick reviewed ${event.eventIds.length} ${event.eventIds.length === 1 ? 'change' : 'changes'}` : 'Cedrick marked the project reviewed';
  if (event.kind === 'edit') return event.actor === 'Unknown' ? `Unattributed ${event.changeType === 'directory' ? 'directory' : 'change'}: ${event.path}` : event.actor === 'Cedrick' ? `${({ create: 'Created', directory: 'Created', rename: 'Renamed', delete: 'Deleted' })[event.changeType] || 'Edited'} ${event.path}` : `${event.actor} ${event.changeType === 'directory' || event.changeType === 'create' ? 'created' : 'edited'} ${event.path}`;
  if (event.kind === 'thread') return `${event.actor} started a thread`;
  if (event.kind === 'reply') return `${event.actor} replied to a thread`;
  return event.kind;
}
function eventCard(event, section) {
  const pending = section === 'review';
  const reviewButton = path => {
    const items = state.pending.filter(item => item.path === path);
    const versions = Object.fromEntries(items.map(item => [item.id, item.afterHash]));
    return pending && items.length ? `<button class="activity-review-item" data-action="review-file" data-review-ids="${escapeHtml(items.map(item => item.id).join(','))}" data-review-versions="${escapeHtml(JSON.stringify(versions))}" title="Mark all current changes in ${escapeHtml(path)} reviewed" aria-label="Mark all current changes in ${escapeHtml(path)} reviewed">✓</button>` : '';
  };
  if (event.kind === 'summary') {
    const source = pending ? state.pending : event.events || state.events;
    const included = source.filter(item => event.eventIds.includes(item.id));
    const files = new Map();
    for (const item of included) {
      if (!item.path) continue;
      if (!files.has(item.path)) files.set(item.path, []);
      files.get(item.path).push(item);
    }
    const expansionKey = `${section}:${event.id}`;
    const expanded = expandedActivity.has(expansionKey);
    const rows = [...files].map(([file, changes]) => {
      const first = changes.find(item => item.changeType !== 'delete') || changes[0];
      const directory = first.entryType === 'directory' || first.changeType === 'directory';
      const missing = first.changeType === 'delete';
      const location = first.startLine ? ` · line ${first.startLine}` : '';
      return `<div class="activity-file-row"><button class="activity-file-link" data-activity-path="${escapeHtml(file)}" data-activity-line="${first.startLine || 1}" data-activity-end="${first.endLine || first.startLine || 1}" data-activity-directory="${directory ? 'true' : ''}" data-activity-missing="${missing ? 'true' : ''}"><span>${escapeHtml(file)}</span><small>${changes.length} ${changes.length === 1 ? 'change' : 'changes'}${location}</small></button>${reviewButton(file)}</div>`;
    }).join('');
    return `<div class="event-row activity-summary" data-event-id="${escapeHtml(event.id)}" data-section="${section}"><button id="activity-summary-${section}-${escapeHtml(event.id)}" class="event-card" data-summary-toggle="${escapeHtml(expansionKey)}" aria-expanded="${expanded}"><span class="event-glyph agent"></span><span class="event-copy"><strong>${escapeHtml(event.title)}</strong><span class="event-description">${escapeHtml(event.description)} · ${files.size} ${files.size === 1 ? 'file' : 'files'}</span><small>Agent summary · ${escapeHtml(event.actor)} · ${stamp(event.createdAt)}</small></span><span class="activity-chevron" aria-hidden="true">${expanded ? '▾' : '▸'}</span></button>${expanded ? `<div class="activity-summary-files">${rows || '<span class="activity-missing">No file details available</span>'}</div>` : ''}</div>`;
  }
  const directory = event.entryType === 'directory' || event.changeType === 'directory';
  const available = event.changeType !== 'delete';
  return `<div class="event-row ${event.actor === 'Unknown' ? 'unattributed' : ''}" data-event-id="${escapeHtml(event.id)}" data-section="${section}"><button class="event-card" data-action="event" data-event-file="${available && !directory ? escapeHtml(event.path || '') : ''}" data-event-directory="${available && directory ? escapeHtml(event.path) : ''}" data-event-missing="${!available ? 'true' : ''}" data-event-line="${event.startLine || 1}" data-event-end="${event.endLine || event.startLine || 1}" data-event-thread="${escapeHtml(event.threadId || '')}"><span class="event-glyph ${event.actor === 'Cedrick' ? 'human' : event.actor === 'Unknown' ? 'unknown' : 'agent'}"></span><span class="event-copy"><strong>${escapeHtml(eventSummary(event))}</strong><small>${escapeHtml(event.actor)} · ${stamp(event.updatedAt || event.createdAt)}${event.count > 1 ? ` · ${event.count} saves` : ''}${event.observedAs ? ' · first observed as Unknown' : ''}</small></span></button>${event.actor === 'Unknown' ? `<button class="unknown-info" data-action="info" title="This change was observed on disk but was not reported through the Commonroom agent bridge. If an agent made it, ask that agent to use the bridge." aria-label="Why is this change Unknown?">ⓘ</button><button class="copy-agent" data-action="copy" data-copy-path="${escapeHtml(event.path)}">Copy instructions for agent</button>` : ''}${event.path ? reviewButton(event.path) : ''}</div>`;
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
function unreadReplies(thread) {
  return thread.messages.filter(m => isAgentReply(m) && !storageGet(readKey(thread, m)));
}
function readKey(thread, message) {
  return `commonroom-read:${thread.projectId}:${thread.id}:${message.id}`;
}
function renderQuestionsCount() {
  const requests = state.threads.filter(pendingRequest).length;
  const unread = state.threads.filter(t => unreadReplies(t).length).length;
  $('#question-count').textContent = requests ? 'Needs you ' + requests : unread ? 'Unread ' + unread : 'Threads';
}
const replyObserver = new IntersectionObserver(entries => {
  if (!state.panelOpen || state.panel !== 'threads' || document.hidden) return;
  const thread = state.threads.find(t => t.id === state.activeThread);
  if (!thread) return;
  for (const { target, isIntersecting, intersectionRect } of entries) {
    if (!isIntersecting || !intersectionRect.height || !target.isConnected) continue;
    const message = thread.messages.find(m => m.id === target.dataset.unread);
    if (!message) continue;
    storageSet(readKey(thread, message), '1');
    replyObserver.unobserve(target);
    target.querySelector('.new-reply')?.remove();
  }
  renderQuestionsCount();
}, { root: $('#panel-content') });
function observeReplies() {
  replyObserver.disconnect();
  if (state.panelOpen && !document.hidden) {
    for (const node of document.querySelectorAll('#panel-content [data-unread]')) replyObserver.observe(node);
  }
}
document.addEventListener('visibilitychange', observeReplies);

const draftsByTarget = panelDrafts();
const submitting = new Set();
const draftKey = (kind, ...target) => JSON.stringify([state.project, kind, ...target]);
const threadScroll = new Map();
const listKey = () => draftKey('list', state.threadFilter, state.threadsScope, state.threadsScope === 'file' ? state.file : '');
function badge(thread) {
  const status = threadStatus(thread);
  return `<span class="thread-badge ${status === 'Answered' ? 'answered' : status === 'Resolved' ? 'resolved' : ''}">${status}</span>`;
}
function locationLabel({ path, anchor }) {
  if (anchor.uncertain) return escapeHtml(path) + ' · Needs reattachment';
  const label = anchor.kind === 'symbol' ? anchor.symbol : anchor.kind === 'range' ? `L${anchor.line}–${anchor.endLine}` : `L${anchor.line}`;
  return escapeHtml(path + ' · ' + label);
}
function threadCard(thread) {
  const first = pendingRequest(thread) || thread.messages[0];
  const last = thread.messages.at(-1);
  const draft = draftsByTarget.get(draftKey('reply', thread.id))?.['reply-input'];
  const preview = draft ? 'Draft · ' + draft : first === last ? 'Asked by ' + first.author : last.author + ' · ' + last.text;
  return `<button class="thread-card" data-thread="${thread.id}">
    <span class="thread-card-top">${unreadReplies(thread).length ? '<span class="unread-dot" aria-label="Unread" title="Unread"></span>' : ''}
      <small title="${locationLabel(thread)}">${locationLabel(thread)}</small>
      <time title="${stamp(last.createdAt)}">${new Date(last.createdAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}</time></span>
    <strong>${escapeHtml(first.text)}</strong>
    <span class="thread-card-top">${badge(thread)}<small class="${draft ? 'draft-text' : ''}">${escapeHtml(preview)}</small>
      ${thread.messages.length > 1 ? '<span>' + thread.messages.length + ' msgs</span>' : ''}</span></button>`;
}
function renderThreadList() {
  const project = state.threadsScope === 'all' || !state.file;
  const views = threadViews(state.threads, project ? null : state.file, t => unreadReplies(t).length);
  const labels = { open: 'Open', needs: 'Needs you', unread: 'Unread', resolved: 'Resolved' };
  const filters = Object.entries(views).map(([key, rows]) =>
    `<button id="filter-${key}" data-filter="${key}" aria-pressed="${state.threadFilter === key}">${labels[key]}${rows.length ? ' ' + rows.length : ''}</button>`).join('');
  const rows = views[state.threadFilter];
  const groups = [['Needs your reply', rows.filter(pendingRequest)], ['Other conversations', rows.filter(t => !pendingRequest(t))]];
  const content = groups.map(([label, threads]) => threads.length ?
    (groups[0][1].length && state.threadFilter !== 'needs' ? `<div class="thread-group">${label} · ${threads.length}</div>` : '') + threads.map(threadCard).join('') : '').join('');
  return `${renderComposer()}<div class="inbox-head"><div class="inbox-scope"><strong>Threads</strong><div>
    <button id="scope-all" data-scope="all" aria-pressed="${project}">Project</button>
    <button id="scope-file" data-scope="file" aria-pressed="${!project}" ${state.file ? '' : 'disabled'}>Current file</button></div></div>
    <div class="thread-filters">${filters}</div></div>
    <div class="inbox-list" data-scroll-key="${escapeHtml(listKey())}">${content || '<div class="empty-panel">No matching threads.</div>'}</div>`;
}
function renderThreadDetail(thread) {
  const resolved = thread.status === 'resolved';
  const unread = new Set(unreadReplies(thread));
  return `<div class="thread-detail">
    <div class="detail-head"><div class="thread-actions"><button class="back-button" data-back-threads>‹ Threads</button>
      ${badge(thread)}<button class="secondary-button" data-status="${resolved ? 'reopen' : 'resolve'}">${resolved ? 'Reopen' : 'Resolve'}</button></div>
    ${thread.anchor.uncertain ? `<div class="thread-location">${locationLabel(thread)}</div>` :
      `<button class="back-button" data-thread="${thread.id}">${locationLabel(thread)} ↗</button>`}
    <details class="anchor-menu" ${thread.anchor.uncertain ? 'open' : ''}><summary>Anchor</summary>
    ${thread.anchor.uncertain ? `<pre class="anchor-preview">${escapeHtml(thread.anchor.snippet)}</pre>` : ''}
    <button class="back-button" data-reattach="${thread.id}">Reattach to editor selection</button></details></div>
    <div class="messages" data-scroll-key="${escapeHtml(draftKey('detail', thread.id))}">
    ${thread.messages.map(m => `<div class="message" ${unread.has(m) ? `data-unread="${m.id}"` : ''}>
      <div class="message-meta"><strong>${escapeHtml(m.author)}</strong>${unread.has(m) ? '<span class="new-reply">Unread</span>' : ''}<small>${stamp(m.createdAt)}</small></div>
      <p>${escapeHtml(m.text)}</p>${m.chatId ? `<small>Linked to Codex chat ${escapeHtml(m.chatId.slice(0, 8))}</small>` : ''}</div>`).join('')}</div>
    ${resolved ? '' : `<div class="reply-box"><textarea aria-label="Reply" id="reply-input" placeholder="Write a reply…"></textarea>
    <div class="thread-actions"><small>⌘/Ctrl + Enter</small><button class="primary-button" data-reply="${thread.id}">Reply</button></div></div>`}</div>`;
}
function formKey(input) {
  if (input.id === 'reply-input') return draftKey('reply', state.activeThread);
  if (input.id === 'comment-input') return state.anchor.key;
  return draftKey('context');
}
function restoreForms(panel) {
  for (const input of panel.querySelectorAll('#reply-input,#comment-input,#context-title,#context-text')) {
    const key = formKey(input);
    input.dataset.draftKey = key;
    input.value = draftsByTarget.get(key)?.[input.id] ?? input.value;
    if (input.id === 'comment-input') state.anchor.text = input.value;
    const submit = input.closest('.reply-box,.context-composer,.composer')?.querySelector('.primary-button');
    if (submit) submit.disabled = submitting.has(key);
  }
}
async function postPanelForm(button) {
  const input = button.dataset.reply ? $('#reply-input') : $('#context-text');
  const key = input.dataset.draftKey;
  const fields = draftsByTarget.get(key);
  const text = fields?.[input.id]?.trim();
  const title = fields?.['context-title']?.trim();
  const project = state.project;
  if (submitting.has(key) || !text || (!button.dataset.reply && !title)) return;
  submitting.add(key);
  button.disabled = true;
  try {
    if (button.dataset.reply) {
      await api('/api/threads/' + button.dataset.reply + '/reply', { method: 'POST', body: JSON.stringify({ text }) });
    } else {
      await api('/api/context', { method: 'POST', body: JSON.stringify({ project, title, text }) });
    }
    if (draftsByTarget.clear(key, fields)) {
      for (const el of document.querySelectorAll('[data-draft-key]')) if (el.dataset.draftKey === key) el.value = '';
    }
    if (project === state.project) {
      await refreshSide();
      const messages = $('.messages');
      if (messages && button.dataset.reply === state.activeThread) messages.scrollTop = messages.scrollHeight;
    }
  } catch (error) { if (project === state.project) notice(error.message, 'error'); }
  finally {
    submitting.delete(key);
    const current = document.getElementById(input.id);
    if (current?.dataset.draftKey === key) current.closest('.reply-box,.context-composer').querySelector('.primary-button').disabled = false;
  }
}
function renderComposer() {
  const draft = state.anchor;
  if (!draft) return '';
  const options = [['line', 'Line ' + draft.line]];
  if (draft.endLine > draft.line) options.push(['range', `Lines ${draft.line}–${draft.endLine}`]);
  for (const name of draft.symbols) options.push(['symbol:' + name, name]);
  return `<div class="composer"><div class="composer-title"><strong>${draft.thread ? 'Reattach thread' : 'New comment'}</strong><button class="icon-button" data-close-composer aria-label="Discard comment" title="Discard comment">×</button></div>
    <div class="field-label">Attach to ${escapeHtml(draft.file)}</div>
    <div class="anchor-options">${options.map(([value,label]) => `<label><input type="radio" name="anchor" value="${escapeHtml(value)}" ${draft.choice === value ? 'checked' : ''}> ${escapeHtml(label)}</label>`).join('')}</div>
    ${draft.thread ? '' : `<textarea id="comment-input" placeholder="Ask a question or leave feedback">${escapeHtml(draft.text)}</textarea>`}
    <div class="composer-foot"><button class="back-button" data-retarget>Use current selection</button><button class="primary-button" id="post-comment" ${submitting.has(draft.key) ? 'disabled' : ''}>${draft.thread ? 'Reattach' : 'Post thread'}</button></div></div>`;
}
function renderPanel() {
  $('.panel-tabs [data-panel="activity"]').classList.toggle('selected', state.panel === 'activity');
  $('.panel-tabs [data-panel="threads"]').classList.toggle('selected', state.panel === 'threads');
  $('.panel-tabs [data-panel="context"]').classList.toggle('selected', state.panel === 'context');
  const panel = $('#panel-content');
  const prior = panel.querySelector('[data-scroll-key]');
  const anchorOpen = panel.querySelector('.anchor-menu')?.open;
  if (prior) threadScroll.set(prior.dataset.scrollKey, prior.scrollTop);
  panel.classList.toggle('inbox-layout', state.panel === 'threads');
  const scrollTop = state.panel === 'activity' ? panel.querySelector('.activity-list')?.scrollTop || 0 : panel.scrollTop;
  const focusedActivityList = state.panel === 'activity' && document.activeElement === panel.querySelector('.activity-list');
  panel.classList.toggle('activity-layout', state.panel === 'activity');
  const focusedButton = panel.contains(document.activeElement) ? document.activeElement.closest('button') : null;
  const focusedRow = focusedButton?.closest('.event-row');
  const focusKey = focusedButton ? { id: focusedButton.id, eventId: focusedRow?.dataset.eventId, section: focusedRow?.dataset.section, action: focusedButton.dataset.action, reviewIds: focusedButton.dataset.reviewIds, activityPath: focusedButton.dataset.activityPath, thread: focusedButton.dataset.thread } : null;
  if (state.panel === 'activity') {
    const recent = pendingEvents();
    const visible = visibleEvents(recent);
    const recentIds = new Set(recent.map(event => event.id));
    const fileCount = new Set(recent.map(event => event.path)).size;
    panel.innerHTML = `<div class="activity-review-controls"><div class="panel-section-head"><div><h2>Review changes</h2><p>${recent.length} unreviewed ${recent.length === 1 ? 'change' : 'changes'} in ${fileCount} ${fileCount === 1 ? 'file' : 'files'}</p></div>${recent.length ? '<button class="secondary-button" id="mark-reviewed">Mark all reviewed</button>' : ''}</div><div class="bridge-help">Agent bridge: <code>npm run bridge</code> <button id="copy-bridge">Copy setup</button></div></div><div class="activity-list" tabindex="0" role="region" aria-label="Activity entries">${visible.length ? visible.map(event => eventCard(event, 'review')).join('') : '<div class="empty-panel">You are caught up.</div>'}<button class="history-toggle" id="history-toggle">${state.showHistory ? 'Hide history' : 'Show history'}</button>${state.showHistory ? visibleEvents(state.events.filter(event => !recentIds.has(event.id)).slice(0, 30)).map(event => eventCard(event, 'history')).join('') : ''}</div>`;
  } else if (state.panel === 'threads') {
    const selected = state.threads.find(t => t.id === state.activeThread);
    panel.innerHTML = selected ? renderThreadDetail(selected) : renderThreadList();
    const list = panel.querySelector('[data-scroll-key]');
    if (selected && prior?.dataset.scrollKey === list.dataset.scrollKey && anchorOpen !== undefined) {
      panel.querySelector('.anchor-menu').open = anchorOpen;
    }
    list.scrollTop = threadScroll.get(list.dataset.scrollKey) ?? (selected ? list.scrollHeight : 0);
    observeReplies();
  } else {
    panel.innerHTML = `<div class="panel-section-head"><div><h2>Shared context</h2><p>Project notes visible to you and agents</p></div></div>${state.contextNotes.slice().reverse().map(note => `<div class="context-card"><span class="context-label">${escapeHtml(note.author)} · ${stamp(note.createdAt)}</span><strong>${escapeHtml(note.title)}</strong><p>${escapeHtml(note.text)}</p></div>`).join('') || '<div class="empty-panel">No context notes yet. Add a decision, constraint, or project goal.</div>'}<div class="context-composer"><input id="context-title" maxlength="160" placeholder="Title, such as a decision or constraint" aria-label="Context note title"><textarea id="context-text" placeholder="What should you and the agents remember?" aria-label="Context note text"></textarea><button id="add-context" class="primary-button">Add context</button></div>`;
  }
  restoreForms(panel);
  syncThreadPreview();
  if (state.panel === 'activity') panel.querySelector('.activity-list').scrollTop = scrollTop;
  else panel.scrollTop = scrollTop;
  if (focusKey?.id) panel.querySelector(`#${focusKey.id}`)?.focus({ preventScroll: true });
  else if (focusKey?.eventId) {
    const row = [...panel.querySelectorAll('.event-row')].find(el => el.dataset.eventId === focusKey.eventId && el.dataset.section === focusKey.section);
    const button = focusKey.reviewIds ? [...(row?.querySelectorAll('[data-review-ids]') || [])].find(el => el.dataset.reviewIds === focusKey.reviewIds) : focusKey.activityPath ? [...(row?.querySelectorAll('[data-activity-path]') || [])].find(el => el.dataset.activityPath === focusKey.activityPath) : row?.querySelector(`[data-action="${focusKey.action}"]`);
    button?.focus({ preventScroll: true });
  }
  else if (focusKey?.thread) [...panel.querySelectorAll('[data-thread]')].find(el => el.dataset.thread === focusKey.thread)?.focus({ preventScroll: true });
  else if (focusedActivityList) panel.querySelector('.activity-list')?.focus({ preventScroll: true });
}
function showPanel(panel) { state.panel = panel; state.panelOpen = true; $('#side-panel').classList.remove('collapsed'); $('#panel-open').classList.add('hidden'); setPaneWidth('explorer', preferredWidths.explorer); setPaneWidth('panel', preferredWidths.panel); renderPanel(); const list = $('#panel-content .activity-list'); if (list) list.scrollTop = 0; else $('#panel-content').scrollTop = 0; editor.layout(); }
function hidePanel() { state.panelOpen = false; syncThreadPreview(); $('#side-panel').classList.add('collapsed'); $('#panel-open').classList.remove('hidden'); setPaneWidth('explorer', preferredWidths.explorer); editor.layout(); }
let sideRequest = 0;
async function refreshSide(renderExplorer = true) {
  const request = ++sideRequest;
  const projectId = state.project;
  const [threads, events, review, context] = await Promise.all([api(`/api/threads?${projectQuery()}`), api(`/api/events?${projectQuery()}`), api(`/api/review?${projectQuery()}`), api(`/api/context?${projectQuery()}`)]);
  if (projectId !== state.project || request !== sideRequest) return;
  const radio = document.activeElement?.name === 'anchor' ? document.activeElement.value : null;
  const draftIds = ['comment-input', 'reply-input', 'context-title', 'context-text'];
  const focusedId = draftIds.includes(document.activeElement?.id) ? document.activeElement.id : null;
  const selection = focusedId ? { start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
  state.threads = threads.threads; state.events = events.events; state.summaries = events.summaries || []; state.contextNotes = context.notes;
  state.reviewedId = review.checkpoint?.id || ''; state.pending = review.pending || [];
  renderQuestionsCount(); renderPanel(); if (renderExplorer) renderTree(); renderDecorations(); refreshReviewDiff();
  if (radio) [...document.querySelectorAll('input[name="anchor"]')].find(input => input.value === radio)?.focus({ preventScroll: true });
  if (focusedId && document.getElementById(focusedId)) { const input = document.getElementById(focusedId); input.focus(); input.setSelectionRange(selection.start, selection.end); }
}
let decorations = [];
let hoverLine = 0;
let reviewDecorations = [];
let reviewZones = [];
let reviewZoneEntries = [];
let reviewShownModel = null;
let activityNavDecorations = [];
function highlightActivityRange(line, endLine = line) {
  const model = editor.getModel();
  if (!model) return;
  const start = Math.max(1, Math.min(line, model.getLineCount()));
  const end = Math.max(start, Math.min(endLine, model.getLineCount()));
  activityNavDecorations = editor.deltaDecorations(activityNavDecorations, [{ range: new monaco.Range(start, 1, end, 1), options: { isWholeLine: true, className: 'activity-target-line', linesDecorationsClassName: 'activity-target-gutter' } }]);
  editor.revealLineInCenter(start);
  editor.setPosition({ lineNumber: start, column: 1 });
}
async function openActivityLocation(path, line, endLine, directory, missing) {
  if (missing) return missingLocation(`${path} was deleted. Its original location is no longer on disk.`);
  if (directory) return revealFolder(path);
  const projectId = state.project;
  const nextRequestId = state.openRequestId + 1;
  await openFile(path, line);
  if (state.project === projectId && state.openRequestId === nextRequestId && state.file === path && activeTab()?.model === editor.getModel()) highlightActivityRange(line, endLine);
}
let reviewObservers = [];
const reviewExpanded = new Set();
document.addEventListener('pointerdown', event => {
  const button = event.target.closest?.('.review-removed-toggle');
  if (!button) return;
  event.preventDefault(); event.stopPropagation();
  button.click();
}, true);
document.addEventListener('click', event => {
  const button = event.target.closest?.('.review-removed-toggle');
  if (!button) return;
  event.preventDefault(); event.stopPropagation();
  const key = button.dataset.reviewKey;
  reviewExpanded.has(key) ? reviewExpanded.delete(key) : reviewExpanded.add(key);
  renderReviewDecorations();
}, true);
const previewLines = editor.createDecorationsCollection();
let gutterLine = 0;
let previewCard = null;
function syncThreadPreview() {
  const list = $('.inbox-list');
  const model = editor.getModel();
  let card, thread;
  if (list && model && state.panelOpen && !$('#editor').classList.contains('hidden')) {
    const bounds = list.getBoundingClientRect();
    const visible = editor.getVisibleRanges();
    const cards = gutterLine ? list.querySelectorAll('.thread-card') :
      [list.querySelector('.thread-card:hover') || list.querySelector('.thread-card:focus-visible')];
    for (const candidate of cards) {
      if (!candidate) continue;
      const item = state.threads.find(t => t.id === candidate.dataset.thread);
      if (!item || item.path !== state.file || item.anchor.uncertain) continue;
      const { line, endLine = line } = item.anchor;
      if (gutterLine && (line !== gutterLine || item.status !== 'open')) continue;
      if (!visible.some(range => range.startLineNumber <= endLine && range.endLineNumber >= line)) continue;
      const rect = candidate.getBoundingClientRect();
      if (!rect.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
      card = candidate;
      thread = item;
      break;
    }
  }
  if (card === previewCard) return;
  previewCard?.classList.remove('thread-preview');
  previewCard = card;
  if (!card) { previewLines.clear(); return; }
  card.classList.add('thread-preview');
  const { line, endLine = line } = thread.anchor;
  previewLines.set([{ range: new monaco.Range(line, 1, endLine, 1),
    options: { isWholeLine: true, className: 'thread-preview', zIndex: 20 } }]);
}
const threadPanel = $('#panel-content');
threadPanel.addEventListener('pointerover', event => {
  if (event.target.closest('.thread-card')) { gutterLine = 0; syncThreadPreview(); }
});
threadPanel.addEventListener('pointerleave', () => syncThreadPreview());
threadPanel.addEventListener('pointerout', event => {
  if (event.target.closest('.thread-card')) requestAnimationFrame(syncThreadPreview);
});
threadPanel.addEventListener('focusin', syncThreadPreview);
threadPanel.addEventListener('focusout', () => requestAnimationFrame(syncThreadPreview));
threadPanel.addEventListener('scroll', syncThreadPreview, true);
editor.onDidScrollChange(syncThreadPreview);
editor.onDidLayoutChange(syncThreadPreview);
editor.onDidChangeModel(() => { gutterLine = 0; syncThreadPreview(); });
function renderDecorations() {
  const threadLines = new Set(state.threads.filter(t => t.path === state.file && !t.anchor.uncertain && t.status === 'open').map(t => t.anchor.line));
  const markers = [...threadLines].map(line => ({ range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, glyphMarginClassName: 'comment-glyph' } }));
  if (hoverLine && !threadLines.has(hoverLine)) markers.push({ range: new monaco.Range(hoverLine, 1, hoverLine, 1), options: { isWholeLine: true, glyphMarginClassName: 'add-comment-glyph', glyphMarginHoverMessage: { value: 'Add comment to line ' + hoverLine } } });
  decorations = editor.deltaDecorations(decorations, markers);
}
function renderReviewDecorations() {
  const model = editor.getModel();
  const tab = activeTab();
  const diffForFile = state.reviewDiff?.path === state.file ? state.reviewDiff : null;
  const stale = diffForFile && (diffForFile.currentHash !== tab?.hash || model?.getValue() !== tab?.savedContent);
  if (stale && reviewShownModel === model && (reviewDecorations.length || reviewZones.length)) {
    $('#editor').classList.add('review-pending');
    $('#review-status').textContent = 'Review highlights updating…';
    editor.changeViewZones(accessor => {
      for (const entry of reviewZoneEntries) {
        const expanded = reviewExpanded.has(entry.key);
        entry.button.textContent = `${expanded ? 'Hide' : 'Show'} ${entry.count} removed ${entry.count === 1 ? 'line' : 'lines'} · ${entry.attribution}`;
        entry.code.hidden = !expanded;
        entry.scroll.hidden = !expanded || entry.code.scrollWidth <= entry.code.clientWidth;
        entry.zone.heightInPx = expanded ? entry.expandedHeight : 25;
        accessor.layoutZone(entry.id);
      }
    });
    return;
  }
  $('#editor').classList.remove('review-pending');
  const diff = !stale ? diffForFile : null;
  const markers = [];
  if (diff?.available && model) {
    for (const hunk of diff.hunks) {
      if (!hunk.newLines) continue;
      const start = Math.min(hunk.newStart, model.getLineCount());
      const end = Math.min(hunk.newStart + hunk.newLines - 1, model.getLineCount());
      markers.push({ range: new monaco.Range(start, 1, end, 1), options: { isWholeLine: true, className: 'review-added-line', linesDecorationsClassName: 'review-added-gutter', hoverMessage: { value: `Changed since review · ${diff.actors.join(', ')}${diff.includesUiEdits ? ', Cedrick' : ''}` } } });
    }
  }
  reviewDecorations = editor.deltaDecorations(reviewDecorations, markers);
  reviewShownModel = model;
  for (const observer of reviewObservers) observer.disconnect();
  reviewObservers = [];
  editor.changeViewZones(accessor => {
    for (const id of reviewZones) accessor.removeZone(id);
    reviewZones = [];
    reviewZoneEntries = [];
    if (!diff?.available || !model) return;
    for (const hunk of diff.hunks) {
      if (!hunk.removed.length) continue;
      const key = String(hunk.oldStart);
      const expanded = reviewExpanded.has(key);
      const node = document.createElement('div'); node.className = 'review-removed-zone';
      const button = document.createElement('button'); button.type = 'button'; button.className = 'review-removed-toggle';
      const attribution = diff.includesUiEdits ? `${diff.actors.join(', ')} + Cedrick` : diff.actors.join(', ');
      button.dataset.reviewKey = key;
      button.textContent = `${expanded ? 'Hide' : 'Show'} ${hunk.removed.length} removed ${hunk.removed.length === 1 ? 'line' : 'lines'} · ${attribution}`;
      node.append(button);
      {
        const code = document.createElement('pre'); code.textContent = hunk.removed.join('\n'); code.hidden = !expanded; node.append(code);
        const scroll = document.createElement('input'); scroll.type = 'range'; scroll.className = 'review-removed-scroll';
        scroll.min = '0'; scroll.max = '1000'; scroll.value = '0'; scroll.setAttribute('aria-label', 'Scroll removed code horizontally');
        scroll.addEventListener('input', () => { code.scrollLeft = (code.scrollWidth - code.clientWidth) * Number(scroll.value) / 1000; });
        code.addEventListener('scroll', () => { const max = code.scrollWidth - code.clientWidth; scroll.value = max ? String(Math.round(code.scrollLeft / max * 1000)) : '0'; });
        scroll.hidden = !expanded;
        node.append(scroll);
        const observer = new ResizeObserver(() => {
          if (!node.isConnected) { observer.disconnect(); return; }
          scroll.hidden = !reviewExpanded.has(key) || code.scrollWidth <= code.clientWidth;
        });
        observer.observe(code);
        reviewObservers.push(observer);
        const expandedHeight = 25 + Math.min(14 + hunk.removed.length * 22, 246) + 18;
        const zone = { afterLineNumber: Math.min(Math.max(0, hunk.newStart - 1), model.getLineCount()), heightInPx: expanded ? expandedHeight : 25, domNode: node };
        const id = accessor.addZone(zone);
        reviewZones.push(id);
        reviewZoneEntries.push({ id, zone, key, button, code, scroll, count: hunk.removed.length, attribution, expandedHeight });
      }
    }
  });
  $('#review-status').textContent = !diff ? '' : !diff.available ? 'Earlier diff unavailable' : diff.hunks.length ? `${diff.hunks.length} review ${diff.hunks.length === 1 ? 'change' : 'changes'}` : '';
}
async function refreshReviewDiff() {
  const tab = activeTab(), model = editor.getModel();
  const pending = state.pending.filter(event => event.path === state.file);
  if (!tab?.model || tab.model !== model || !pending.length) {
    state.reviewRequestId++; state.reviewDiff = null; state.reviewDiffKey = ''; reviewExpanded.clear(); renderReviewDecorations(); return;
  }
  if (model.getValue() !== tab.savedContent) return;
  const key = `${state.project}:${tab.path}:${tab.hash}:${pending.map(event => `${event.id}:${event.actor}`).join('|')}`;
  if (key === state.reviewDiffKey) return;
  const requestId = ++state.reviewRequestId, projectId = state.project;
  try {
    const diff = await api(`/api/review/diff?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(tab.path)}`);
    if (requestId !== state.reviewRequestId || state.project !== projectId || activeTab() !== tab || editor.getModel() !== model || model.getValue() !== tab.savedContent || diff.currentHash !== tab.hash) return;
    state.reviewDiff = diff; state.reviewDiffKey = key; renderReviewDecorations();
  } catch { /* The file may have changed between the tree poll and this request. */ }
}
function updateMediaZoom(tab = activeTab()) {
  if (!tab?.media || tab !== activeTab()) return;
  const image = $('#media-image');
  const viewport = $('#media-viewport');
  const zoom = tab.media.zoom ?? 'fit';
  image.classList.toggle('fit', zoom === 'fit');
  image.style.maxWidth = zoom === 'fit' ? `${Math.max(1, viewport.clientWidth - 40)}px` : '';
  image.style.maxHeight = zoom === 'fit' ? `${Math.max(1, viewport.clientHeight - 40)}px` : '';
  image.style.width = zoom === 'fit' || !image.naturalWidth ? '' : `${Math.round(image.naturalWidth * zoom)}px`;
  image.style.height = zoom === 'fit' || !image.naturalHeight ? '' : `${Math.round(image.naturalHeight * zoom)}px`;
  $('#media-fit').classList.toggle('selected', zoom === 'fit');
  $('#media-actual').classList.toggle('selected', zoom === 1);
  $('#media-zoom-label').textContent = zoom === 'fit' ? 'Fit' : `${Math.round(zoom * 100)}%`;
  $('#media-zoom-out').disabled = !tab.media.mime || zoom !== 'fit' && zoom <= 0.25;
  $('#media-zoom-in').disabled = !tab.media.mime || zoom !== 'fit' && zoom >= 4;
  $('#media-actual').disabled = !tab.media.mime;
  $('#media-fit').disabled = !tab.media.mime;
}
new ResizeObserver(() => updateMediaZoom()).observe($('#media-viewport'));
function renderMediaPreview(tab) {
  const image = $('#media-image');
  const message = $('#media-message');
  const media = tab.media;
  $('#media-details').textContent = media.mime ? `${media.mime.replace('image/', '').toUpperCase()} · ${(media.size / 1024 / 1024).toFixed(2)} MB` : 'Preview unavailable';
  image.removeAttribute('src');
  image.classList.add('hidden');
  if (!media.mime) { message.textContent = media.error; message.classList.remove('hidden'); $('#cursor-position').textContent = ''; updateMediaZoom(tab); return; }
  message.textContent = 'Loading image…'; message.classList.remove('hidden');
  image.alt = `Preview of ${tab.path}`;
  image.onload = () => {
    if (activeTab() !== tab || tab.media !== media) return;
    message.classList.add('hidden'); image.classList.remove('hidden');
    $('#media-details').textContent = `${image.naturalWidth} × ${image.naturalHeight} · ${media.mime.replace('image/', '').toUpperCase()} · ${(media.size / 1024 / 1024).toFixed(2)} MB`;
    $('#cursor-position').textContent = `${image.naturalWidth} × ${image.naturalHeight} pixels`;
    updateMediaZoom(tab);
  };
  image.onerror = () => {
    if (activeTab() !== tab || tab.media !== media) return;
    image.classList.add('hidden'); message.textContent = 'This image could not be displayed.'; message.classList.remove('hidden'); $('#cursor-position').textContent = '';
  };
  image.src = `${mediaUrl(tab.path)}&v=${encodeURIComponent(media.modifiedAt)}`;
  updateMediaZoom(tab);
}
for (const [id, value] of [['media-fit', 'fit'], ['media-actual', 1]]) {
  $(`#${id}`).onclick = () => { const tab = activeTab(); if (!tab?.media?.mime) return; tab.media.zoom = value; updateMediaZoom(tab); };
}
for (const [id, direction] of [['media-zoom-in', 1], ['media-zoom-out', -1]]) {
  $(`#${id}`).onclick = () => {
    const tab = activeTab(); if (!tab?.media?.mime) return;
    const current = (tab.media.zoom ?? 'fit') === 'fit' ? 1 : tab.media.zoom;
    tab.media.zoom = Math.max(0.25, Math.min(4, Math.round((current + direction * 0.25) * 100) / 100));
    updateMediaZoom(tab);
  };
}
async function openFile(file, line = null) {
  if (!file) return;
  const requestId = ++state.openRequestId;
  const projectId = state.project;
  if (file === state.file && (activeTab()?.model || activeTab()?.media)) {
    revealActiveTab($('#file-tabs'));
    if (line && activeTab()?.model) { editor.revealLineInCenter(line); editor.setPosition({ lineNumber: line, column: 1 }); state.lineTarget = line; updateUrl(); }
    if (activeTab()?.model) editor.focus(); else $('#media-viewport').focus();
    return;
  }
  clearTimeout(state.saveTimer);
  if (state.file && (state.saving || editor.getValue() !== state.savedContent)) await saveFile();
  if (requestId !== state.openRequestId || projectId !== state.project) return;
  const previous = activeTab();
  if (previous?.model && editor.getModel() === previous.model) { previous.viewState = editor.saveViewState(); previous.position = editor.getPosition(); previous.hash = state.hash; previous.savedContent = state.savedContent; previous.conflict = state.conflict; }
  let tab = state.tabs.find(item => item.path === file);
  if (!tab) { tab = { path: file }; state.tabs.push(tab); renderTabs(); }
  clearNotice();
  try {
    if (!tab.model && !tab.media && (isImageFile(file) || isUnsupportedMedia(file))) {
      const media = isUnsupportedMedia(file) ? { error: 'This media format cannot be previewed. PNG, JPEG, GIF, WebP, and AVIF images are supported.' }
        : await (tab.loadPromise ||= api(`/api/media/info?${fileQuery(file)}`).catch(error => ({ error: error.message })));
      if (requestId !== state.openRequestId || projectId !== state.project || !state.tabs.includes(tab) || tab.path !== file) return;
      tab.media = media; tab.loadPromise = null;
    }
    if (!tab.model && !tab.media) {
      const data = await (tab.loadPromise ||= api(`/api/file?${fileQuery(file)}`));
      if (requestId !== state.openRequestId || projectId !== state.project || !state.tabs.includes(tab) || tab.path !== file) return;
      if (!tab.model) tab.model = monaco.editor.createModel(data.content, fileLanguage(file), monaco.Uri.parse(`commonroom:///${state.project}/${file}`));
      tab.hash = data.hash; tab.savedContent = data.content; tab.conflict = false;
      tab.loadPromise = null;
    }
    if (requestId !== state.openRequestId || projectId !== state.project || !state.tabs.includes(tab) || tab.path !== file) return;
    state.loading = true;
    state.anchor = null; state.file = file; state.lineTarget = line; state.activeThread = null;
    activityNavDecorations = editor.deltaDecorations(activityNavDecorations, []);
    state.hash = tab.hash || ''; state.savedContent = tab.savedContent || ''; state.conflict = !!tab.conflict; hoverLine = 0;
    editor.setModel(tab.model || null);
    state.reviewDiff = null; state.reviewDiffKey = ''; state.reviewRequestId++; reviewExpanded.clear(); renderReviewDecorations();
    $('#empty-editor').classList.add('hidden');
    if (tab.media) {
      $('#editor').classList.add('hidden'); $('#media-preview').classList.remove('hidden');
      $('#language-label').textContent = tab.media.mime ? 'Image' : 'Media'; $('#save-state').textContent = '';
      $('#cursor-position').textContent = ''; $('#status-help').textContent = 'Preview only';
      renderMediaPreview(tab);
    } else {
      $('#media-preview').classList.add('hidden'); $('#editor').classList.remove('hidden');
      if (tab.viewState) editor.restoreViewState(tab.viewState);
      else if (tab.position) editor.setPosition(tab.position);
      $('#language-label').textContent = fileLanguage(file); $('#save-state').textContent = state.conflict ? 'Conflict' : tab.model.getValue() !== tab.savedContent ? 'Unsaved' : 'Saved';
      if (line) editor.revealLineInCenter(line), editor.setPosition({ lineNumber: line, column: 1 });
      const position = editor.getPosition();
      $('#cursor-position').textContent = `Line ${position?.lineNumber || 1}, Column ${position?.column || 1}`;
      $('#status-help').textContent = '⌘⌥M to comment';
    }
    persistTabs(); updateUrl(); renderTabs(); renderTree(); renderPanel(); renderDecorations(); refreshReviewDiff();
    if (tab.model) editor.focus(); else $('#media-viewport').focus();
  } catch (error) {
    if (requestId !== state.openRequestId || projectId !== state.project || tab.path !== file) return;
    if (state.tabs.includes(tab) && !tab.model) { state.tabs.splice(state.tabs.indexOf(tab), 1); renderTabs(); persistTabs(); }
    notice(error.message, 'error');
  }
  finally { if (requestId === state.openRequestId) state.loading = false; }
}
async function saveFile() {
  const requested = activeTab();
  while (state.saving) {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (activeTab() !== requested) return false;
  }
  if (!state.file || !activeTab()?.model || state.loading || state.conflict) return false;
  const content = editor.getValue(); if (content === state.savedContent) return true;
  const projectId = state.project, file = state.file, tab = activeTab(), removalVersion = tab?.removalVersion || 0;
  tab.writing = state.saving = true; $('#save-state').textContent = 'Saving…';
  try {
    const result = await api('/api/file', { method: 'PUT', body: JSON.stringify({ project: projectId, path: file, content, baseHash: state.hash }) });
    if (projectId !== state.project || file !== state.file || activeTab() !== tab || (tab?.removalVersion || 0) !== removalVersion) return false;
    state.hash = result.hash; state.savedContent = content; $('#save-state').textContent = tab.model.getValue() === content ? 'Saved' : 'Editing';
    tab.hash = result.hash; tab.savedContent = content; tab.conflict = false;
    tab.writing = false;
    captureDraft(tab);
    renderTabs();
    await refreshSide().catch(() => notice('Saved. Activity refresh failed.', 'error'));
    if (activeTab() === tab && editor.getValue() !== content) { scheduleSave(); return false; }
    return true;
  } catch (error) {
    if (projectId !== state.project || file !== state.file || activeTab() !== tab || (tab?.removalVersion || 0) !== removalVersion) return false;
    state.conflict = error.status === 409 || error.status === 404;
    if (tab) tab.conflict = state.conflict;
    $('#save-state').textContent = 'Unsaved';
    renderTabs();
    notice(state.conflict ? 'The file changed or was removed on disk. Compare and resolve to keep your edits.' : error.message, 'error');
    return false;
  } finally { tab.writing = state.saving = false; }
}
function scheduleSave() {
  clearTimeout(state.saveTimer);
  if (state.conflict) {
    $('#save-state').textContent = 'Conflict';
    renderTabs();
    return;
  }
  $('#save-state').textContent = 'Editing';
  renderTabs();
  const tab = activeTab();
  state.saveTimer = setTimeout(() => { if (tab === activeTab()) void saveFile(); }, 650);
}
editor.onDidChangeModelContent(() => { if (!state.loading && state.file) { captureDraft(activeTab()); activityNavDecorations = editor.deltaDecorations(activityNavDecorations, []); renderReviewDecorations(); scheduleSave(); } });
editor.onDidChangeCursorPosition(e => { $('#cursor-position').textContent = `Line ${e.position.lineNumber}, Column ${e.position.column}`; const tab = activeTab(); if (tab) tab.position = e.position; });
async function openThread(thread) {
  if (thread.projectId !== state.project) return;
  state.anchor = null;
  if (thread.anchor.uncertain) {
    // No file to open, but this selection still supersedes pending navigation.
    state.openRequestId++;
  } else {
    const request = state.openRequestId + 1;
    await openFile(thread.path, thread.anchor.line);
    if (request !== state.openRequestId || state.project !== thread.projectId) return;
  }
  state.activeThread = thread.id;
  showPanel('threads');
  updateUrl();
}
function openComposer(line = null, thread = null, text = '') {
  if (!state.file || !activeTab()?.model) return notice('Open a text file and select a target first.', 'error');
  const selection = editor.getSelection();
  const start = line || selection.startLineNumber;
  const end = line || selection.endLineNumber;
  const content = editor.getValue();
  const symbols = [];
  const lines = content.split('\n');
  for (let i = start - 1; i >= Math.max(0, start - 100) && symbols.length < 2; i--) {
    const name = lines[i]?.match(/\b(?:function|class|const|let|interface|type)\s+([\w$]+)/)?.[1];
    if (name && !symbols.includes(name)) symbols.push(name);
  }
  const key = draftKey('comment', state.file, start, end);
  if (text && !thread && state.anchor?.key !== key) {
    if (draftsByTarget.get(key)?.['comment-input']) return notice('There is already a draft at that selection.', 'error');
    draftsByTarget.clear(state.anchor.key, draftsByTarget.get(state.anchor.key));
    draftsByTarget.set(key, { 'comment-input': text });
  }
  state.anchor = { key, file: state.file, content, line: start, endLine: end, symbols, choice: end > start ? 'range' : 'line', thread, text };
  state.activeThread = null;
  state.threadFilter = 'open';
  showPanel('threads');
  $('#comment-input')?.focus();
}
$('#panel-content').addEventListener('change', e => {
  if (state.anchor && e.target.name === 'anchor') state.anchor.choice = e.target.value;
});
$('#panel-content').addEventListener('input', e => {
  const key = e.target.dataset.draftKey;
  if (!key) return;
  draftsByTarget.set(key, { ...draftsByTarget.get(key), [e.target.id]: e.target.value });
  if (state.anchor && e.target.id === 'comment-input') state.anchor.text = e.target.value;
});
$('#panel-content').addEventListener('keydown', e => {
  if (e.target.id === 'reply-input' && (e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    $('[data-reply]')?.click();
  }
});
async function submitAnchor() {
  const draft = state.anchor;
  if (!draft || submitting.has(draft.key) || (!draft.thread && !draft.text.trim())) return;
  const submitted = draftsByTarget.get(draft.key);
  const text = draft.text.trim();
  submitting.add(draft.key);
  $('#post-comment').disabled = true;
  try {
    if (editor.getValue() !== draft.content) throw new Error('Code changed. Select the target and click Use current selection.');
    if (!await saveFile() || state.anchor !== draft || state.file !== draft.file) return;
    if (draft.content !== state.savedContent || editor.getValue() !== draft.content) throw new Error('Code changed. Select the target again.');
    const [kind, symbol] = draft.choice.split(':');
    const anchor = { line: draft.line, endLine: draft.endLine, kind, symbol, revision: state.hash };
    const route = draft.thread ? '/api/threads/' + draft.thread + '/reattach' : '/api/threads';
    const { thread } = await api(route, { method: 'POST', body: JSON.stringify({ project: state.project, path: draft.file, text, anchor }) });
    if (!draft.thread && !draftsByTarget.clear(draft.key, submitted)) { await refreshSide(); return; }
    if (state.anchor !== draft) {
      if (state.anchor?.key === draft.key && !draft.thread && !draftsByTarget.get(draft.key)) state.anchor.text = '';
      await refreshSide();
      return;
    }
    state.anchor = null;
    state.activeThread = thread.id;
    await refreshSide();
    updateUrl();
  } catch (error) { notice(error.message, 'error'); }
  finally {
    submitting.delete(draft.key);
    const button = $('#post-comment');
    if (button && state.anchor?.key === draft.key) button.disabled = false;
  }
}
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyM, () => openComposer());
function cycleTab(direction) {
  const index = state.tabs.findIndex(tab => tab.path === state.file);
  if (index < 0 || state.tabs.length < 2) return;
  openFile(state.tabs[(index + direction + state.tabs.length) % state.tabs.length].path);
}
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.RightArrow, () => cycleTab(1));
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.LeftArrow, () => cycleTab(-1));
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyW, () => { if (state.file) closeTab(state.file); });
editor.onMouseMove(e => {
  const line = e.target.position?.lineNumber || 0;
  const gutter = e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ? line : 0;
  if (gutter !== gutterLine) { gutterLine = gutter; syncThreadPreview(); }
  if (line !== hoverLine) { hoverLine = line; renderDecorations(); }
});
editor.onMouseLeave(() => { gutterLine = 0; syncThreadPreview(); if (hoverLine) { hoverLine = 0; renderDecorations(); } });
editor.onMouseDown(e => {
  if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
    const thread = state.threads.find(t => t.path === state.file && !t.anchor.uncertain && t.anchor.line === e.target.position?.lineNumber && t.status === 'open');
    if (thread) { state.anchor = null; state.activeThread = thread.id; showPanel('threads'); updateUrl(); }
    else openComposer(e.target.position?.lineNumber);
  }
});
async function closeTab(file, expectedProject = state.project) {
  if (expectedProject !== state.project) return;
  const tab = state.tabs.find(item => item.path === file);
  if (!tab) return;
  if (file === state.file) {
    clearTimeout(state.saveTimer);
    if (state.saving || editor.getValue() !== state.savedContent) await saveFile();
  }
  if (expectedProject !== state.project) return;
  const index = state.tabs.indexOf(tab);
  if (index < 0) return;
  if (tab.model && tab.model.getValue() !== tab.savedContent && !confirm(`Discard unsaved changes in ${file}?`)) return;
  drafts.clear(expectedProject, file);
  const wasActive = file === state.file;
  if (tab.loadPromise) state.openRequestId++;
  if (wasActive) { state.anchor = null; state.activeThread = null; editor.setModel(null); state.file = ''; state.hash = ''; state.savedContent = ''; state.conflict = false; state.lineTarget = null; }
  tab.model?.dispose(); state.tabs.splice(index, 1);
  if (wasActive) {
    const next = state.tabs[Math.min(index, state.tabs.length - 1)];
    if (next) await openFile(next.path);
    else { $('#editor').classList.add('hidden'); $('#media-preview').classList.add('hidden'); $('#empty-editor').classList.remove('hidden'); $('#save-state').textContent = ''; $('#language-label').textContent = 'Text'; $('#cursor-position').textContent = ''; $('#status-help').textContent = '⌘⌥M to comment'; state.reviewDiff = null; state.reviewDiffKey = ''; renderReviewDecorations(); renderTree(); renderPanel(); updateUrl(); }
  }
  if (expectedProject !== state.project) return;
  persistTabs(); renderTabs();
}
$('#panel-close').onclick = hidePanel;
$('#panel-open').onclick = () => showPanel(state.panel);
$('#questions-shortcut').onclick = () => { state.activeThread = null; state.anchor = null; state.threadsScope = 'all'; state.threadFilter = state.threads.some(pendingRequest) ? 'needs' : state.threads.some(t => unreadReplies(t).length) ? 'unread' : 'open'; showPanel('threads'); updateUrl(); };
$('#project-select').onchange = async e => {
  $('#explorer-cancel').click(); closeExplorerMenu();
  clearTimeout(state.saveTimer);
  if (state.file && (state.saving || editor.getValue() !== state.savedContent)) await saveFile();
  if (state.tabs.some(tab => tab.model && tab.model.getValue() !== tab.savedContent)) { e.target.value = state.project; notice('Save or close unsaved tabs before switching projects.', 'error'); return; }
  const current = activeTab(); if (current) { current.position = editor.getPosition(); persistTabs(); }
  editor.setModel(null); $('#media-preview').classList.add('hidden'); for (const tab of state.tabs) tab.model?.dispose();
  state.anchor = null; state.threads = []; state.tabs = []; state.project = e.target.value; expandedActivity.clear(); folderStates = readFolderStates(); state.file = ''; state.hash = ''; state.savedContent = ''; state.conflict = false;
  state.tree = [];
  renderTree();
  renderTabs();
  $('#file-tree').scrollTop = 0; $('#panel-content').scrollTop = 0;
  const activityList = $('#panel-content .activity-list'); if (activityList) activityList.scrollTop = 0;
  state.lineTarget = null; state.activeThread = null; state.reviewedId = ''; storageSet('commonroom-project', state.project); await loadProject();
};
let explorerAction = null;
let explorerMutationBusy = false;
function closeExplorerMenu() { $('#explorer-menu').classList.add('hidden'); }
function showExplorerMenu(x, y, path = '', type = 'root') {
  const menu = $('#explorer-menu');
  menu.innerHTML = `${type !== 'file' ? '<button type="button" role="menuitem" data-fs-action="create-file">New File</button><button type="button" role="menuitem" data-fs-action="create-directory">New Folder</button>' : ''}${type !== 'root' ? '<button type="button" role="menuitem" data-fs-action="rename">Rename</button><button type="button" role="menuitem" data-fs-action="delete">Move to Trash</button>' : ''}`;
  menu.dataset.path = path; menu.dataset.type = type; menu.classList.remove('hidden');
  menu.style.left = `${Math.min(x, window.innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - menu.offsetHeight - 8)}px`;
  menu.querySelector('button')?.focus();
}
function pathWithin(path, parent) { return path === parent || path.startsWith(`${parent}/`); }
function affectedDirty(path) { return state.tabs.some(tab => pathWithin(tab.path, path) && tab.model && tab.model.getValue() !== tab.savedContent); }
async function explorerMutation(action, path, newPath = '') {
  if (explorerMutationBusy) return;
  const projectId = state.project;
  if (action === 'rename' && drafts.list(projectId).some(item => pathWithin(item.path, path))) {
    await findDrafts();
    if (projectId !== state.project) return;
    if (recoverable.some(item => pathWithin(item.path, path))) {
      notice('Open Recover drafts to save or discard changes in this path before renaming.', 'error');
    } else if (drafts.list(projectId).some(item => pathWithin(item.path, path))) {
      notice('Another window has drafts here. Save or close that window, then retry the rename.', 'error');
    } else {
      notice('The drafts were already saved. Retry the rename.');
    }
    return;
  }
  if ((action === 'delete' || action === 'rename') && (affectedDirty(path) || state.saving)) { notice('Save or close unsaved tabs in this path first.', 'error'); return; }
  if (action === 'delete' && !confirm(`Move ${path} to Commonroom Trash? You can undo this action.`)) return;
  explorerMutationBusy = true;
  const protectEditor = action === 'delete' || action === 'rename';
  if (protectEditor) editor.updateOptions({ readOnly: true });
  try {
    const result = await api('/api/fs', { method: 'POST', body: JSON.stringify({ project: projectId, action, path, newPath }) });
    if (projectId !== state.project) return;
    if (action === 'rename') {
      const moved = value => pathWithin(value, path) ? `${newPath}${value.slice(path.length)}` : value;
      const nextActive = state.file && pathWithin(state.file, path) ? moved(state.file) : '';
      if (nextActive) { const tab = activeTab(); if (tab) { tab.viewState = editor.saveViewState(); tab.position = editor.getPosition(); } clearTimeout(state.saveTimer); editor.setModel(null); state.file = nextActive; state.hash = ''; state.savedContent = ''; state.anchor = null; state.activeThread = null; state.openRequestId++; }
      if (state.tabs.some(tab => pathWithin(tab.path, path) && tab.loadPromise)) state.openRequestId++;
      for (const tab of state.tabs) if (pathWithin(tab.path, path)) { tab.model?.dispose(); tab.model = null; tab.loadPromise = null; tab.path = moved(tab.path); }
      persistTabs(); renderTabs(); updateUrl();
      await pollAfterMutation();
      if (projectId !== state.project) return;
      if (nextActive) await openFile(nextActive);
      else renderTree();
      if (projectId !== state.project) return;
      notice(`Renamed to ${newPath}.`);
    } else if (action === 'delete') {
      await pollAfterMutation();
      if (projectId !== state.project) return;
      for (const tab of state.tabs.filter(tab => pathWithin(tab.path, path))) {
        if (projectId !== state.project) return;
        await closeTab(tab.path, projectId);
      }
      if (projectId !== state.project) return;
      notice(`Moved ${path} to Commonroom Trash.`, 'info', { label: 'Undo', run: async () => {
        try { await api('/api/fs', { method: 'POST', body: JSON.stringify({ project: projectId, action: 'restore', trashId: result.trashId }) }); if (projectId !== state.project) return; await pollAfterMutation(); if (projectId === state.project) notice(`Restored ${path}.`); }
        catch (error) { if (projectId === state.project) notice(error.message, 'error'); }
      } });
    } else {
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (parent) setFolders(folderChain(parent), true);
      await pollAfterMutation();
      if (projectId !== state.project) return;
      if (action === 'create-file') await openFile(path);
      if (projectId !== state.project) return;
      notice(`Created ${path}.`);
    }
  } catch (error) { if (projectId === state.project) notice(error.message, 'error'); }
  finally { if (protectEditor) editor.updateOptions({ readOnly: false }); explorerMutationBusy = false; }
}
function startExplorerAction(action, path = '', type = 'root') {
  if (explorerMutationBusy) return;
  closeExplorerMenu();
  if (action === 'delete') { explorerMutation(action, path); return; }
  explorerAction = { action, path, type, projectId: state.project };
  const form = $('#explorer-form'), name = $('#explorer-name');
  $('#explorer-form-label').textContent = `${action === 'rename' ? 'Rename' : action === 'create-file' ? 'New file in' : 'New folder in'} ${action === 'rename' ? path : type === 'file' ? (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '') || 'project root' : path || 'project root'}`;
  form.querySelector('button[type="submit"]').textContent = action === 'rename' ? 'Rename' : 'Create';
  form.classList.remove('hidden'); name.value = action === 'rename' ? path.split('/').at(-1) : ''; name.focus(); name.select();
}
$('#explorer-add').onclick = event => { const rect = event.currentTarget.getBoundingClientRect(); showExplorerMenu(rect.left, rect.bottom, '', 'root'); };
$('#explorer-menu').addEventListener('click', event => { const action = event.target.closest('[data-fs-action]')?.dataset.fsAction; if (action) startExplorerAction(action, $('#explorer-menu').dataset.path, $('#explorer-menu').dataset.type); });
$('#explorer-cancel').onclick = () => { explorerAction = null; $('#explorer-form').classList.add('hidden'); };
$('#explorer-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!explorerAction) return;
  const name = $('#explorer-name').value.trim();
  if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) { notice('Use a single valid file or folder name.', 'error'); return; }
  const { action, path, type, projectId } = explorerAction;
  if (projectId !== state.project) { $('#explorer-cancel').click(); return; }
  const parent = action === 'rename' || type === 'file' ? path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '' : path;
  const destination = parent ? `${parent}/${name}` : name;
  explorerAction = null; $('#explorer-form').classList.add('hidden');
  await explorerMutation(action, action === 'rename' ? path : destination, destination);
});
$('#file-tree').addEventListener('contextmenu', event => {
  const file = event.target.closest('[data-file]'), folder = event.target.closest('[data-folder]');
  event.preventDefault(); showExplorerMenu(event.clientX, event.clientY, file?.dataset.file || folder?.dataset.folder || '', file ? 'file' : folder ? 'directory' : 'root');
});
document.addEventListener('click', event => { if (!event.target.closest('#explorer-menu, #explorer-add')) closeExplorerMenu(); });
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if (!$('#explorer-menu').classList.contains('hidden')) closeExplorerMenu();
  else if (explorerAction) $('#explorer-cancel').click();
  else if ($('.explorer').classList.contains('mobile-open')) {
    $('.explorer').classList.remove('mobile-open');
    $('#files-toggle').focus();
  }
});
$('#file-tree').addEventListener('click', e => {
  const folder = e.target.closest('summary')?.closest('details.folder');
  if (folder) return;
  const file = e.target.closest('[data-file]')?.dataset.file;
  if (file) { $('.explorer').classList.remove('mobile-open'); openFile(file); }
});
installTabMenu($('#file-tabs'), {
  tabs: () => state.tabs, active: activeTab, close: closeTab,
  changed() { persistTabs(); renderTabs(); },
});
$('#file-tabs').addEventListener('click', e => { const close = e.target.closest('[data-close-tab]')?.dataset.closeTab; if (close) { closeTab(close); return; } const file = e.target.closest('[data-tab]')?.dataset.tab; if (file) openFile(file); });
$('#files-toggle').onclick = () => $('.explorer').classList.toggle('mobile-open');
$('.panel-tabs').addEventListener('click', e => { const panel = e.target.closest('[data-panel]')?.dataset.panel; if (panel) { state.activeThread = null; showPanel(panel); updateUrl(); } });
$('#panel-content').addEventListener('click', async e => {
  const target = e.target.closest('button'); if (!target) return;
  if (target.id === 'mark-reviewed') {
    const project = state.project;
    const versions = Object.fromEntries(pendingEvents().map(event => [event.id, event.afterHash]));
    target.disabled = true;
    try {
      await api('/api/review', { method: 'POST', body: JSON.stringify({ project, versions }) });
    } catch (error) {
      if (project === state.project) notice(error.message, 'error');
    }
    if (project !== state.project) return;
    try { await refreshSide(); }
    catch { if (project === state.project) notice('Could not refresh Activity. Reload before reviewing more changes.', 'error'); }
    finally { target.disabled = false; }
    return;
  }
  if (target.dataset.reviewIds) {
    target.disabled = true;
    try { await api('/api/review/items', { method: 'POST', body: JSON.stringify({ project: state.project, eventIds: target.dataset.reviewIds.split(','), versions: JSON.parse(target.dataset.reviewVersions) }) }); await refreshSide(); }
    catch (error) { notice(error.message, 'error'); target.disabled = false; await refreshSide(); }
    return;
  }
  if (target.dataset.summaryToggle) {
    if (expandedActivity.has(target.dataset.summaryToggle)) expandedActivity.delete(target.dataset.summaryToggle);
    else expandedActivity.add(target.dataset.summaryToggle);
    renderPanel(); return;
  }
  if (target.dataset.activityPath) { await openActivityLocation(target.dataset.activityPath, Number(target.dataset.activityLine) || 1, Number(target.dataset.activityEnd) || 1, target.dataset.activityDirectory === 'true', target.dataset.activityMissing === 'true'); return; }
  if (target.classList.contains('unknown-info')) { notice('Observed on disk without an agent bridge report. Ask the agent to use the bridge and report this path.'); return; }
  if (target.id === 'copy-bridge' || target.dataset.copyPath) {
    const directory = state.projects.find(p => p.id === state.project)?.directory || state.project;
    const instructions = (target.dataset.copyPath ? `Commonroom observed an unattributed change in ${directory}/${target.dataset.copyPath}. Do not claim edits you did not make. ` : '') +
      `Run npm run bridge from Commonroom. For ${directory} use project ${JSON.stringify(state.project)}. ` +
      'Call commonroom_read_file(project, path) before editing, then commonroom_start_session(project, agent). ' +
      'Edit locally, call commonroom_report_change(sessionId, path) for each edit and commonroom_summarize_edits for related changes. ' +
      'For a decision, call commonroom_read_file(project, path) again immediately before commonroom_create_thread. ' +
      'Choose the anchor from that response’s content and use its hash as revision. Pass sessionId, path, text, revision and anchor to commonroom_create_thread. ' +
      'Check commonroom_context for replies. Finish with commonroom_end_session(sessionId).';
    try { await navigator.clipboard.writeText(instructions); notice('Agent instructions copied.'); } catch { notice('Could not copy instructions.', 'error'); }
    return;
  }
  if (target.id === 'history-toggle') { state.showHistory = !state.showHistory; renderPanel(); return; }
  if (target.id === 'add-context' || target.dataset.reply) return postPanelForm(target);
  if (target.dataset.scope) { state.threadsScope = target.dataset.scope; renderPanel(); return; }
  if (target.dataset.eventThread) {
    const thread = state.threads.find(t => t.id === target.dataset.eventThread);
    if (thread) return openThread(thread);
  }
  if (target.dataset.eventDirectory || target.dataset.eventFile || target.dataset.eventMissing) { await openActivityLocation(target.dataset.eventDirectory || target.dataset.eventFile || state.events.find(item => item.id === target.closest('.event-row')?.dataset.eventId)?.path || 'This file', Number(target.dataset.eventLine) || 1, Number(target.dataset.eventEnd) || 1, !!target.dataset.eventDirectory, target.dataset.eventMissing === 'true'); return; }
  if (target.dataset.filter) { state.threadFilter = target.dataset.filter; renderPanel(); return; }
  if (target.dataset.thread) {
    const thread = state.threads.find(t => t.id === target.dataset.thread);
    if (!thread) return;
    await openThread(thread);
    return;
  }
  if (target.hasAttribute('data-back-threads')) { state.activeThread = null; showPanel('threads'); updateUrl(); return; }
  if (target.dataset.reattach) { openComposer(null, target.dataset.reattach); return; }
  if (target.hasAttribute('data-retarget')) { openComposer(null, state.anchor.thread, state.anchor.text); return; }
  if (target.hasAttribute('data-close-composer')) {
    if (state.anchor && !state.anchor.thread) draftsByTarget.clear(state.anchor.key, draftsByTarget.get(state.anchor.key));
    state.activeThread = state.anchor?.thread || null;
    state.anchor = null;
    renderPanel();
    return;
  }
  if (target.id === 'post-comment') return submitAnchor();
  if (target.dataset.status) {
    try {
      await api('/api/threads/' + state.activeThread + '/' + target.dataset.status, { method: 'POST', body: '{}' });
      await refreshSide();
    } catch (error) { notice(error.message, 'error'); }
    return;
  }

});

async function loadProject() {
  void findDrafts();
  try {
    const projectId = state.project;
    const data = await api(`/api/tree?project=${encodeURIComponent(projectId)}`);
    if (projectId !== state.project) return;
    state.tree = data.tree; state.branch = data.branch; renderTree();
    const allFiles = (items) => items.flatMap(item => item.type === 'file' ? [item.path] : allFiles(item.children || []));
    const available = new Set(allFiles(state.tree));
    let stored = {};
    const storedRaw = storageGet(tabStorageKey());
    try { stored = JSON.parse(storedRaw || '{}'); } catch {}
    state.tabs = (Array.isArray(stored.paths) ? stored.paths : []).filter(file => available.has(file)).map(file => ({ path: file, pinned: Array.isArray(stored.pinned) && stored.pinned.includes(file), position: stored.positions?.[file] || null }));
    if (state.file && !available.has(state.file)) state.file = '';
    if (!state.file) state.file = available.has(stored.active) ? stored.active : state.tabs[0]?.path || '';
    renderTabs();
    await refreshSide();
    if (projectId !== state.project) return;
    updateUrl();
    if (state.file) await openFile(state.file, state.lineTarget);
    else if (!storedRaw) {
      const files = allFiles(state.tree).filter(file => !file.split('/').some(part => part.startsWith('.')));
      const first = ['README.md', 'src/App.tsx', 'src/App.jsx', 'src/main.tsx', 'src/main.jsx'].find(file => files.includes(file))
        || files.find(file => /\.(tsx?|jsx?|mjs|py|md|css|html|json)$/.test(file));
      if (first) await openFile(first);
    } else { $('#editor').classList.add('hidden'); $('#media-preview').classList.add('hidden'); $('#empty-editor').classList.remove('hidden'); $('#save-state').textContent = ''; $('#language-label').textContent = 'Text'; $('#cursor-position').textContent = ''; $('#status-help').textContent = '⌘⌥M to comment'; }
  } catch (error) { notice(error.message, 'error'); }
}
window.addEventListener('beforeunload', event => {
  if (resultFailed || state.tabs.some(t => t.draftFailed && (t.writing || t.model?.getValue() !== t.savedContent))) {
    event.preventDefault(); event.returnValue = true;
  }
  const tab = activeTab();
  if (tab) { tab.position = editor.getPosition(); persistTabs(); }
});
let workspacePollActive = false;
let workspacePollDone = Promise.resolve();
async function pollAfterMutation() {
  if (workspacePollActive) await workspacePollDone;
  await pollWorkspace();
}
async function pollWorkspace() {
  if (recovery.open) return;
  if (workspacePollActive) return workspacePollDone;
  workspacePollActive = true;
  let finishPoll;
  workspacePollDone = new Promise(resolve => { finishPoll = resolve; });
  try {
    const projectId = state.project;
    const data = await api(`/api/tree?project=${encodeURIComponent(projectId)}`);
    if (projectId !== state.project || recovery.open) return;
    const treeChanged = JSON.stringify(data.tree) !== JSON.stringify(state.tree);
    const branchChanged = data.branch !== state.branch;
    const changedBefore = state.pending.map(event => event.path).join('\0');
    const previousPaths = new Set();
    const visit = (nodes, paths) => { for (const item of nodes) item.type === 'directory' ? visit(item.children || [], paths) : paths.add(item.path); };
    if (treeChanged) visit(state.tree, previousPaths);
    state.tree = data.tree; state.branch = data.branch;
    if (treeChanged) {
      const available = new Set();
      visit(state.tree, available);
      const removed = state.tabs.filter(tab => previousPaths.has(tab.path) && !available.has(tab.path));
      for (const tab of removed) {
        tab.removalVersion = (tab.removalVersion || 0) + 1;
        if (tab.model?.getValue() !== tab.savedContent) {
          if (!tab.conflict) notice(`${tab.path} was removed on disk. Your unsaved text is still open.`, 'error');
          tab.conflict = true;
          if (tab.path === state.file) { state.conflict = true; $('#save-state').textContent = 'Conflict'; }
          continue;
        }
        if (tab.path === state.file) {
          clearTimeout(state.saveTimer); state.openRequestId++;
          editor.setModel(null); state.file = ''; state.hash = ''; state.savedContent = ''; state.conflict = false; state.anchor = null; state.activeThread = null;
          state.lineTarget = null; state.reviewDiff = null; state.reviewDiffKey = ''; state.reviewRequestId++;
          renderReviewDecorations();
          notice(`${tab.path} was removed on disk.`, 'info');
        }
        tab.model?.dispose(); state.tabs.splice(state.tabs.indexOf(tab), 1);
      }
      if (removed.length) { persistTabs(); renderTabs(); updateUrl(); }
    }
    try { await refreshSide(false); } catch { /* Tree changes still need to reach Explorer when side data is unavailable. */ }
    if (projectId !== state.project) return;
    if (treeChanged || branchChanged || changedBefore !== state.pending.map(event => event.path).join('\0')) renderTree();
    if (!state.file && treeChanged) {
      const next = state.tabs[0];
      if (next) await openFile(next.path);
      else { $('#editor').classList.add('hidden'); $('#media-preview').classList.add('hidden'); $('#empty-editor').classList.remove('hidden'); $('#save-state').textContent = ''; $('#language-label').textContent = 'Text'; $('#cursor-position').textContent = ''; $('#status-help').textContent = '⌘⌥M to comment'; renderPanel(); }
    }
    const tab = activeTab(), model = editor.getModel();
    if (tab?.media && isImageFile(tab.path)) {
      const media = await api(`/api/media/info?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(tab.path)}`).catch(error => ({ error: error.message }));
      if (projectId === state.project && activeTab() === tab && (media.mime
        ? !tab.media.mime || media.modifiedAt !== tab.media.modifiedAt || media.size !== tab.media.size
        : tab.media.error !== media.error)) {
        tab.media = { ...media, zoom: tab.media.zoom }; renderMediaPreview(tab);
      }
      return;
    }
    if (!tab?.model || tab.writing || tab.model !== model || model.getValue() !== tab.savedContent) return;
    const requestedHash = tab.hash, requestedContent = tab.savedContent;
    const file = await api(`/api/file?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(tab.path)}`);
    if (projectId !== state.project || activeTab() !== tab || editor.getModel() !== model
      || tab.writing || recovery.open || tab.hash !== requestedHash || tab.savedContent !== requestedContent || model.getValue() !== requestedContent) return;
    if (file.hash === requestedHash) return;
    state.loading = true;
    try { model.setValue(file.content); } finally { state.loading = false; }
    state.hash = file.hash; state.savedContent = file.content; state.conflict = false;
    tab.hash = file.hash; tab.savedContent = file.content; tab.conflict = false;
    $('#save-state').textContent = 'Updated on disk'; renderTabs(); await refreshSide();
  } catch {} finally { workspacePollActive = false; finishPoll(); }
}
async function init() {
  try {
    if (window.innerWidth < 900) hidePanel();
    state.projects = (await api('/api/projects')).projects;
    if (!state.projects.some(p => p.id === state.project)) { state.project = state.projects[0]?.id; folderStates = readFolderStates(); }
    state.reviewedId = '';
    renderProjects(); await loadProject();
    const linked = state.threads.find(t => t.id === qs.get('thread'));
    if (linked) await openThread(linked);
    setInterval(pollWorkspace, 3000);
  } catch (error) { notice(error.message, 'error'); }
}
init();
