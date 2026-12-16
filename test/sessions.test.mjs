import test from 'node:test';
import assert from 'node:assert/strict';
import { projectSessions, reportFile } from '../lib/sessions.mjs';

test('working intent expires before a stale session and a fresh report revives it', async () => {
  const project = { id: 'p', checkout: 'one', directory: process.cwd() };
  const startedAt = '2026-12-01T12:00:00Z';
  const session = { id: 'a', projectId: 'p', checkout: 'one', agent: 'Codex', startedAt,
    intent: { path: 'README.md', at: startedAt } };
  const rows = minutes => projectSessions(project, [session, { ...session, checkout: 'two' },
    { ...session, projectId: 'other' }, { ...session, endedAt: startedAt }], Date.parse(startedAt) + minutes * 60_000);
  assert.equal((await rows(1)).length, 1);
  assert.equal((await rows(1))[0].intent, 'README.md');
  assert.equal((await rows(5))[0].intent, null);
  assert.equal((await rows(29))[0].stale, false);
  assert.equal((await rows(30))[0].stale, true);
  for (let i = 0; i < 22; i++) reportFile(session, i + '.ts', '2026-12-01T12:31:00Z');
  reportFile(session, '4.ts', '2026-12-01T12:32:00Z');
  const [active] = await rows(33);
  assert.equal(active.stale, false);
  assert.equal(active.files[0].path, '4.ts');
  assert.equal(new Set(active.files.map(file => file.path)).size, 20);
  assert.equal(active.files.length, 20);
});
