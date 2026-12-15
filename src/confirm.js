// Native modal stacking keeps recovery inert while a nested confirmation is open.
let active = false;

export async function confirmAction({ title, path, detail, quote, action, returnTo = document.activeElement }) {
  if (active) return false;
  active = true;
  const dialog = document.createElement('dialog');
  dialog.className = 'confirmation';
  dialog.setAttribute('aria-labelledby', 'confirmation-title');
  dialog.setAttribute('aria-describedby', 'confirmation-path confirmation-detail');
  dialog.innerHTML = `<h2 id="confirmation-title"></h2>
    <div id="confirmation-path"></div><blockquote hidden></blockquote><p id="confirmation-detail"></p>
    <footer><button class="secondary-button" autofocus>Cancel</button>
    <button class="danger-button"></button></footer>`;
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('div').textContent = path;
  dialog.querySelector('p').textContent = detail;
  if (quote) {
    const excerpt = dialog.querySelector('blockquote');
    excerpt.id = 'confirmation-quote';
    dialog.setAttribute('aria-describedby', 'confirmation-path confirmation-quote confirmation-detail');
    excerpt.hidden = false;
    excerpt.textContent = quote;
  }
  const accept = dialog.querySelector('.danger-button');
  accept.textContent = action;
  try {
    document.body.append(dialog);
    return await new Promise(resolve => {
      dialog.querySelector('button').onclick = () => dialog.close();
      accept.onclick = () => dialog.close('accept');
      dialog.onclose = () => resolve(dialog.returnValue === 'accept');
      dialog.showModal();
    });
  } finally {
    dialog.remove();
    active = false;
    const target = typeof returnTo === 'function' ? returnTo() : returnTo;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }
}
