export function isAgentReply(message) {
  return message.source ? message.source === 'agent' : message.author !== 'Cedrick';
}

export function threadStatus(thread) {
  if (thread.status === 'resolved') return 'Resolved';
  if (thread.messages[0]?.source === 'agent') {
    return isAgentReply(thread.messages.at(-1)) ? 'Needs you' : 'Answered';
  }
  return thread.messages.slice(1).some(isAgentReply) ? 'Answered' : 'Question';
}
