export function bulkTargets(tabs, target, rightOnly) {
  const index = tabs.indexOf(target);
  if (index < 0) return [];
  return tabs.filter((tab, i) => tab !== target && (!rightOnly || i > index) &&
    !tab.pinned && !tab.writing && !tab.conflict && !tab.loadPromise &&
    (!tab.model || tab.model.getValue() === tab.savedContent));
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
    for (const right of [false, true]) {
      action(right ? 'Close to the Right' : 'Close Others', async tab => {
        const candidates = bulkTargets(tabs(), tab, right);
        // Close the active tab last so we only switch editors once.
        const selected = active();
        for (const item of [...candidates.filter(t => t !== selected), selected]) {
          if (candidates.includes(item) && bulkTargets(tabs(), tab, right).includes(item)) await close(item.path);
        }
      }, !bulkTargets(tabs(), target, right).length);
    }
    const rect = button.getBoundingClientRect();
    menu.classList.remove('hidden');
    menu.style.left = Math.max(0, Math.min(keyboard ? rect.left : event.clientX, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(0, Math.min(keyboard ? rect.bottom : event.clientY, innerHeight - menu.offsetHeight - 8)) + 'px';
    menu.firstElementChild.focus();
  }
  strip.addEventListener('contextmenu', event => show(event, false));
  strip.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) show(event, true);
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
