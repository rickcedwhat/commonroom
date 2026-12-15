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
  return <>{tabs.map(([panel, label]) => (
    <button key={panel} type="button" data-panel={panel}
      className={active === panel ? 'selected' : undefined}
      aria-pressed={active === panel}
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
