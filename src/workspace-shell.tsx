import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Breadcrumbs } from './breadcrumbs';

interface ShellState {
  projects: { id: string; name: string }[];
  project: string;
  branch: string;
  drafts: number;
  questions: string;
  file: string;
  panelOpen: boolean;
  filesOpen: boolean;
  previews: boolean;
  conflict: boolean;
  comparing: boolean;
}
interface Actions {
  switchProject(project: string): Promise<void>;
  toggleFiles(): void;
  togglePreviews(): void;
  recover(): void;
  questions(): void;
  openPanel(): void;
  closePanel(): void;
  compare(): Promise<void>;
  reveal(path: string): void;
}

// Keep the hosts for Monaco, the panel roots and their controllers stable across updates.
const Explorer = ({ enabled, toggle }: { enabled: boolean; toggle(): void }) => (
  <>
    <aside id="explorer" className="explorer">
      <div className="explorer-head">
        <span>Explorer</span>
        <span className="explorer-head-actions">
          <button type="button" aria-label="Preview tabs" aria-pressed={enabled} onClick={toggle}
            title={enabled ? 'Disable preview tabs · Double-click a file to keep it open' : 'Enable preview tabs · Reuse one tab while browsing'}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
              <path d="M1 8Q8 -2 15 8Q8 18 1 8Z"/><circle cx="8" cy="8" r="2.3"/>
            </svg>
          </button>
          <button id="collapse-folders" disabled type="button" aria-label="Collapse All" title="Collapse All">
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.35"
              aria-hidden="true"
            >
              <path d="M2 11V2h9" />
              <rect x="5" y="5" width="9" height="9" rx="1" />
              <path d="M7 9.5h5" />
            </svg>
          </button>
          <button id="explorer-add" type="button" aria-label="Add file or folder" title="Add file or folder">
            +
          </button>
        </span>
      </div>
      <div id="search-tools">
        <button id="find-file" title="Quick Open (Cmd/Ctrl+P)">
          <svg
            aria-hidden="true"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          >
            <circle cx="6.5" cy="6.5" r="5" />
            <path d="m10 10 5 5" />
          </svg>
          Quick Open
        </button>
        <button id="find-project" title="Search saved files (Cmd/Ctrl+Shift+F)">
          Search
        </button>
      </div>
      <div id="search-panel"></div>
      <form id="explorer-form" className="explorer-form hidden">
        <label id="explorer-form-label" htmlFor="explorer-name"></label>
        <input id="explorer-name" autoComplete="off" spellCheck="false" aria-label="File or folder name" />
        <div>
          <button type="submit">Create</button>
          <button type="button" id="explorer-cancel">
            Cancel
          </button>
        </div>
      </form>
      <div className="tree-heading">
        <span id="tree-project"></span>
        <span id="file-count"></span>
      </div>
      <div id="file-tree" className="file-tree" tabIndex={0} role="region" aria-label="Explorer files"></div>
      <div id="project-links"></div>
    </aside>
  </>
);
const editorArea = (
  <>
    <div id="workspace-feedback" style={{ display: 'contents' }}></div>
    <div id="editor" className="editor" aria-label="Code editor"></div>
    <div id="media-preview" className="media-preview hidden" aria-label="Media preview">
      <div className="media-toolbar">
        <span id="media-details"></span>
        <span className="media-toolbar-spacer"></span>
        <button id="media-fit" type="button">
          Fit
        </button>
        <button id="media-actual" type="button">
          100%
        </button>
        <button id="media-zoom-out" type="button" aria-label="Zoom out">
          −
        </button>
        <span id="media-zoom-label"></span>
        <button id="media-zoom-in" type="button" aria-label="Zoom in">
          +
        </button>
      </div>
      <div id="media-viewport" className="media-viewport" tabIndex={0}>
        <div className="media-canvas">
          <div id="media-image-host" style={{ display: 'contents' }} />
          <div id="media-message" className="media-message" role="status"></div>
        </div>
      </div>
    </div>
    <div id="empty-editor" className="empty-editor">
      Select a file to read and edit local code.
      <br />
      <span>Comments, questions, and changes stay connected to this project.</span>
    </div>
    <div className="statusbar">
      <button id="cursor-position" type="button" title="Go to Line/Column (Ctrl+G)" hidden />
      <span id="media-position" />
      <span className="status-spacer"></span>
      <span id="language-label">Text</span>
      <span id="status-help">⌘⌥M to comment</span>
    </div>
  </>
);
function SidePanel({ open, close }: { open: boolean; close(): void }) {
  return (
    <aside id="side-panel" className={open ? 'side-panel' : 'side-panel collapsed'}>
      <div className="panel-head">
        <div className="panel-tabs" role="tablist" aria-label="Side panel"></div>
        <button
          id="panel-close"
          onClick={close}
          className="icon-button"
          type="button"
          aria-label="Hide side panel"
          title="Hide side panel"
        >
          ⟩
        </button>
      </div>
      <div
        id="panel-content"
        className="panel-content"
        tabIndex={0}
        role="tabpanel"
        aria-labelledby="panel-tab-activity"
      ></div>
    </aside>
  );
}

function WorkspaceShell({ actions, state }: { actions: Actions; state: ShellState }) {
  const { projects, project, branch, drafts, questions, file } = state;
  const header = (
    <header className="topbar">
      <div className="brand">
        commonroom<span className="brand-dot">.</span>
      </div>
      <div className="project-picker">
        <label htmlFor="project-select">Project</label>
        <select
          id="project-select"
          aria-label="Project"
          value={project}
          onChange={(event) => actions.switchProject(event.currentTarget.value)}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="project-name" aria-hidden="true">
          {projects.find((p) => p.id === project)?.name}
        </span>
      </div>
      <span id="branch" className="branch">
        {branch && '⎇ ' + branch}
      </span>
      <span className="top-spacer"></span>
      <button
        id="files-toggle"
        onClick={actions.toggleFiles}
        className="top-action files-toggle"
        aria-controls="explorer"
        aria-expanded={state.filesOpen}
        aria-keyshortcuts="Meta+B Control+B Meta+Shift+E Control+Shift+E"
        title="Toggle Explorer (Cmd/Ctrl+B) · Focus Explorer (Cmd/Ctrl+Shift+E)"
        type="button"
      >
        Files
      </button>
      <span className="local-status">
        <span className="live-dot"></span> Local workspace
      </span>
      <button id="recover" className="top-action" onClick={actions.recover} hidden={!drafts}>
        Recover drafts ({drafts})
      </button>
      <button id="questions-shortcut" aria-controls="side-panel" onClick={actions.questions} className="top-action" type="button">
        <span id="question-count" title="Project questions">
          {questions}
        </span>
      </button>
    </header>
  );
  return (
    <>
      <div className="app-shell">
        {header}
        <div className="work-area">
          <Explorer enabled={state.previews} toggle={actions.togglePreviews}/>
          <div
            id="explorer-resizer"
            className="pane-resizer"
            role="separator"
            aria-label="Resize Explorer"
            aria-orientation="vertical"
            tabIndex={0}
          ></div>
          <main className="main-area">
            <div className="filebar">
              <div id="file-tabs" className="file-tabs" role="tablist" aria-label="Open files"></div>
              <span id="review-status" className="review-status"></span>
              <button
                className="secondary-button"
                id="compare"
                hidden={!state.conflict}
                disabled={state.comparing}
                onClick={actions.compare}
              >
                Compare and resolve
              </button>
              <span id="save-state" className="save-state"></span>
              <button
                id="panel-open"
                onClick={actions.openPanel}
                className={state.panelOpen ? 'icon-button hidden' : 'icon-button'}
                type="button"
                aria-label="Show side panel"
                title="Show side panel"
              >
                ▤
              </button>
            </div>
            <Breadcrumbs file={file} reveal={actions.reveal} />
            {editorArea}
          </main>
          <div
            id="panel-resizer"
            className="pane-resizer"
            role="separator"
            aria-label="Resize side panel"
            aria-orientation="vertical"
            tabIndex={0}
          ></div>
          <SidePanel open={state.panelOpen} close={actions.closePanel} />
        </div>
      </div>
      <div id="workspace-menus"></div>
      <div id="recovery-root"></div>
      <dialog id="quick-open" aria-label="Quick Open"></dialog>
    </>
  );
}

export function mountShell(container: HTMLElement, actions: Actions) {
  const root = createRoot(container);
  let state: ShellState = {
    projects: [],
    project: '',
    branch: '',
    drafts: 0,
    questions: 'Questions',
    file: '',
    panelOpen: true, filesOpen: true, previews: false,
    conflict: false,
    comparing: false,
  };
  function render() {
    flushSync(() => root.render(<WorkspaceShell actions={actions} state={state} />));
  }
  render();
  return (patch: Partial<ShellState>) => {
    if ((Object.keys(patch) as (keyof ShellState)[]).every((key) => state[key] === patch[key])) return;
    state = { ...state, ...patch };
    render();
  };
}
