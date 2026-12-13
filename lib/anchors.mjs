import { lineDiff } from './line-diff.mjs';

export function declarationLines(lines, name) {
  const matches = [];
  for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(/\b(?:function|class|const|let|interface|type)\s+([\w$]+)/g)) {
      if (match[1] === name) matches.push(index + 1);
    }
  }
  return matches;
}

export function makeAnchor(input, content, revision) {
  const lines = content.split('\n');
  const { kind, symbol } = input || {};
  let line = input?.line;
  if (!['line', 'range', 'symbol'].includes(kind)) return null;
  if (kind === 'symbol') {
    const matches = declarationLines(lines, symbol);
    if (matches.length !== 1) return null;
    line = matches[0];
  }
  const endLine = kind === 'range' ? input.endLine : line;
  if (!Number.isInteger(line) || !Number.isInteger(endLine) || line < 1 || endLine < line || endLine > lines.length) return null;
  return { kind, line, endLine, symbol: kind === 'symbol' ? symbol : null, revision, snippet: lines.slice(line - 1, endLine).join('\n'), uncertain: false };
}

// An unchanged endpoint may move across several independent edits.
function translate(line, hunks) {
  let offset = 0;
  for (const hunk of hunks) {
    if (hunk.oldStart > line) break;
    if (line < hunk.oldStart + hunk.oldLines) return null;
    offset += hunk.newLines - hunk.oldLines;
  }
  return line + offset;
}

// Match complete lines, including overlap, without comparing every repeated range.
function uniqueLine(text, target) {
  const needle = '\n' + target.join('\n') + '\n';
  const index = text.indexOf(needle);
  if (index < 0) return null;
  if (text.indexOf(needle, index + 1) >= 0) return -1; // More than one match
  let line = 1;
  for (let i = 0; i < index; i++) if (text[i] === '\n') line++;
  return line;
}

export function reanchor(state, projectId, path, previous, content, revision) {
  const threads = state.threads.filter(t => t.projectId === projectId && t.path === path);
  if (!threads.length) return;
  const before = previous?.content?.split('\n'), after = content.split('\n');
  const oldText = '\n' + previous?.content + '\n', newText = '\n' + content + '\n';
  let hunks;
  for (const { anchor } of threads) {
    let line, endLine;
    if (anchor.kind === 'symbol') {
      const matches = declarationLines(after, anchor.symbol);
      if (matches.length === 1) line = endLine = matches[0];
    } else if (before && !anchor.uncertain && (!anchor.revision || anchor.revision === previous.hash)) {
      const start = anchor.line, end = anchor.kind === 'range' ? anchor.endLine : start;
      const target = before.slice(start - 1, end);
      if (target.length && end <= before.length) {
        const match = uniqueLine(newText, target);
        if (match > 0 && uniqueLine(oldText, target) === start) {
          line = match;
          endLine = line + target.length - 1;
        } else if (match !== null) {
          // Duplicate text needs a unique match including neighboring lines.
          const left = start > 1 ? 1 : 0;
          const context = before.slice(start - 1 - left, end + 1);
          const candidate = uniqueLine(newText, context);
          if (candidate > 0 && uniqueLine(oldText, context) === start - left) {
            line = candidate + left;
            endLine = line + target.length - 1;
          }
        } else if (start < end) {
          if (hunks === undefined) hunks = lineDiff(previous.content, content);
          const distinct = index => uniqueLine(oldText, [before[index - 1]]) === index &&
            uniqueLine(newText, [before[index - 1]]) > 0;
          if (hunks && distinct(start) && distinct(end)) {
            line = translate(start, hunks);
            endLine = translate(end, hunks);
          }
        }
      }
    }
    anchor.uncertain = !line || !endLine;
    if (!anchor.uncertain) Object.assign(anchor, { line, endLine, revision });
  }
}
