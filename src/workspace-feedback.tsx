import { useLayoutEffect, useRef } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

interface Confirmation {
  title: string;
  path: string;
  detail: string;
  quote?: string;
  action: string;
  returnTo?: HTMLElement | null | (() => HTMLElement | null | undefined);
}
export type ConfirmAction = (options: Confirmation) => Promise<boolean>;
type NoticeAction = { label: string; run: () => void | Promise<void> };
type Notice = { message: string; type: 'info' | 'error'; action: NoticeAction | null };
type Request = { options: Confirmation; finish: (accepted: boolean) => void };

function ConfirmationDialog({ options, finish }: Request) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    // The native top layer keeps a recovery or project-links dialog inert underneath.
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const { title, path, detail, quote, action } = options;
  return <dialog ref={ref} className="confirmation" aria-labelledby="confirmation-title"
    aria-describedby={quote ? 'confirmation-path confirmation-quote confirmation-detail' : 'confirmation-path confirmation-detail'}
    onClose={event => finish(event.currentTarget.returnValue === 'accept')}>
    <h2 id="confirmation-title">{title}</h2>
    <div id="confirmation-path">{path}</div>
    {quote && <blockquote id="confirmation-quote">{quote}</blockquote>}
    <p id="confirmation-detail">{detail}</p>
    <footer>
      <button className="secondary-button" onClick={() => ref.current?.close()}>Cancel</button>
      <button className="danger-button" onClick={() => ref.current?.close('accept')}>{action}</button>
    </footer>
  </dialog>;
}

export function mountFeedback(container: HTMLElement) {
  const root = createRoot(container);
  let current: Notice | null = null;
  let request: Request | null = null;

  function render() {
    root.render(<>
      <div id="notice" className={'notice ' + (current?.type ?? 'hidden')} role="status">
        {current?.message}
        {current?.action && <button onClick={current.action.run}>{current.action.label}</button>}
      </div>
      {request && createPortal(<ConfirmationDialog {...request}/>, document.body)}
    </>);
  }
  const confirmAction: ConfirmAction = async options => {
    if (request) return false;
    const { returnTo = document.activeElement } = options;
    try {
      return await new Promise<boolean>(finish => {
        request = { options, finish };
        render();
      });
    } finally {
      request = null;
      // Remove the closed modal before a caller can open the next one.
      flushSync(render);
      const target = typeof returnTo === 'function' ? returnTo() : returnTo;
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true });
    }
  };
  render();
  return {
    confirmAction,
    notice(message: string, type: Notice['type'] = 'info', action: NoticeAction | null = null) {
      current = { message, type, action };
      render();
    },
    clearNotice() { current = null; render(); },
  };
}
