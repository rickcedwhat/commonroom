import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { editor } from 'monaco-editor';
import type { ConfirmAction } from './workspace-feedback';
import { mergePlan, mergeResult } from '../lib/merge.mjs';

interface Draft {
  project: string;
  path: string;
  base: string;
  content: string;
  pendingSave?: boolean;
}
interface StoredDraft extends Draft { id: string; time: number; merge?: boolean }
interface Disk { content: string; hash: string }
interface Actions {
  monaco: typeof import('monaco-editor');
  language(path: string): string;
  confirmAction: ConfirmAction;
  read(item: Draft): Promise<Disk>;
  write(item: Draft, content: string, hash: string): Promise<{ hash: string }>;
  applied(item: Draft, content: string, hash: string): Promise<void>;
  reportError(message: string): void;
  remember(item: Draft, disk: Disk, content: string): boolean;
  forget(item: Draft): void;
  discard(item: StoredDraft): void;
  isCurrent(item: Draft): boolean;
}

type Side = 'mine' | 'disk';
type Conflict = { start: number; base: string[]; mine: string[]; disk: string[]; choice?: Side };
type Screen =
  | { kind: 'list'; items: StoredDraft[] }
  | { kind: 'missing'; item: Draft; content: string }
  | { kind: 'choose'; item: Draft; disk: Disk; plan: (string[] | Conflict)[]; warning: string }
  | { kind: 'preview'; item: Draft; disk: Disk; content: string; warning: string };

function statusOf(error: unknown) {
  return error && typeof error === 'object' && 'status' in error ? error.status : undefined;
}

async function load(actions: Actions, item: Draft, base = item.base, mine = item.content, retry = false): Promise<Screen> {
  let disk: Disk;
  try { disk = await actions.read(item); }
  catch (error) {
    if (statusOf(error) === 404) return { kind: 'missing', item, content: mine };
    throw error;
  }
  const plan = mergePlan(base, mine, disk.content, { pendingSave: !retry && !!item.pendingSave });
  const warning = retry ? 'Disk changed again. Your edits were carried forward. ' : '';
  if (plan.some(part => !Array.isArray(part))) return { kind: 'choose', item, disk, plan, warning };
  return { kind: 'preview', item, disk, content: mergeResult(plan), warning: warning + 'Check the combined changes before saving. ' };
}

function download(path: string, content: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
  link.download = path.split('/').at(-1)!;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function message(screen: Screen) {
  switch (screen.kind) {
    case 'list': return 'Review each draft before saving. Cancel keeps it for later.';
    case 'missing': return 'File missing on disk. Download a copy to keep your changes.';
    case 'choose': return screen.warning + 'Choose a starting version for each conflict. You can edit the result next.';
    case 'preview': return screen.warning + 'On disk → Editable result';
  }
}

type Diff = { editor: editor.IStandaloneDiffEditor; modified: editor.ITextModel };
type Props = { initial: Screen; actions: Actions; close(): void };

function Recovery({ initial, actions, close }: Props) {
  const [screen, setScreen] = useState(initial);
  const [error, report] = useState('');
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState(new Map<Conflict, Side>());
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const section = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const diff = useRef<Diff | null>(null);
  const version = useRef(0);
  const locked = useRef(false);
  const preview = screen.kind === 'preview' ? screen : null;

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  // Only a new comparison replaces Monaco. Status updates and nested
  // confirmations must leave the selection and undo stack intact.
  useLayoutEffect(() => {
    if (!preview) return;
    const { item, disk, content } = preview;
    const api = actions.monaco.editor;
    const language = actions.language(item.path);
    const instance = api.createDiffEditor(host.current!, {
      automaticLayout: true, minimap: { enabled: false }, originalEditable: false, scrollBeyondLastLine: false,
    });
    const original = api.createModel(disk.content, language);
    const modified = api.createModel(content, language);
    instance.setModel({ original, modified });
    instance.getModifiedEditor().focus();
    diff.current = { editor: instance, modified };
    const listener = modified.onDidChangeContent(() => {
      version.current++;
      if (!actions.remember(item, disk, modified.getValue()))
        report('Cannot back up this result. Save or download a copy before leaving.');
    });
    return () => {
      diff.current = null;
      listener.dispose();
      instance.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [actions, preview]);

  function show(next: Screen) {
    report('');
    setChoices(new Map());
    setScreen(next);
    if (section.current) section.current.scrollTop = 0;
  }

  async function run(task: () => Promise<void>, trigger: HTMLElement) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try { await task(); }
    catch (err) {
      const message = err instanceof Error ? err.message : 'Recovery failed.';
      if (dialog.current?.open) report(message);
      else actions.reportError(message);
    }
    finally {
      locked.current = false;
      if (dialog.current?.open) {
        flushSync(() => setBusy(false));
        if (!dialog.current?.contains(document.activeElement)) {
          const next = section.current?.querySelector<HTMLButtonElement>('.draft-row button, .merge-choices button');
          (trigger.isConnected ? trigger : next ?? cancel.current)?.focus();
        }
      }
    }
  }

  async function dismiss() {
    if (locked.current) return;
    if (screen.kind !== 'list' && version.current) {
      const before = version.current;
      const accepted = await actions.confirmAction({
        title: 'Discard merge edits?', path: screen.item.path,
        detail: 'Your manual changes to the merge result will be lost. The original draft will stay available.',
        action: 'Discard merge edits', returnTo: cancel.current,
      });
      if (!accepted || !dialog.current?.open || locked.current) return;
      if (before !== version.current || !actions.isCurrent(screen.item)) {
        report('The merge or project changed. Check the result again.');
        return;
      }
      actions.forget(screen.item);
    }
    close();
  }

  async function discard(item: StoredDraft, trigger: HTMLElement) {
    if (screen.kind !== 'list') return;
    const accepted = await actions.confirmAction({
      title: 'Discard draft?', path: item.path,
      detail: 'This permanently removes the saved draft. The file on disk stays unchanged.',
      action: 'Discard draft', returnTo: trigger,
    });
    if (!accepted || !dialog.current?.open || !actions.isCurrent(item)) return;
    actions.discard(item);
    const items = screen.items.filter(other => other !== item);
    if (!items.length) close();
    else setScreen({ kind: 'list', items });
  }

  async function save() {
    if (!preview || !diff.current) return;
    const { item, disk } = preview;
    const { editor, modified } = diff.current;
    const content = modified.getValue();
    editor.updateOptions({ readOnly: true });
    let saved: { hash: string };
    try {
      saved = await actions.write(item, content, disk.hash);
    } catch (err) {
      if (statusOf(err) !== 409 && statusOf(err) !== 404) throw err;
      if (dialog.current?.open) show(await load(actions, item, disk.content, content, true));
      return;
    } finally {
      if (!modified.isDisposed()) editor.updateOptions({ readOnly: false });
    }
    if (!dialog.current?.open) return;
    if (version.current) actions.forget(item);
    close();
    await actions.applied(item, content, saved.hash);
  }

  const conflicts = screen.kind === 'choose' ? screen.plan.filter((part): part is Conflict => !Array.isArray(part)) : [];
  return <dialog ref={dialog} className="recovery" aria-labelledby="recovery-heading"
    onCancel={event => { event.preventDefault(); void dismiss(); }}>
    <header>
      <h2 id="recovery-heading">{screen.kind === 'list' ? 'Recover unsaved drafts' : screen.item.path}</h2>
      <button ref={cancel} className="secondary-button" data-cancel disabled={busy} onClick={dismiss}>Cancel</button>
    </header>
    <div role="status">{error || message(screen)}</div>
    <section ref={section}>
      {screen.kind === 'list' && screen.items.map(item => <div className="draft-row" key={item.id}>
        <span>{item.path}{item.merge && ' · Edited merge'} · {new Date(item.time).toLocaleString()}</span>
        <button className="secondary-button" disabled={busy} onClick={e => {
          const trigger = e.currentTarget;
          void run(() => discard(item, trigger), trigger);
        }}>Discard</button>
        <button className="primary-button" disabled={busy} onClick={e => run(async () => show(await load(actions, item)), e.currentTarget)}>Restore &amp; compare</button>
      </div>)}
      {screen.kind === 'missing' && <><strong>Your draft</strong><pre>{screen.content}</pre></>}
      {conflicts.map(part => <article key={part.start}>
        <strong>Original · line {part.start + 1}</strong><pre>{part.base.join('\n') || '(empty)'}</pre>
        <div className="merge-choices">{(['mine', 'disk'] as const).map(side => <div key={side}>
          <strong>{side === 'mine' ? 'Your draft' : 'On disk'}</strong>
          <pre>{part[side].length ? part[side].join('\n') : '(deleted)'}</pre>
          <button className="secondary-button" aria-pressed={choices.get(part) === side}
            onClick={() => setChoices(new Map(choices).set(part, side))}>{side === 'mine' ? 'Use mine' : 'Use disk'}</button>
        </div>)}</div>
      </article>)}
      {preview && <div ref={host} className="merge-editor" />}
    </section>
    <footer>
      {screen.kind === 'choose' && <button className="primary-button" disabled={choices.size !== conflicts.length}
        onClick={() => {
          const plan = screen.plan.map(part => Array.isArray(part) ? part : { ...part, choice: choices.get(part) });
          show({ ...screen, kind: 'preview', content: mergeResult(plan) });
        }}>Edit result</button>}
      {(screen.kind === 'missing' || preview) && <button className={preview ? 'secondary-button' : 'primary-button'}
        disabled={busy} onClick={() => {
          if (screen.kind === 'missing') download(screen.item.path, screen.content);
          else if (preview && diff.current) download(preview.item.path, diff.current.modified.getValue());
        }}>Download copy</button>}
      {preview && <button className="primary-button" disabled={busy} onClick={e => run(save, e.currentTarget)}>Save result</button>}
    </footer>
  </dialog>;
}

export function recoveryDialog(container: HTMLElement, actions: Actions) {
  const root = createRoot(container);
  let generation = 0;
  let open = false;
  function close() {
    generation++;
    open = false;
    flushSync(() => root.render(null));
  }
  function present(initial: Screen) {
    open = true;
    const key = ++generation;
    flushSync(() => root.render(<Recovery key={key} initial={initial} actions={actions} close={close}/>));
  }
  return {
    get open() { return open; },
    list(items: StoredDraft[]) { present({ kind: 'list', items }); },
    async compare(item: Draft) {
      const request = ++generation;
      try {
        const screen = await load(actions, item);
        if (request === generation && actions.isCurrent(item)) present(screen);
      } catch (error) {
        if (request === generation) throw error;
      }
    },
  };
}
