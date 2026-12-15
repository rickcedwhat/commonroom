// @ts-check
/** @typedef {import('./sidebar-api').Thread} Thread */
/** @typedef {Record<string, string>} DraftFields */

/** @param {Thread['messages'][number]} message */
export function isAgentReply(message) {
  return message.source ? message.source === 'agent' : message.author !== 'Cedrick';
}

// An acknowledgment neither requests a decision nor dismisses an outstanding one.
/** @param {Thread} thread */
export function pendingRequest(thread) {
  if (thread.status === 'resolved') return null;
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const message = thread.messages[i];
    if (!message || !isAgentReply(message)) return null;
    if ((i === 0 && !thread.openingDeleted) || message.requestReply === true) return message;
  }
  return null;
}

/** @param {Thread} thread */
export function threadStatus(thread) {
  if (thread.status === 'resolved') return 'Resolved';
  if (pendingRequest(thread)) return 'Needs you';
  return thread.messages.some(isAgentReply) ? 'Answered' : 'Question';
}

/**
 * @param {Thread[]} threads
 * @param {string | null} file
 * @param {(thread: Thread) => boolean} unread
 */
export function threadViews(threads, file, unread) {
  const scoped = threads.filter(t => !file || t.path === file);
  return {
    open: scoped.filter(t => t.status === 'open'),
    needs: scoped.filter(pendingRequest),
    unread: scoped.filter(unread),
    resolved: scoped.filter(t => t.status === 'resolved'),
  };
}

// A distinct snapshot per input event protects newer typing from delayed saves.
export function panelDrafts() {
  /** @type {Map<string, DraftFields>} */
  const values = new Map();
  return {
    /** @param {string} key */
    get(key) { return values.get(key); },
    /** @param {string} key @param {DraftFields} fields */
    set(key, fields) { values.set(key, { ...fields }); },
    /** @param {string} key @param {DraftFields | undefined} submitted */
    clear(key, submitted) {
      if (values.get(key) !== submitted) return false;
      values.delete(key);
      return true;
    },
  };
}
