import { randomUUID } from 'node:crypto';
import { digest } from './core.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function notesFor(state, project) {
  return Object.hasOwn(state.contexts, project) ? state.contexts[project] : [];
}

function version(note) {
  return note.revision || digest(JSON.stringify(note));
}

// Public guidance never embeds superseded text or previous versions.
function currentVersion(stored) {
  const { history, checkout, ...note } = stored;
  return { ...note, status: note.status || 'active', revision: version(stored) };
}

export function readContext(state, project, history = false) {
  const notes = notesFor(state, project.id).filter(note => !note.checkout || note.checkout === project.checkout);
  if (history) return { notes: notes.map(note => ({ ...currentVersion(note), history: note.history || [] })) };
  return {
    notes: notes.filter(note => !note.status || note.status === 'active').map(currentVersion),
    historyRevision: digest(JSON.stringify(notes.map(version))),
  };
}

export function changeContext(state, project, data, id, action = 'create') {
  const notes = notesFor(state, project.id);
  const session = data.sessionId && state.sessions.find(s => s.id === data.sessionId && !s.endedAt
    && s.projectId === project.id && s.checkout === project.checkout);
  if (data.sessionId != null && !session) fail(403, 'Active agent session required for this project.');
  const author = session?.agent || 'Cedrick', chatId = session?.chatId || null;
  const now = new Date().toISOString();
  const target = id && notes.find(note => note.id === id && (!note.checkout || note.checkout === project.checkout));
  if (action !== 'create') {
    if (!target) fail(404, 'Context note not found in this project.');
    if (typeof data.revision !== 'string' || !data.revision) fail(400, 'Note revision required.');
    if (data.revision !== version(target) || (target.status && target.status !== 'active'))
      fail(409, 'This note changed. Review the latest version before continuing.');
  }
  if (action !== 'archive') {
    if (typeof data.title !== 'string' || !data.title.trim() || data.title.length > 160 ||
        typeof data.text !== 'string' || !data.text.trim() || data.text.length > 5000)
      fail(400, 'Enter a title (up to 160 characters) and text (up to 5,000 characters).');
  }
  const content = action === 'archive' ? {} : { title: data.title.trim(), text: data.text.trim() };
  let note = target;
  if (action === 'create' || action === 'supersede') {
    note = { id: randomUUID(), checkout: project.checkout, ...content, author, chatId, createdAt: now, status: 'active', revision: randomUUID() };
    if (target) note.supersedes = target.id;
    notes.push(note);
    if (!Object.hasOwn(state.contexts, project.id)) state.contexts = { ...state.contexts, [project.id]: notes };
  }
  if (target) {
    if (action === 'edit') {
      const previous = currentVersion(target);
      (target.history ||= []).push(previous);
      Object.assign(target, content, { editedBy: author, editedAt: now, editedChatId: chatId });
    } else {
      target.status = action === 'archive' ? 'archived' : 'superseded';
      Object.assign(target, { closedBy: author, closedAt: now, closedChatId: chatId });
      if (action === 'supersede') target.replacedBy = note.id;
    }
    target.checkout = project.checkout;
    target.revision = randomUUID();
  }
  state.events.push({ id: randomUUID(), kind: 'context', projectId: project.id, actor: author, createdAt: now,
    action, noteId: note.id });
  return { note: currentVersion(note) };
}
