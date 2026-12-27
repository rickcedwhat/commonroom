// Lower ranks win. Exact basenames precede partial names and folder matches.
function rank(path, needle) {
  const full = path.toLowerCase(), name = full.split('/').at(-1);
  if (full === needle || name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  if (name.includes(needle)) return 2;
  if (full.includes(needle)) return 3;
  for (const [text, score] of [[name, 4], [full, 5]]) {
    let i = -1;
    for (const letter of needle) if ((i = text.indexOf(letter, i + 1)) < 0) break;
    if (i >= 0) return score;
  }
  return Infinity;
}

function* paths(nodes) {
  for (const node of nodes) {
    if (node.children) yield* paths(node.children);
    else yield node.path;
  }
}

export async function searchProject(tree, mode, query, read, cancelled = () => false) {
  const files = mode === 'files';
  const limit = files ? 50 : 200;
  const needle = query.toLowerCase();
  const candidates = files ? Array.from(paths(tree), path => ({ path, score: rank(path, needle) }))
    .filter(item => Number.isFinite(item.score))
    .sort((a,b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .map(item => item.path) : paths(tree);
  const results = [];
  const partial = () => ({ results, truncated: true });
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  let scanned = 0, size = 0;
  for (const path of candidates) {
    if (cancelled() || ++scanned > 5000 || size >= 32_000_000) return partial();
    const text = await read(path);
    if (text == null) continue;
    size += text.length;
    if (files) {
      if (results.length === limit) return partial();
      results.push({ path });
      continue;
    }
    if (!query) break;
    let line = 1, offset = 0, base = 0, end = -1;
    for (const match of text.matchAll(pattern)) {
      if (results.length === limit) return partial();
      const start = match.index, after = start + match[0].length;
      while (offset < start) {
        const c = text[offset++];
        if (c === '\r' || c === '\n') {
          if (c === '\r' && text[offset] === '\n') offset++;
          base = offset;
          line++;
        }
      }
      if (end < start) {
        end = after;
        while (end < text.length && text[end] !== '\r' && text[end] !== '\n') end++;
      }
      results.push({ path, line, column: start - base + 1, match: match[0],
        before: (start - base > 42 ? '…' : '') + text.slice(Math.max(base, start - 42), start).trimStart(),
        after: text.slice(after, Math.min(end, after + 65)) + (end - after > 65 ? '…' : '') });
    }
  }
  return { results, truncated: false };
}
