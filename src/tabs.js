// Count suffixes within each filename group. A leading dot distinguishes
// a project-root path from a longer path ending in the same directories.
export function tabParents(tabs) {
  const counts = new Map();
  const suffixes = tabs.map(({ path }) => {
    const parts = path.split('/');
    const names = [];
    let suffix = parts.pop();
    while (true) {
      counts.set(suffix, (counts.get(suffix) || 0) + 1);
      names.push(suffix);
      if (!parts.length) break;
      suffix = parts.pop() + '/' + suffix;
    }
    return names;
  });
  return suffixes.map(names => {
    const unique = names.find(name => counts.get(name) === 1);
    if (unique === names[0]) return '';
    const path = unique || './' + names.at(-1);
    return path.slice(0, path.lastIndexOf('/'));
  });
}

export function canBulkClose(tab) {
  return !tab.pinned && !tab.writing && !tab.conflict && !tab.loadPromise &&
    (!tab.model || tab.model.getValue() === tab.savedContent);
}

export function bulkTargets(tabs, target, mode) {
  const index = tabs.indexOf(target);
  if (index < 0) return [];
  return tabs.filter((tab, i) => (mode === 'all' || (tab !== target && (mode !== 'right' || i > index))) &&
    canBulkClose(tab));
}

export function revealActiveTab(strip, { preferFocus = true } = {}) {
  const focused = preferFocus && strip.querySelector(':focus')?.closest('.file-tab');
  const tab = focused || strip.querySelector('.file-tab.active');
  if (!tab) return;
  const region = tab.parentElement;
  const offset = tab.offsetLeft - region.scrollLeft;
  if (offset < 0 || tab.offsetWidth > region.clientWidth) region.scrollLeft = tab.offsetLeft;
  else if (offset + tab.offsetWidth > region.clientWidth) region.scrollLeft += offset + tab.offsetWidth - region.clientWidth;
}

export function installTabNavigation(strip, close) {
  strip.addEventListener('mousedown', event => {
    if (event.button === 1 && event.target.closest('.file-tab')) event.preventDefault();
  });
  strip.addEventListener('auxclick', event => {
    if (event.button !== 1) return;
    const button = event.target.closest('.file-tab')?.querySelector('[data-tab]');
    if (!button) return;
    event.preventDefault();
    close(button.dataset.tab);
  });
  const resize = new ResizeObserver(() => revealActiveTab(strip));
  for (const region of strip.querySelectorAll('.tab-region')) resize.observe(region);
  strip.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.target.matches('[data-tab]')) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...strip.querySelectorAll('[data-tab]')];
    const next = buttons.indexOf(event.target) + (event.key === 'ArrowLeft' ? -1 : 1);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (next + buttons.length) % buttons.length;
    buttons[index].focus({ preventScroll: true });
    revealActiveTab(strip);
  });
}
