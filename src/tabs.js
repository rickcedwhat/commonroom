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

function canBulkClose(tab) {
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

export function installTabMenu(strip, { tabs, active, close, changed }) {
  const menu = document.createElement('div');
  menu.className = 'explorer-menu hidden';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'File tab actions');
  document.body.append(menu);
  let target;
  function focusTab(tab) {
    [...strip.querySelectorAll('[data-tab]')].find(el => el.dataset.tab === tab?.path)?.focus();
  }
  function dismiss(restore = false) {
    if (restore && target) focusTab(target);
    target = null;
    menu.classList.add('hidden');
  }
  function action(label, run, disabled = false) {
    const button = document.createElement('button');
    button.textContent = label;
    button.disabled = disabled;
    button.setAttribute('role', 'menuitem');
    button.onclick = async () => {
      const tab = target;
      dismiss();
      if (!tabs().includes(tab)) return;
      await run(tab);
      if (document.activeElement === document.body) focusTab(tabs().includes(tab) ? tab : active());
    };
    menu.append(button);
  }
  function show(event, keyboard) {
    const button = event.target.closest('.file-tab')?.querySelector('[data-tab]');
    if (!button) return;
    event.preventDefault();
    target = tabs().find(tab => tab.path === button.dataset.tab);
    if (!target) return;
    menu.replaceChildren();
    action(target.pinned ? 'Unpin' : 'Pin', tab => {
      tab.pinned = !tab.pinned;
      tabs().sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
      changed();
    });
    action('Close', tab => close(tab.path));
    for (const [mode, label] of [['others', 'Close Others'], ['right', 'Close to the Right'], ['all', 'Close All']]) {
      action(label, async tab => {
        const candidates = bulkTargets(tabs(), tab, mode);
        // Keep the active editor until last, including when the menu target closes.
        const selected = active();
        candidates.sort((a, b) => Number(a === selected) - Number(b === selected));
        for (const item of candidates) {
          if (tabs().includes(item) && canBulkClose(item)) await close(item.path);
        }
      }, !bulkTargets(tabs(), target, mode).length);
    }
    const hint = document.createElement('small');
    hint.className = 'tab-menu-hint';
    hint.textContent = 'Bulk close keeps pinned, unsaved, busy and conflicted tabs.';
    menu.append(hint);
    const rect = button.getBoundingClientRect();
    menu.classList.remove('hidden');
    menu.style.left = Math.max(0, Math.min(keyboard ? rect.left : event.clientX, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(0, Math.min(keyboard ? rect.bottom : event.clientY, innerHeight - menu.offsetHeight - 8)) + 'px';
    menu.firstElementChild.focus();
  }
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
  strip.addEventListener('contextmenu', event => show(event, false));
  strip.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) return show(event, true);
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !event.target.matches('[data-tab]')) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...strip.querySelectorAll('[data-tab]')];
    const next = buttons.indexOf(event.target) + (event.key === 'ArrowLeft' ? -1 : 1);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (next + buttons.length) % buttons.length;
    buttons[index].focus({ preventScroll: true });
    revealActiveTab(strip);
  });
  menu.onkeydown = event => {
    if (event.key === 'Escape') { dismiss(true); return; }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [...menu.querySelectorAll('button:enabled')];
    const i = items.indexOf(event.target) + (event.key === 'ArrowUp' ? -1 : 1);
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (i + items.length) % items.length].focus();
  };
  for (const type of ['pointerdown', 'focusin']) document.addEventListener(type, e => {
    if (target && !menu.contains(e.target)) dismiss();
  });
}
