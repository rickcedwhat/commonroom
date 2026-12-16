import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { revealActiveTab, tabParents } from './tabs.js';

interface Tab {
  path: string;
  pinned: boolean;
  image: boolean;
  status: 'Conflict' | 'Unsaved' | '';
}

function FileTabs({ tabs, current }: { tabs: Tab[]; current: string }) {
  const parents = tabParents(tabs);
  function region(pinned: boolean) {
    return <div className={'tab-region ' + (pinned ? 'pinned-tabs' : 'regular-tabs')} role="presentation">
      {tabs.map(({ path, image, status, pinned: fixed }, index) => {
        if (fixed !== pinned) return null;
        const selected = path === current;
        const label = [path, pinned && 'pinned', status].filter(Boolean).join(', ');
        return <div key={path} role="presentation"
          className={'file-tab' + (selected ? ' active' : '') + (status === 'Conflict' ? ' conflict' : '')}>
          <button type="button" role="tab" aria-haspopup="menu" aria-selected={selected}
            data-tab={path} aria-label={label} title={path}>
            {pinned && <svg className="pin" viewBox="0 0 16 16" role="img" aria-label="Pinned">
              <path d="M5 1h6v2l-1 1v4l3 2v1H8.6L8 16l-.6-5H3v-1l3-2V4L5 3z"/>
            </svg>}
            {image && <span className="media-tab-icon" aria-hidden="true">▧</span>}
            <span className="file-tab-name">{path.split('/').at(-1)}</span>
            {parents[index] && <span className="tab-parent">· {parents[index]}</span>}
            {status && <span className="tab-indicator" title={status} aria-label={status}/>}
          </button>
          <button type="button" className="tab-close" data-close-tab={path}
            aria-label={'Close ' + path} title={'Close ' + path}>×</button>
        </div>;
      })}
    </div>;
  }
  return <>{region(true)}{region(false)}</>;
}

export function mountFileTabs(strip: HTMLElement) {
  const root = createRoot(strip);
  function render(tabs: Tab[], current: string) {
    flushSync(() => root.render(<FileTabs tabs={tabs} current={current}/>));
    revealActiveTab(strip);
  }
  // Install both scroll regions before the tab menu attaches its ResizeObserver.
  render([], '');
  return render;
}
