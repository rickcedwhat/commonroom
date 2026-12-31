import { ignoredPaths } from './git-ignore.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isUtf8 } from 'node:buffer';
import { historicalFile } from './history.mjs';
import { lineDiff } from './line-diff.mjs';

const run = promisify(execFile);
export async function git(directory, args) {
  const { stdout } = await run('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
    cwd: directory, timeout: 6000, encoding: 'buffer', maxBuffer: args[0] === 'cat-file' ? 1_000_000 : 4_000_000,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (!isUtf8(stdout) || (args[0] === 'cat-file' && stdout.includes(0))) throw Error('Unsupported blob');
  return stdout.toString();
}

export async function choices(directory, sessions, events) {
  const ids = new Set(events.filter(e => e.kind === 'edit' && e.source === 'agent').map(e => e.sessionId));
  const options = { sessions: sessions.filter(s => ids.has(s.id)).reverse().map(({ id, agent, startedAt, summary }) =>
    ({ id, label: agent + ' · ' + (summary || id.slice(0, 8)), startedAt })) };
  try {
    const refs = await git(directory, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']);
    const log = await git(directory, ['log', '--no-show-signature', '--all', '-100', '--format=%H%x09%P%x09%s']);
    return { ...options, branches: refs.split('\n').filter(ref => ref && !ref.endsWith('/HEAD')).map(id => ({
        id, label: id.replace(/^refs\/(heads|remotes)\//, '') + (id.startsWith('refs/heads/') ? ' · local' : ' · remote-tracking'),
      })),
      commits: log.split('\n').filter(Boolean).map(row => {
        const [id, parents, ...title] = row.split('\t');
        return { id, parents: parents.split(' ').filter(Boolean), label: id.slice(0, 8) + ' · ' + title.join(' ') };
      }) };
  } catch { return options; }
}

function lines(text) {
  return text ? text.split('\n').length - Number(text.endsWith('\n')) : 0;
}

function describe(file) {
  if (file.reason) return file;
  if (file.before === undefined || file.after === undefined)
    return { ...file, before: undefined, after: undefined, reason: 'Text unavailable. A revision expired or could not be captured.' };
  if (file.added === undefined) {
    // Count actual lines, including a change to the final newline.
    const normalize = text => text.replaceAll('\n', '\0\n').replace(/\n$/, '');
    const hunks = lineDiff(normalize(file.before), normalize(file.after));
    if (hunks) {
      file.added = hunks.reduce((sum, h) => sum + h.newLines, 0);
      file.removed = hunks.reduce((sum, h) => sum + h.oldLines, 0);
    }
  }
  return file;
}

export function activityComparison(state, events, mode, id) {
  const ids = new Set(id.split(','));
  const edits = events.filter(e => e.kind === 'edit' && (mode === 'session'
    ? e.source === 'agent' && e.sessionId === id : ids.has(e.id)));
  if (!edits.length) throw Error('Edit unavailable');
  let budget = 16 * 1024 * 1024;
  const files = edits.map(edit => {
    const file = historicalFile(state, edit);
    if (budget <= 0 && !file.reason) {
      return { ...file, before: undefined, after: undefined, reason: 'Preview limit reached. Open this edit separately.' };
    }
    budget -= Buffer.byteLength(file.before || '') + Buffer.byteLength(file.after || '');
    return describe(file);
  });
  return { from: 'Before each edit', to: 'After each edit', files };
}

// --raw and --numstat emit two lists in the same order. With -z a rename
// consumes two path fields in each list, even for names with tabs or newlines.
function tracked(output) {
  const tokens = output.split('\0'), files = [];
  let i = 0;
  while (tokens[i]?.startsWith(':')) {
    const [oldMode, newMode, oldId, newId, status] = tokens[i++].slice(1).split(' ');
    const previousPath = status.startsWith('R') ? tokens[i++] : undefined;
    const path = tokens[i++];
    const change = ({ A: 'create', D: 'delete', R: 'rename', M: 'edit', T: 'type change', U: 'conflict' })[status[0]] || status;
    files.push({ path, previousPath, change, oldId, newId,
      unsupported: ![oldMode, newMode].every(mode => /^(100|000)/.test(mode)) || status === 'U' });
  }
  for (const file of files) {
    const [added, removed] = tokens[i++].split('\t');
    if (file.previousPath) i += 2;
    if (added !== '-') Object.assign(file, { added: Number(added), removed: Number(removed) });
  }
  return files;
}

export async function gitComparison(directory, mode, id, parent, excluded, readCurrent) {
  const workspace = mode === 'branch';
  const flags = ['--raw', '--numstat', '-z', '--no-abbrev', '--relative', '--find-renames', '--no-ext-diff', '--no-textconv'];
  let from, to, args;
  if (workspace) {
    if (!/^refs\/(heads|remotes)\//.test(id)) throw Error('Invalid branch');
    const ref = id;
    await git(directory, ['check-ref-format', ref]);
    const sha = (await git(directory, ['rev-parse', '--verify', '--end-of-options', ref])).trim();
    from = ref.replace(/^refs\/(heads|remotes)\//, '') + ' · ' + sha.slice(0, 8);
    to = 'Working tree';
    args = ['diff', ...flags, sha];
  } else {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) throw Error('Invalid commit');
    const parents = (await git(directory, ['show', '--no-show-signature', '-s', '--format=%P', id, '--'])).trim().split(' ').filter(Boolean);
    if (!parents.length && (await git(directory, ['rev-parse', '--is-shallow-repository'])).trim() === 'true') {
      const headers = (await git(directory, ['cat-file', 'commit', id])).split('\n\n')[0];
      if (/^parent /m.test(headers)) throw Error('Missing parent');
    }
    if (parents.length && !parents.includes(parent)) throw Error('Invalid parent');
    from = parents.length ? 'Parent ' + (parents.indexOf(parent) + 1) + ' · ' + parent.slice(0, 8) : 'Empty tree';
    to = id.slice(0, 8);
    args = parents.length ? ['diff', ...flags, parent, id] : ['diff-tree', '--root', '--no-commit-id', '-r', ...flags, id];
  }
  const entries = tracked(await git(directory, [...args, '--', '.']));
  if (workspace) {
    const untracked = await git(directory, ['ls-files', '-z', '--others', '--exclude-standard', '--', '.']);
    const deletions = new Map(entries.filter(e => e.change === 'delete').map(e => [e.path, e]));
    for (const path of untracked.split('\0').filter(Boolean)) {
      const deleted = deletions.get(path);
      if (!deleted) entries.push({ path, change: 'untracked' });
      else {
        // A staged removal and an untracked replacement are one working-tree edit.
        deleted.change = 'edit';
        deleted.replaced = true;
        delete deleted.added;
        delete deleted.removed;
      }
    }
  }
  const hidden = await ignoredPaths(directory, entries.flatMap(e => [e.path, e.previousPath].filter(Boolean)), { strict: true });
  const files = [];
  let budget = 12_000_000;
  const blob = hash => git(directory, ['cat-file', 'blob', hash]);
  for (const { oldId, newId, unsupported, replaced, ...file } of entries) {
    if ([file.path, file.previousPath].some(p => hidden.has(p) || (p && p.split(/[\\/]/).some(part => excluded.has(part))))) continue;
    file.actor = 'Unknown · Git';
    file.currentPath = file.path;
    if (unsupported || (!replaced && file.added === undefined && file.change !== 'untracked')) file.reason = 'Binary, conflicted or non-regular file.';
    else if (budget <= 0 || files.length >= 200) file.reason = 'Preview limit reached for this comparison.';
    else {
      try {
        const before = oldId && file.change !== 'create' ? await blob(oldId) : '';
        const after = file.change === 'delete' ? '' : workspace ? await readCurrent(file.path) : await blob(newId);
        if (typeof after !== 'string') throw Error('Unavailable');
        budget -= Buffer.byteLength(before) + Buffer.byteLength(after);
        if (file.change === 'untracked') Object.assign(file, { added: lines(after), removed: 0 });
        if (replaced && before === after) continue;
        Object.assign(file, { before, after });
        if (replaced) describe(file);
      } catch { file.reason = 'Text unavailable, binary or over 1 MB.'; }
    }
    files.push(file);
  }
  return { from, to, files };
}
