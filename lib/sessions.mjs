import { digest } from './core.mjs';
import { ignoredPaths } from './git-ignore.mjs';

const minute = 60_000;

// A report is independent of edit attribution. Multiple agents can report the
// same path even when only one has a new revision to attribute.
export function reportFile(session, path, now = new Date().toISOString()) {
  session.lastReport = now;
  if (session.intent?.path === path) delete session.intent;
  session.files = [{ path, at: now }, ...(session.files || []).filter(file => file.path !== path)].slice(0, 20);
}

export async function projectSessions(project, sessions, now = Date.now()) {
  const open = sessions.filter(s => s.projectId === project.id && s.checkout === project.checkout && !s.endedAt);
  const rows = open.map(session => {
    const lastReport = session.lastReport || session.startedAt;
    const stale = now - Date.parse(lastReport) >= 30 * minute;
    const intent = session.intent && now - Date.parse(session.intent.at) < 5 * minute ? session.intent.path : null;
    return {
      key: digest(session.id), agent: session.agent, summary: typeof session.summary === 'string' ? session.summary : '',
      startedAt: session.startedAt, lastReport, stale, intent, files: session.files || [],
    };
  });
  const paths = rows.flatMap(row => [...row.files.map(file => file.path), row.intent].filter(Boolean));
  const hidden = new Set(), failed = new Set();
  await sessionExclusions(project.directory, [...new Set(paths)], hidden, failed);
  const excluded = path => hidden.has(path) || failed.has(path);
  return rows.reverse().map(row => ({
    ...row, intent: excluded(row.intent) ? null : row.intent,
    pathsUnavailable: failed.has(row.intent) || row.files.some(file => failed.has(file.path)),
    files: row.files.filter(file => !excluded(file.path)),
  }));
}

// Activity retains the old and new names even when an older server didn't
// update session metadata. Replay only renames since the last handled one.
export function reconcileSessions(state, checkout) {
  const renames = new Map();
  for (const event of state.events) {
    if (event.changeType !== 'rename' || !event.checkout || !event.beforeHash || !event.afterHash) continue;
    if (checkout && checkout !== event.checkout) continue;
    if (!renames.has(event.checkout)) renames.set(event.checkout, []);
    renames.get(event.checkout).push(event);
  }
  for (const session of state.sessions) {
    if (!session.checkout || session.endedAt || (checkout && checkout !== session.checkout)) continue;
    const history = renames.get(session.checkout) || [];
    const start = session.lastRename ? history.findIndex(event => event.id === session.lastRename) + 1 : 0;
    const legacy = session.lastRename === undefined || (session.lastRename && !start);
    const pending = history.slice(start);
    function moved(file) {
      let path = normalizeReportPath(file.path);
      for (const event of pending) {
        if (legacy && Date.parse(event.createdAt) < Date.parse(file.at)) continue;
        const from = event.beforeHash;
        if (path === from || path.startsWith(from + '/')) path = event.afterHash + path.slice(from.length);
      }
      return { ...file, path };
    }
    if (session.intent) session.intent = moved(session.intent);
    const seen = new Set();
    session.files = (session.files || []).map(moved).filter(file => {
      if (seen.has(file.path)) return false;
      seen.add(file.path);
      return true;
    });
    session.lastRename = history.at(-1)?.id ?? null;
  }
}

export function normalizeReportPath(path) {
  // Leave traversal, empty segments and absolute paths for validPath to reject.
  return path.split('/').filter(part => part !== '.').join('/');
}

async function sessionExclusions(directory, paths, hidden, failed) {
  try {
    const ignored = await ignoredPaths(directory, paths, { strict: true, allowNonGit: true });
    for (const path of ignored) hidden.add(path);
  } catch {
    // Git rejects paths beyond a symlink. Isolate them without disclosing
    // unverified paths or suppressing reports from other agents.
    if (paths.length === 1) {
      failed.add(paths[0]);
      return;
    }
    const mid = Math.floor(paths.length / 2);
    await sessionExclusions(directory, paths.slice(0, mid), hidden, failed);
    await sessionExclusions(directory, paths.slice(mid), hidden, failed);
  }
}
