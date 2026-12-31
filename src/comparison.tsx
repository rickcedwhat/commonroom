import { BehaviorReview, type Review } from './behavior-review';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { editor } from 'monaco-editor';
import './comparison.css';

type Choice = { id: string; label: string; startedAt?: string; parents?: string[] };
type Options = { commits?: Choice[]; branches?: Choice[]; sessions: Choice[] };
type FileDiff = {
  path: string; previousPath?: string; currentPath: string; change: string;
  actor: string; time?: string; before?: string; after?: string; reason?: string;
  added?: number; removed?: number;
};
type Result = { from: string; to: string; files: FileDiff[] };
type Props = {
  project: string; edits: string; language: (path: string) => string;
  paths: Map<string, string>; close: () => void; open: (path: string) => void;
};

function useRequest<T>(query: string) {
  const [response, set] = useState<{ query: string; value?: T; error?: string }>();
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    fetch('/api/comparison?' + query, { signal: controller.signal, cache: 'no-store' })
      .then(async res => {
        const value = await res.json();
        if (!res.ok) throw Error(value.error);
        if (!controller.signal.aborted) set({ query, value });
      }).catch(error => {
        if (!controller.signal.aborted) set({ query, error: error.message });
      });
    return () => controller.abort();
  }, [query]);
  return response?.query === query ? response : undefined;
}

function Diff({ file, language, open }: { file: FileDiff; language: string; open?: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const diff = useRef<editor.IStandaloneDiffEditor | null>(null);
  const [hunks, setHunks] = useState<number>();
  useLayoutEffect(() => {
    if (!host.current || file.before === undefined || file.after === undefined) return;
    const view = editor.createDiffEditor(host.current, {
      automaticLayout: true, readOnly: true, originalEditable: false, renderSideBySide: true,
      ignoreTrimWhitespace: false, minimap: { enabled: false }, scrollBeyondLastLine: false,
      fontSize: 13, lineNumbersMinChars: 3, renderOverviewRuler: false,
    });
    diff.current = view;
    const original = editor.createModel(file.before, language);
    const modified = editor.createModel(file.after, language);
    const listener = view.onDidUpdateDiff(() => {
      const changes = view.getLineChanges();
      setHunks(changes?.length);
      const first = changes?.[0];
      if (first) {
        const lineNumber = Math.max(1, first.modifiedStartLineNumber);
        view.getModifiedEditor().setPosition({ lineNumber, column: 1 });
        view.getModifiedEditor().revealLineInCenter(lineNumber);
      }
    });
    view.setModel({ original, modified });
    return () => {
      listener.dispose();
      view.dispose();
      original.dispose();
      modified.dispose();
      diff.current = null;
    };
  }, [file, language]);
  return <section>
    <header>
      <div><strong>{file.previousPath && file.previousPath + ' → '}{file.path}</strong>
        <small>{file.actor}{file.time && ' · ' + new Date(file.time).toLocaleString()} · {file.change}</small></div>
      {!!hunks && <>
        <span>{hunks} {hunks === 1 ? 'hunk' : 'hunks'}</span>
        <button aria-label="Previous hunk" onClick={() => diff.current?.goToDiff('previous')}>↑</button>
        <button aria-label="Next hunk" onClick={() => diff.current?.goToDiff('next')}>↓</button>
      </>}
      {open && <button onClick={open}>Open current</button>}
    </header>
    {file.reason ? <p>{file.reason}</p> : file.before === file.after
      ? <p>{file.before === '' ? 'Empty file' : 'No text changes'}</p>
      : <div className="compare-editor" ref={host} />}
  </section>;
}

export function Comparison({ project, edits, paths, language, open, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  const [behavior, toggleBehavior] = useState(false);
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState(edits ? 'edit' : 'commit');
  const [selected, select] = useState('');
  const [parent, setParent] = useState('');
  const [index, setIndex] = useState(0);
  const options = useRequest<Options>(edits ? '' : String(new URLSearchParams({ project })));
  const catalog = options?.value;
  const choices: Choice[] = (mode === 'branch' ? catalog?.branches
    : mode === 'session' ? catalog?.sessions : catalog?.commits) || [];
  const choice = choices.find(item => item.id === selected) || choices[0];
  const id = edits || choice?.id;
  const parents = choice?.parents || [];
  const query = id ? String(new URLSearchParams({ project, mode, id, parent: parent || parents[0] || '' })) : '';
  const response = useRequest<Result>(behavior ? '' : query);
  const review = useRequest<Review>(behavior ? target : '');
  const result = response?.value;
  const file = result?.files[index];
  const noun = mode === 'session' || edits ? 'edit' : 'file';
  const empty = mode === 'session' ? 'No attributed agent edits yet.'
    : !catalog?.branches ? 'Git history unavailable for this project.'
    : mode === 'branch' ? 'No local branches.' : 'No commits yet.';
  return <dialog className="comparison" aria-label="Compare changes" ref={dialog} onCancel={close}>
    <header>
      {!edits && <button aria-pressed={behavior} onClick={() => { setTarget(''); toggleBehavior(!behavior); }}>
        {behavior ? '← File comparison' : 'Behavior review'}
      </button>}
      {!behavior && <strong>{edits ? 'Edit history' : 'Compare'}</strong>}
      {!edits && !behavior && <>
        <select aria-label="Compare by" value={mode} onChange={event => {
          if (event.target.value === 'checkpoint') return close();
          setMode(event.target.value); select(''); setParent(''); setIndex(0);
        }}>
          <option value="checkpoint">Since review (default)</option>
          <option value="commit">Commit</option><option value="branch">Branch</option>
          <option value="session">Agent session</option>
        </select>
        {choice && <select aria-label="Comparison target" value={choice.id} onChange={event => {
          select(event.target.value); setParent(''); setIndex(0);
        }}>{choices.map(item => <option key={item.id} value={item.id}>{item.label}
          {item.startedAt && ' · ' + new Date(item.startedAt).toLocaleString()}</option>)}</select>}
        {parents.length > 1 && <select aria-label="Merge parent" value={parent || parents[0]}
          onChange={event => { setParent(event.target.value); setIndex(0); }}>
          {parents.map((sha, i) => <option key={sha} value={sha}>Parent {i + 1} · {sha.slice(0, 8)}</option>)}
        </select>}
      </>}
      <button aria-label="Close comparison" onClick={close}>✕</button>
    </header>
    {behavior ? <BehaviorReview project={project} response={review} loading={!!target && !review}
      base={mode === 'commit' ? parent || parents[0] : undefined} head={mode === 'commit' ? id : undefined}
      request={params => setTarget(String(new URLSearchParams({ project, mode: 'behavior', ...params, request: String(Date.now()) })))} />
    : result ? <>
      <div className="compare-endpoints">{result.from} → {result.to} · {result.files.length}
        {' ' + noun + (result.files.length === 1 ? '' : 's')} · Read only</div>
      {file ? <div className="compare-body">
        <nav aria-label="Changes">{result.files.map((item, i) =>
          <button key={i} aria-current={index === i} onClick={() => setIndex(i)}>
            <strong>{item.path}</strong>
            <small>{item.time ? new Date(item.time).toLocaleString() : item.change}
              {item.added !== undefined && <span>+{item.added} <b>−{item.removed}</b></span>}</small>
          </button>)}</nav>
        <Diff key={query + ':' + index} file={file} language={language(file.path)}
          open={paths.get(file.currentPath) === 'file' ? () => { close(); open(file.currentPath); } : undefined} />
      </div> : <p>No changes between these endpoints.</p>}
    </> : <p role="status">{options?.error || response?.error || (catalog && !id ? empty : 'Loading comparison…')}</p>}
  </dialog>;
}
