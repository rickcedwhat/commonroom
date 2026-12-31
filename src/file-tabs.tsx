import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { revealActiveTab, tabParents } from './tabs.js';

interface Tab {
  path: string;
  pinned: boolean;
  image: boolean;
  preview: boolean;
  status: 'Conflict' | 'Unsaved' | '';
}

interface Actions {
  open(path: string): void;
  keep(path: string): void;
  close(path: string): void;
}

function FileTabs({ tabs, current, actions }: { tabs: Tab[]; current: string; actions: Actions }) {
  const parents = tabParents(tabs);
  function region(pinned: boolean) {
    return <div className={'tab-region ' + (pinned ? 'pinned-tabs' : 'regular-tabs')} role="presentation">
      {tabs.map(({ path, image, status, preview, pinned: fixed }, index) => {
        if (fixed !== pinned) return null;
        const selected = path === current;
        const label = [path, pinned && 'pinned', preview && 'preview', status].filter(Boolean).join(', ');
        return <div key={path} role="presentation"
          className={'file-tab' + (selected ? ' active' : '') + (status === 'Conflict' ? ' conflict' : '')}>
          <button type="button" role="tab" aria-haspopup="menu" aria-selected={selected}
            data-tab={path} data-preview={preview || undefined} onClick={() => actions.open(path)}
            onDoubleClick={() => actions.keep(path)} aria-label={label}
            title={preview ? path + ' · Preview · Double-click to keep open' : path}>
            {pinned && <svg className="pin" viewBox="0 0 16 16" role="img" aria-label="Pinned">
              <path d="M5 1h6v2l-1 1v4l3 2v1H8.6L8 16l-.6-5H3v-1l3-2V4L5 3z"/>
            </svg>}
            {image && <span className="media-tab-icon" aria-hidden="true">▧</span>}
            <span className="file-tab-name">{path.split('/').at(-1)}</span>
            {parents[index] && <span className="tab-parent">· {parents[index]}</span>}
            {status && <span className="tab-indicator" title={status} aria-label={status}/>}
          </button>
          <button type="button" className="tab-close" data-close-tab={path} onClick={() => actions.close(path)}
            aria-label={'Close ' + path} title={'Close ' + path}>×</button>
        </div>;
      })}
    </div>;
  }
  return <>{region(true)}{region(false)}</>;
}

export function mountFileTabs(strip: HTMLElement, actions: Actions) {
  const root = createRoot(strip);
  function render(tabs: Tab[], current: string) {
    flushSync(() => root.render(<FileTabs tabs={tabs} current={current} actions={actions}/>));
    revealActiveTab(strip);
  }
  // Install both scroll regions before the tab menu attaches its ResizeObserver.
  render([], '');
  return render;
}
