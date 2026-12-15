const exact = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const units = [
  ['day', 86400000], ['hour', 3600000], ['minute', 60000], ['second', 1000],
].map(([unit, size]) => [size, new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'narrow' })]);

export function elapsed(value, now = Date.now()) {
  const age = now - Date.parse(value);
  if (!Number.isFinite(age)) return '';
  const [size, format] = units.find(([size]) => age >= size) || units.at(-1);
  return format.format(Math.max(0, Math.floor(age / size)));
}

export function timeParts(value, key = '') {
  const label = elapsed(value);
  if (!label) return null;
  const date = new Date(value);
  const full = exact.format(date);
  return { label, full, iso: date.toISOString(), id: key ? 'time-' + encodeURIComponent(key) : undefined };
}

export function timestamp(value, key = '') {
  const parts = timeParts(value, key);
  if (!parts) return '';
  const id = parts.id ? ` id="${parts.id}"` : '';
  return `<button class="time-stamp"${id} aria-label="${parts.full}"><time datetime="${parts.iso}">${parts.label}</time></button>`;
}

export function installTimes(panel) {
  const tip = document.createElement('div');
  tip.className = 'exact-time';
  tip.hidden = true;
  document.body.append(tip);
  let active;
  function hide() { tip.hidden = true; active = null; }
  function show(event) {
    const button = event.target.closest('.time-stamp');
    if (!button) return hide();
    active = button;
    tip.textContent = button.getAttribute('aria-label');
    tip.hidden = false;
    const box = button.getBoundingClientRect();
    tip.style.left = Math.max(4, Math.min(innerWidth - tip.offsetWidth - 4, box.right - tip.offsetWidth)) + 'px';
    tip.style.top = (box.bottom + tip.offsetHeight + 6 < innerHeight ? box.bottom + 4 : box.top - tip.offsetHeight - 4) + 'px';
  }
  for (const type of ['focusin', 'pointerover', 'click']) panel.addEventListener(type, show);
  panel.addEventListener('pointerleave', event => { if (event.pointerType !== 'touch') hide(); });
  panel.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  setInterval(() => {
    if (active && !active.isConnected) hide();
    for (const time of panel.querySelectorAll('.time-stamp time')) {
      const label = elapsed(time.dateTime);
      if (label !== time.textContent) time.textContent = label;
    }
  }, 1000);
}
