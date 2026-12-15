import { createRoot } from 'react-dom/client';

const tabs = [
  ['activity', 'Activity'],
  ['threads', 'Threads'],
  ['context', 'Context'],
] as const;

export type Panel = typeof tabs[number][0];

interface TabProps {
  active: Panel;
  onSelect: (panel: Panel) => void;
}

function PanelTabs({ active, onSelect }: TabProps) {
  return <>{tabs.map(([panel, label], index) => (
    <button key={panel} type="button" data-panel={panel}
      className={active === panel ? 'selected' : undefined}
      id={`panel-tab-${panel}`} role="tab" aria-controls="panel-content"
      aria-selected={active === panel} tabIndex={active === panel ? 0 : -1}
      onKeyDown={event => {
        if (event.altKey || event.metaKey || event.ctrlKey) return;
        let next: number;
        switch (event.key) {
          case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
          case 'ArrowRight': next = (index + 1) % tabs.length; break;
          case 'Home': next = 0; break;
          case 'End': next = tabs.length - 1; break;
          default: return;
        }
        event.preventDefault();
        // Move focus only. Native button activation handles Enter and Space.
        const target = tabs[next];
        if (target) document.getElementById(`panel-tab-${target[0]}`)?.focus();
      }}
      onClick={() => onSelect(panel)}>
      {label}
    </button>
  ))}</>;
}

// This container is a sibling of the legacy panel content, never inside its innerHTML.
export function mountPanelTabs(container: HTMLElement, onSelect: TabProps['onSelect']) {
  const root = createRoot(container);
  let current: Panel | undefined;
  return (active: Panel) => {
    if (active === current) return;
    current = active;
    root.render(<PanelTabs active={active} onSelect={onSelect} />);
  };
}
