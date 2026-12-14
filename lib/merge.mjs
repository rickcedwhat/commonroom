import { lineDiff } from './line-diff.mjs';

const lines = text => text === '' ? [] : text.split('\n');

// Compare both inputs in base coordinates. Insertions at the edge of a
// replacement are independent, but two insertions at the same point compete.
export function mergePlan(base, mine, disk, { pendingSave = false } = {}) {
  const original = lines(base);
  if (mine === disk || disk === base) return [lines(mine)];
  // Undo during autosave may intentionally restore the old base while
  // the earlier edit reaches disk. Let the reviewer choose either version.
  if (mine === base && pendingSave) return [{ base: original, mine: original, disk: lines(disk), start: 0 }];
  if (mine === base) return [lines(disk)];
  const changes = [];
  for (const [side, text] of Object.entries({ mine, disk })) {
    const hunks = lineDiff(base, text);
    if (!hunks) return [{ base: original, mine: lines(mine), disk: lines(disk), start: 0 }];
    const result = lines(text);
    for (const h of hunks) {
      const start = h.oldStart - 1;
      const added = result.slice(h.newStart - 1, h.newStart - 1 + h.newLines);
      if (h.oldLines === h.newLines) {
        // Adjacent replacements can have independent choices.
        added.forEach((line, i) => changes.push({ start: start + i, end: start + i + 1, side, added: [line] }));
      } else changes.push({ start, end: start + h.oldLines, side, added });
    }
  }
  changes.sort((a, b) => a.start - b.start || a.end - b.end);
  const parts = [];
  let cursor = 0;
  for (let i = 0; i < changes.length;) {
    const first = changes[i++];
    const { start } = first;
    let end = first.end;
    const group = [first];
    while (i < changes.length) {
      const next = changes[i];
      if (next.start >= end && !(end === start && next.start === start && next.end === start)) break;
      group.push(next);
      end = Math.max(end, next.end);
      i++;
    }
    parts.push(original.slice(cursor, start));
    const apply = side => {
      const out = [];
      let pos = start;
      for (const change of group) {
        if (change.side !== side) continue;
        for (const line of original.slice(pos, change.start)) out.push(line);
        for (const line of change.added) out.push(line);
        pos = change.end;
      }
      return out.concat(original.slice(pos, end));
    };
    if (group.length === 1) parts.push(first.added);
    else {
      const left = apply('mine'), right = apply('disk');
      parts.push(left.length === right.length && left.every((v, n) => v === right[n])
        ? left : { start, base: original.slice(start, end), mine: left, disk: right });
    }
    cursor = end;
  }
  parts.push(original.slice(cursor));
  return parts;
}

export function mergeResult(plan) {
  return plan.flatMap(part => {
    if (Array.isArray(part)) return part;
    if (!['mine', 'disk'].includes(part.choice)) throw new Error('Choose a version for every conflict.');
    return part[part.choice];
  }).join('\n');
}
