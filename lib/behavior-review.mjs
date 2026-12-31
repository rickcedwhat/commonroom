import { createHash } from 'node:crypto';
import { git } from './comparisons.mjs';
import { ignoredPaths } from './git-ignore.mjs';
import { ignored } from './project-tree.mjs';

function requireData(condition) {
  if (!condition) throw Error('Incomplete comparison');
}

async function github(path) {
  const res = await fetch('https://api.github.com/repos/' + path, {
    redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Commonroom-review' },
  });
  requireData(res.ok);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    bytes += chunk.length;
    requireData(bytes <= 8_000_000);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function external(directory, input, get) {
  let url = input;
  if (/^#?[1-9]\d*$/.test(input)) {
    const origin = (await git(directory, ['config', '--get', 'remote.origin.url'])).trim();
    const match = /^(?:git@github\.com:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin);
    requireData(match);
    url = 'https://github.com/' + match[1] + '/pull/' + input.replace('#', '');
  }
  const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/.exec(url);
  requireData(match && !match[1].endsWith('/..') && !match[1].endsWith('/.'));
  const [, repo, number] = match;
  const pr = await get(repo + '/pulls/' + number);
  const base = pr.base.sha, head = pr.head.sha;
  requireData([base, head].every(id => /^[a-f0-9]{40}$/.test(id)) && pr.changed_files <= 300);
  const diff = await get(repo + '/compare/' + base + '...' + head);
  requireData(diff.files.length === pr.changed_files && diff.base_commit.sha === base);
  const files = diff.files.map(file => {
    const patch = file.patch || '';
    const lines = patch.split('\n');
    requireData(lines.filter(s => s.startsWith('+')).length === file.additions &&
      lines.filter(s => s.startsWith('-')).length === file.deletions);
    return { path: file.filename, patch, change: file.status + (file.previous_filename ? ' from ' + file.previous_filename : '') };
  });
  return { source: repo + '#' + number, base, head, mergeBase: diff.merge_base_commit.sha, files };
}

async function local(directory, base, head) {
  for (const id of [base, head]) {
    requireData(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id));
    requireData((await git(directory, ['rev-parse', '--verify', id + '^{commit}'])).trim() === id);
  }
  const args = ['diff', '--relative', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color',
    '--ignore-submodules=none', base, head];
  const paths = (await git(directory, [...args, '--name-only', '-z', '--', '.'])).split('\0').filter(Boolean);
  requireData(paths.length <= 100);
  const hidden = await ignoredPaths(directory, paths, { strict: true });
  const files = [];
  let bytes = 0;
  for (const path of paths) {
    requireData(!hidden.has(path) && !path.split(/[\\/]/).some(part => ignored.has(part)));
    const patch = await git(directory, [...args, '--', ':(literal)' + path]);
    bytes += Buffer.byteLength(patch);
    // A file replaced by a directory can match multiple paths.
    requireData(patch && bytes <= 8_000_000 && !patch.includes('\ndiff --git '));
    files.push({ path, patch, change: 'Git' });
  }
  return { source: 'Local', base, head, files };
}

const themes = [
  [/pendingPreview|previewTab|preview.{0,160}(?:read|save|edit|delay|fail)|(?:delay|fail|edit|save).{0,160}preview/i,
    'Can a late preview read replace a newer selection or discard edits?', 'Select → pending read → edit or switch → response → commit or discard'],
  [/authoriz|permission|sessionToken|authenticate/i, 'Does access still require the right permissions?'],
  [/writeFile|localStorage|database|persist|saveState/i, 'Can saved state be lost or overwritten?'],
  [/await |AbortController|requestId|\.then\(/, 'Can an older response win a race?'],
  [/export (type|interface)|\/api\//, 'Are existing callers still compatible?'],
];

export async function behaviorReview(directory, { base, head, pr }, get = github) {
  const { files, ...identity } = pr ? await external(directory, pr, get) : await local(directory, base, head);
  const hunks = [];
  let lineCount = 0;
  for (const { path, patch, change } of files) {
    const parts = patch.split(/^(?=@@ -\d+)/m);
    const metadata = parts[0].startsWith('@@ ') ? '' : parts.shift();
    const modes = metadata.match(/^(?:old|new) mode .+$/gm)?.join(' → ');
    for (const part of parts.length ? parts : ['']) {
      const test = /(^|[/.])(__tests__|tests?|spec|e2e)([/.]|$)/i.test(path);
      const lines = part.split('\n');
      lineCount += lines.length;
      requireData(lineCount <= 50000 && hunks.length < 2000);
      const changed = lines.filter(s => /^[+-]/.test(s)).join('\n');
      const removedCheck = test && /^-.*(?:expect\(|assert[.(])/m.test(changed) && !/^\+.*(?:expect\(|assert[.(])/m.test(changed);
      const theme = /\.md$/i.test(path) ? -1 : removedCheck ? -2 : themes.findIndex(([pattern]) => pattern.test(changed));
      hunks.push({ path, change: modes || change, test, theme, patch: part || metadata || 'No text patch (binary or metadata only).' });
    }
  }

  const groups = new Map();
  for (const [index, hunk] of hunks.entries()) {
    const key = hunk.theme === -1 ? 'single-' + index : hunk.theme;
    if (!groups.has(key)) groups.set(key, {
      question: hunk.theme === -2 ? 'Has test coverage weakened?' : themes[hunk.theme]?.[1] || hunk.path,
      flow: themes[hunk.theme]?.[2], ungrouped: hunk.theme === -1, indexes: [],
    });
    groups.get(key).indexes.push(index);
  }
  const rank = key => typeof key === 'number' ? key : 99;
  const units = [...groups].sort(([a], [b]) => rank(a) - rank(b)).map(([, unit]) => unit);
  const fingerprint = createHash('sha256').update(JSON.stringify({ identity, hunks, units })).digest('hex');
  return { ...identity, fingerprint, units, hunks };
}
