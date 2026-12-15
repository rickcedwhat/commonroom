import { timeParts } from './time.js';

export function Time({ value, identity }: { value: string; identity: string }) {
  const parts = timeParts(value, identity);
  if (!parts) return null;
  return <button className="time-stamp" id={parts.id} aria-label={parts.full}>
    <time dateTime={parts.iso}>{parts.label}</time>
  </button>;
}
