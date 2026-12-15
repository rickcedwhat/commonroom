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

export function installBreadcrumbs(nav, reveal) {
  const more = document.createElement('details');
  more.className = 'crumb-more';
  const toggle = document.createElement('summary');
  toggle.textContent = '…';
  toggle.setAttribute('aria-label', 'Show parent folders');
  const menu = document.createElement('div');
  menu.className = 'crumb-menu';
  more.append(toggle, menu);
  const name = document.createElement('span');
  name.setAttribute('aria-current', 'page');
  let current = '', buttons = [];

  function fit() {
    if (!current || !nav.clientWidth) return;
    const focused = document.activeElement;
    for (const button of buttons) button.hidden = false;
    const budget = nav.clientWidth - 20 - Math.min(name.scrollWidth, nav.clientWidth * 0.6);
    const hidden = visibleParents(buttons.map(b => b.offsetWidth), budget, 34);
    buttons.forEach((button, index) => {
      button.hidden = index < hidden;
      menu.children[index].hidden = index >= hidden;
    });
    more.hidden = hidden === 0;
    if (more.hidden) more.open = false;
    if (buttons.indexOf(focused) >= 0 && buttons.indexOf(focused) < hidden) toggle.focus();
    else if (focused === toggle && more.hidden) buttons[0]?.focus();
    else if (menu.contains(focused) && focused.hidden) {
      more.open = false;
      buttons.find(b => b.dataset.parent === focused.dataset.parent)?.focus();
    }
  }

  new ResizeObserver(fit).observe(nav);
  document.addEventListener('pointerdown', event => {
    if (!more.contains(event.target)) more.open = false;
  });
  more.addEventListener('focusout', event => {
    if (event.relatedTarget && !more.contains(event.relatedTarget)) more.open = false;
  });
  nav.addEventListener('keydown', event => {
    if (event.key === 'Escape' && more.open) {
      event.preventDefault();
      more.open = false;
      toggle.focus();
    }
  });
  nav.addEventListener('click', event => {
    const button = event.target.closest('[data-parent]');
    if (!button) return;
    more.open = false;
    reveal(button.dataset.parent);
  });
  return file => {
    if (file === current) return;
    current = file;
    nav.hidden = !file;
    nav.title = file;
    more.open = false;
    menu.replaceChildren();
    const paths = folderChain(file);
    name.textContent = paths.pop().split('/').pop();
    buttons = paths.map(path => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.parent = path;
      button.textContent = path.split('/').pop();
      button.title = path;
      button.setAttribute('aria-label', 'Reveal ' + path + ' in Explorer');
      const entry = button.cloneNode(true);
      entry.textContent = path;
      menu.append(entry);
      return button;
    });
    nav.replaceChildren(more, ...buttons, name);
    fit();
  };
}
