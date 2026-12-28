import type { ComponentProps, ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ActivityPanel } from './activity-panel';
import { ContextPanel } from './context-panel';
import { ThreadsPanel } from './threads-panel';
import type { Panel } from './panel-tabs';

export function mountSidebar(container: HTMLElement) {
  const root = createRoot(container);
  let active: Panel | undefined;

  function render(panel: Panel, content: ReactElement) {
    const draw = () => root.render(<div key={panel} className={panel + '-root'}>{content}</div>);
    // Navigation reads scroll and focus targets immediately. Polls can batch normally.
    if (panel === active) return draw();
    active = panel;
    flushSync(draw);
  }

  return {
    activity(model: ComponentProps<typeof ActivityPanel>['model']) {
      render('activity', <ActivityPanel key={model.project} model={model}/>);
    },
    threads(model: ComponentProps<typeof ThreadsPanel>['model']) {
      render('threads', <ThreadsPanel key={model.project} model={model}/>);
    },
    context(model: ComponentProps<typeof ContextPanel>['model']) {
      render('context', <ContextPanel key={model.project} model={model}/>);
    },
  };
}
