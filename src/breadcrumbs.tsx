import { memo, useLayoutEffect, useRef } from 'react';
import { folderChain, visibleParents } from './explorer.js';

export const Breadcrumbs = memo(function Breadcrumbs({
  file,
  reveal,
}: {
  file: string;
  reveal(path: string): void;
}) {
  const ref = useRef<HTMLElement>(null);
  const paths: string[] = folderChain(file);
  const name = paths.pop()?.split('/').pop();
  useLayoutEffect(() => {
    if (!file) return;
    const nav = ref.current!;
    const more = nav.querySelector('details')!;
    const toggle = more.querySelector('summary')!;
    const name = nav.querySelector('span')!;
    const menu = more.querySelector('div')!;
    const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>(':scope > button'));
    const entries = Array.from(menu.querySelectorAll('button'));
    more.open = false;
    function fit() {
      if (!nav.clientWidth) return;
      const focused = document.activeElement;
      const index = buttons.findIndex((button) => button === focused);
      for (const button of buttons) button.hidden = false;
      const budget = nav.clientWidth - 20 - Math.min(name.scrollWidth, nav.clientWidth * 0.6);
      const hidden = visibleParents(
        buttons.map((b) => b.offsetWidth),
        budget,
        34,
      );
      buttons.forEach((button, index) => {
        button.hidden = index < hidden;
        entries[index]!.hidden = index >= hidden;
      });
      more.hidden = hidden === 0;
      if (more.hidden) more.open = false;
      if (index >= 0 && index < hidden) toggle.focus();
      else if (focused === toggle && more.hidden) buttons[0]?.focus();
      else if (focused instanceof HTMLButtonElement && menu.contains(focused) && focused.hidden) {
        more.open = false;
        buttons.find((b) => b.dataset.parent === focused.dataset.parent)?.focus();
      }
    }

    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !more.contains(event.target)) more.open = false;
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(nav);
    document.addEventListener('pointerdown', outside);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside);
    };
  }, [file]);
  function parent(path: string, full: boolean) {
    return (
      <button
        key={path}
        type="button"
        data-parent={path}
        title={path}
        aria-label={'Reveal ' + path + ' in Explorer'}
        onClick={() => {
          ref.current!.querySelector('details')!.open = false;
          reveal(path);
        }}
      >
        {full ? path : path.split('/').pop()}
      </button>
    );
  }
  return (
    <nav ref={ref} id="breadcrumbs" aria-label="Active file path" title={file} hidden={!file}>
      <details
        className="crumb-more"
        onBlur={(e) => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && e.currentTarget.open) {
            e.preventDefault();
            e.currentTarget.open = false;
            e.currentTarget.querySelector('summary')?.focus();
          }
        }}
      >
        <summary aria-label="Show parent folders">…</summary>
        <div className="crumb-menu">{paths.map((path) => parent(path, true))}</div>
      </details>
      {paths.map((path) => parent(path, false))}
      <span aria-current="page">{name}</span>
    </nav>
  );
});
