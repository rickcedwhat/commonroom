import fs from 'node:fs/promises';
import path from 'node:path';
import { ignoredPaths } from './git-ignore.mjs';

export const ignored = new Set(['.git', 'node_modules', 'dist', '.next', '.commonroom', '.commonroom-trash', 'coverage']);

async function tree(directory, signal, prefix = '') {
  signal?.throwIfAborted();
  const entries = await fs.readdir(directory, { withFileTypes: true });
  signal?.throwIfAborted();
  const result = [];
  for (const entry of entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))) {
    if (ignored.has(entry.name) || entry.isSymbolicLink()) continue;
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) result.push({ name: entry.name, path: relative, type: 'directory', children: await tree(path.join(directory, entry.name), signal, relative) });
    else if (entry.isFile() && !entry.name.endsWith('.lock')) result.push({ name: entry.name, path: relative, type: 'file' });
  }
  return result;
}
export async function projectTree(project, signal) {
  const nodes = await tree(project.directory, signal);
  const paths = [];
  const collect = items => { for (const item of items) { paths.push(item.path); if (item.children) collect(item.children); } };
  collect(nodes);
  signal?.throwIfAborted();
  const excluded = await ignoredPaths(project.directory, paths, { signal });
  signal?.throwIfAborted();
  const visible = items => items.filter(item => !excluded.has(item.path)).map(item => item.children ? { ...item, children: visible(item.children) } : item);
  return visible(nodes);
}
