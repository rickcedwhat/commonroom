export function folderChain(path) {
  const parts = path.split('/');
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

// Leave room for the filename and keep the closest parent visible longest.
export function visibleParents(widths, budget, overflowWidth) {
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (total <= budget) return 0;
  let remaining = budget - overflowWidth;
  for (let i = widths.length - 1; i >= 0; i--) {
    remaining -= widths[i];
    if (remaining < 0) return i + 1;
  }
  return 0;
}
