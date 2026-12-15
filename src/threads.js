export function isAgentReply(message) {
  return message.source ? message.source === 'agent' : message.author !== 'Cedrick';
}

// An acknowledgment neither requests a decision nor dismisses an outstanding one.
export function pendingRequest(thread) {
  if (thread.status === 'resolved') return null;
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const message = thread.messages[i];
    if (!isAgentReply(message)) return null;
    if (i === 0 || message.requestReply === true) return message;
  }
  return null;
}

export function threadStatus(thread) {
  if (thread.status === 'resolved') return 'Resolved';
  if (pendingRequest(thread)) return 'Needs you';
  return thread.messages.some(isAgentReply) ? 'Answered' : 'Question';
}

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
  const values = new Map();
  return {
    get(key) { return values.get(key); },
    set(key, fields) { values.set(key, { ...fields }); },
    clear(key, submitted) {
      if (values.get(key) !== submitted) return false;
      values.delete(key);
      return true;
    },
  };
}
