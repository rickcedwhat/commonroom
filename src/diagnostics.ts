import * as monaco from 'monaco-editor';

type Marker = { start: number; length: number; code: number; message: string };
type Target = { project: string; checkout?: string; path: string };
type Request = (route: string, options: RequestInit) => Promise<{ markers: Marker[] | null }>;

export function installDiagnostics(editor: monaco.editor.IStandaloneCodeEditor, target: () => Target, api: Request) {
  const defaults = monaco.typescript.typescriptDefaults;
  const original = defaults.getDiagnosticsOptions();
  const owner = 'project-typescript';
  let timer: number | undefined;
  let request: AbortController | undefined;
  let previous: monaco.editor.ITextModel | null = null;

  // Monaco still supplies syntax checks, suggestions and language features.
  function projectChecks(enabled: boolean) {
    if (!!defaults.getDiagnosticsOptions().noSemanticValidation !== enabled)
      defaults.setDiagnosticsOptions(enabled ? { ...original, noSemanticValidation: true } : original);
  }

  function schedule() {
    clearTimeout(timer);
    request?.abort();
    const model = editor.getModel();
    const switched = model !== previous;
    if (previous && !previous.isDisposed()) monaco.editor.setModelMarkers(previous, owner, []);
    previous = model;
    if (!model || model.getLanguageId() !== 'typescript') return projectChecks(false);
    // Avoid flashing standalone resolution errors while checking the project.
    if (switched) projectChecks(true);
    const current = target();
    if (!current.checkout) return projectChecks(false);
    const version = model.getVersionId();
    request = new AbortController();
    const { signal } = request;
    timer = window.setTimeout(async () => {
      let markers: Marker[] | null = null;
      try {
        ({ markers } = await api('/api/diagnostics', {
          method: 'POST', signal, body: JSON.stringify({ ...current, content: model.getValue() }),
        }));
      } catch (error) {
        if (!signal.aborted) console.warn('Using standalone TypeScript diagnostics', error);
      }
      if (signal.aborted || model.isDisposed() || editor.getModel() !== model ||
          version !== model.getVersionId() || current.project !== target().project || current.path !== target().path ||
          current.checkout !== target().checkout) return;
      projectChecks(markers !== null);
      if (!markers) return;
      monaco.editor.setModelMarkers(model, owner, markers.map(({ start, length, code, message }) => ({
        ...monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(start + length)),
        source: 'ts', code: String(code), message, severity: monaco.MarkerSeverity.Error,
      })));
    }, switched ? 0 : 400);
  }

  editor.onDidChangeModel(schedule);
  editor.onDidChangeModelContent(schedule);
}
