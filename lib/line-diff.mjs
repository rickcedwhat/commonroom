export function lineDiff(before, after) {
  if (before === after) return [];
  const oldLines = before === '' ? [] : before.split('\n'), newLines = after === '' ? [] : after.split('\n');
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let oldEnd = oldLines.length, newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd--; newEnd--; }
  const a = oldLines.slice(prefix, oldEnd), b = newLines.slice(prefix, newEnd);
  const hunks = [];
  const addHunk = (oldStart, newStart, removed, added) => {
    if (removed.length || added.length) hunks.push({ oldStart, oldLines: removed.length, newStart, newLines: added.length, removed });
  };
  if (a.length * b.length > 2_000_000) {
    addHunk(prefix + 1, prefix + 1, a, b);
    return hunks;
  }
  const width = b.length + 1;
  const scores = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      scores[i * width + j] = a[i] === b[j] ? 1 + scores[(i + 1) * width + j + 1] : Math.max(scores[(i + 1) * width + j], scores[i * width + j + 1]);
    }
  }
  let i = 0, j = 0, startOld = null, startNew = null, removed = [], added = [];
  const flush = () => { if (startOld !== null) addHunk(prefix + startOld + 1, prefix + startNew + 1, removed, added); startOld = startNew = null; removed = []; added = []; };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { flush(); i++; j++; continue; }
    if (startOld === null) { startOld = i; startNew = j; }
    if (j < b.length && (i === a.length || scores[i * width + j + 1] >= scores[(i + 1) * width + j])) added.push(b[j++]);
    else removed.push(a[i++]);
  }
  flush();
  return hunks;
}
