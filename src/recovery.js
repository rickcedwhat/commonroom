import { confirmAction } from './confirm.js';
import { mergePlan, mergeResult } from '../lib/merge.mjs';

export function recoveryDialog({ monaco, language, read, write, applied, discard, remember, forget, isCurrent }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'recovery';
  dialog.setAttribute('aria-labelledby', 'recovery-heading');
  dialog.innerHTML = `<header><h2 id="recovery-heading"></h2><button class="secondary-button" data-cancel>Cancel</button></header>
    <div role="status"></div><section></section><footer></footer>`;
  document.body.append(dialog);
  const title = dialog.querySelector('h2'), body = dialog.querySelector('section');
  const status = dialog.querySelector('[role=status]'), footer = dialog.querySelector('footer');
  const cancel = dialog.querySelector('[data-cancel]');
  let dispose, current, busy = false;
  function reset(heading, message = '') {
    dispose?.();
    dispose = null;
    title.textContent = heading;
    status.textContent = message;
    body.replaceChildren();
    footer.replaceChildren();
    body.scrollTop = 0;
    if (!dialog.open) dialog.showModal();
  }
  cancel.onclick = async () => {
    if (busy) return;
    const session = current;
    if (session?.edited) {
      const version = session.version;
      const accepted = await confirmAction({
        title: 'Discard merge edits?', path: session.item.path,
        detail: 'Your manual changes to the merge result will be lost. The original draft will stay available.',
        action: 'Discard merge edits', returnTo: cancel,
      });
      if (!accepted || !dialog.open || current !== session || busy) return;
      if (version !== session.version || !isCurrent(session.item)) {
        status.textContent = 'The merge or project changed. Check the result again.';
        return;
      }
      forget(session.item);
    }
    current = null;
    dialog.close();
  };
  dialog.oncancel = e => { e.preventDefault(); cancel.click(); };
  dialog.onclose = () => { if (!dialog.open) { dispose?.(); dispose = null; } };
  function button(parent, label, run, primary = false) {
    const el = document.createElement('button');
    el.textContent = label;
    el.className = primary ? 'primary-button' : 'secondary-button';
    el.onclick = async () => {
      if (busy) return;
      busy = cancel.disabled = el.disabled = true;
      try { await run(); }
      catch (error) { status.textContent = error.message; }
      finally {
        busy = cancel.disabled = el.disabled = false;
        if (dialog.open && el.isConnected && !dialog.contains(document.activeElement)) el.focus();
      }
    };
    parent.append(el);
    return el;
  }
  function block(parent, heading, text) {
    const label = document.createElement('strong'), pre = document.createElement('pre');
    label.textContent = heading;
    pre.textContent = text;
    parent.append(label, pre);
  }
  function download(path, content) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
    link.download = path.split('/').at(-1);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  function list(items) {
    current = null;
    reset('Recover unsaved drafts', 'Review each draft before saving. Cancel keeps it for later.');
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'draft-row';
      const name = document.createElement('span');
      name.textContent = item.path + (item.merge ? ' · Edited merge' : '') + ' · ' + new Date(item.time).toLocaleString();
      row.append(name);
      const remove = button(row, 'Discard', async () => {
        const accepted = await confirmAction({
          title: 'Discard draft?', path: item.path,
          detail: 'This permanently removes the saved draft. The file on disk stays unchanged.',
          action: 'Discard draft', returnTo: remove,
        });
        if (!accepted || !dialog.open || !row.isConnected || !isCurrent(item)) return;
        discard(item);
        row.remove();
        if (!body.children.length) dialog.close();
        else body.querySelector('button')?.focus();
      });
      button(row, 'Restore & compare', () => compare(item), true);
      body.append(row);
    }
  }
  function compare(item) {
    // A fresh identity also invalidates an older read of the same file.
    current = { item, edited: false, version: 0 };
    return load(current, item.base, item.content, false);
  }
  async function load(session, base, mine, retry) {
    const { item } = session;
    let disk;
    try { disk = await read(item); }
    catch (error) {
      if (session !== current) return;
      if (error.status !== 404) throw error;
      reset(item.path, 'File missing on disk. Download a copy to keep your changes.');
      block(body, 'Your draft', mine);
      button(footer, 'Download copy', () => download(item.path, mine), true);
      return;
    }
    if (session !== current) return;
    const plan = mergePlan(base, mine, disk.content, { pendingSave: !retry && item.pendingSave });
    const conflicts = plan.filter(part => !Array.isArray(part));
    const warning = retry ? 'Disk changed again. Your edits were carried forward. ' : '';
    if (!conflicts.length) return preview(session, disk, mergeResult(plan), warning + 'Check the combined changes before saving.');
    reset(item.path, warning + 'Choose a starting version for each conflict. You can edit the result next.');
    const next = button(footer, 'Edit result', () => preview(session, disk, mergeResult(plan), warning), true);
    next.disabled = true;
    for (const part of conflicts) {
      const card = document.createElement('article');
      block(card, 'Original · line ' + (part.start + 1), part.base.join('\n') || '(empty)');
      const choices = document.createElement('div');
      choices.className = 'merge-choices';
      for (const side of ['mine', 'disk']) {
        const pane = document.createElement('div');
        block(pane, side === 'mine' ? 'Your draft' : 'On disk', part[side].length ? part[side].join('\n') : '(deleted)');
        const pick = button(pane, side === 'mine' ? 'Use mine' : 'Use disk', () => {
          part.choice = side;
          for (const choice of choices.querySelectorAll('button')) choice.setAttribute('aria-pressed', String(choice === pick));
          next.disabled = conflicts.some(c => !c.choice);
        });
        pick.setAttribute('aria-pressed', 'false');
        choices.append(pane);
      }
      card.append(choices);
      body.append(card);
    }
  }
  function preview(session, disk, content, warning) {
    if (session !== current) return;
    const { item } = session;
    reset(item.path, warning + ' On disk → Editable result');
    const host = document.createElement('div');
    host.className = 'merge-editor';
    body.append(host);
    const diff = monaco.editor.createDiffEditor(host, { automaticLayout: true, minimap: { enabled: false }, originalEditable: false, scrollBeyondLastLine: false });
    const original = monaco.editor.createModel(disk.content, language(item.path));
    const modified = monaco.editor.createModel(content, language(item.path));
    diff.setModel({ original, modified });
    modified.onDidChangeContent(() => {
      if (session !== current) return;
      session.edited = true;
      session.version++;
      if (!remember(item, disk, modified.getValue())) status.textContent = 'Cannot back up this result. Save or download a copy before leaving.';
    });
    dispose = () => { diff.dispose(); original.dispose(); modified.dispose(); };
    button(footer, 'Download copy', () => download(item.path, modified.getValue()));
    button(footer, 'Save result', async () => {
      if (session !== current) return;
      const result = modified.getValue();
      diff.updateOptions({ readOnly: true });
      try {
        const saved = await write(item, result, disk.hash);
        if (session !== current) return;
        if (session.edited) forget(item);
        current = null;
        dialog.close();
        await applied(item, result, saved.hash);
      } catch (error) {
        if (error.status !== 409 && error.status !== 404) throw error;
        if (session === current) await load(session, disk.content, result, true);
      } finally { if (!modified.isDisposed()) diff.updateOptions({ readOnly: false }); }
    }, true);
  }
  return { list, compare, get open() { return dialog.open; } };
}
