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
  const hidden = await ignoredPaths(project.directory, paths, { strict: true, allowNonGit: true })
    .catch(() => new Set(paths));
  return rows.reverse().map(row => ({
    ...row, intent: hidden.has(row.intent) ? null : row.intent,
    files: row.files.filter(file => !hidden.has(file.path)),
  }));
}
