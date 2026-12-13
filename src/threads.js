export function isAgentReply(message) {
  return message.source ? message.source === 'agent' : message.author !== 'Cedrick';
}

export function threadStatus(thread) {
  if (thread.status === 'resolved') return 'Resolved';
  return thread.messages.slice(1).some(isAgentReply) ? 'Answered' : 'Question';
}
