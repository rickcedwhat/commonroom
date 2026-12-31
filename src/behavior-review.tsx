import { useState } from 'react';

type Hunk = { path: string; change: string; test: boolean; patch: string };
type Unit = { question: string; flow?: string; ungrouped: boolean; indexes: number[] };
export type Review = {
  source: string; base: string; head: string; mergeBase?: string; fingerprint: string;
  units: Unit[]; hunks: Hunk[];
};
type Props = {
  project: string; response?: { value?: Review; error?: string }; loading: boolean;
  base?: string; head?: string; request: (params: Record<string, string>) => void;
};

export function BehaviorReview({ project, base, head, response, loading, request }: Props) {
  const review = response?.value;
  return <>
    <form className="behavior-source" onSubmit={event => {
      event.preventDefault();
      request({ pr: String(new FormData(event.currentTarget).get('pr')).trim() });
    }}>
      {base && head && <button type="button" onClick={() => request({ base, head })}>
        Review commit {head.slice(0, 8)}
      </button>}
      <input required name="pr" aria-label="Public GitHub PR" placeholder="Public GitHub PR URL or #number" />
      <button>Load PR</button>
    </form>
    {review ? <Inventory key={review.fingerprint} review={review} storage={'behavior:' + project + ':' + review.fingerprint} />
      : <p role="status">{response?.error || (loading ? 'Reading comparison…'
        : 'Choose a commit with a parent in File comparison or load a public PR. Decisions stay in this browser.')}</p>}
  </>;
}

type Decision = { status: string; reason: string; evidence: number[] };
function readDecision(key: string): Decision | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    if (typeof value?.reason === 'string' && typeof value.status === 'string') return value;
  } catch { /* Storage may be unavailable. */ }
}

function Inventory({ review, storage }: { review: Review; storage: string }) {
  const { units, hunks, source, base, head, mergeBase } = review;
  const [selected, select] = useState(0);
  const [saved, update] = useState(() => units.map((_, i) => readDecision(storage + ':' + i)));
  const [drafts, setDrafts] = useState(saved);
  const [error, setError] = useState('');
  const unit = units[selected];
  const draft = drafts[selected];
  function edit(fields: Partial<Decision>) {
    const next = [...drafts];
    next[selected] = { status: '', reason: '', evidence: unit!.indexes, ...draft, ...fields };
    setDrafts(next);
    setError('');
  }
  const example = unit?.indexes.map(i => hunks[i]!).find(h => !h.test && h.patch.startsWith('@@'));
  const excerpt = (sign: string) => example?.patch.split('\n')
    .find(line => line.startsWith(sign) && line.slice(1).trim())?.slice(1).trim().slice(0, 100);
  return <>
    <div className="compare-endpoints">
      <strong>{source}</strong> · Base {base} → Head {head}
      {mergeBase && mergeBase !== base && <div>Patch starts at merge base {mergeBase}</div>}
      <div>{hunks.length} patch entries · {saved.filter(Boolean).length}/{units.length} decisions saved locally · Read only</div>
    </div>
    {unit ? <div className="compare-body behavior">
      <nav aria-label="Patch inventory">
        {units.map((item, i) => <div key={i}>
          {(i === 0 || item.ungrouped !== units[i - 1]?.ungrouped) &&
            <h4>{item.ungrouped ? 'Ungrouped' : 'Risk hints · inferred'}</h4>}
          <button aria-current={selected === i} onClick={() => { select(i); setError(''); }}>
            {item.question}
            <small>{item.indexes.length} entries · {saved[i]?.status || 'Unreviewed'}{saved[i] !== drafts[i] && ' · Unsaved'}</small>
          </button>
        </div>)}
      </nav>
      <section key={selected}>
        <h3>{unit.question}</h3>
        {unit.flow && <div>Suggested trace · {unit.flow}</div>}
        {example && <div className="behavior-example">
          First change in {example.path} · Before <code>{excerpt('-') || '(no removed text)'}</code>
          {' → '}After <code>{excerpt('+') || '(no added text)'}</code>
        </div>}
        <div className="evidence-links">{unit.indexes.map(i => {
          const h = hunks[i]!;
          return <button key={i} onClick={e => e.currentTarget.closest('section')?.querySelector('#patch-' + i)?.scrollIntoView({ block: 'start' })}>
            {h.test ? 'Test' : 'Source'} · {h.path} {h.patch.match(/^@@ (.*?) @@/)?.[1]}
          </button>;
        })}</div>
        <div className="patch-scroll">
          {unit.indexes.map(i => {
            const h = hunks[i]!;
            return <article id={'patch-' + i} key={i}>
              <strong>{h.path} · {h.change}</strong>
              <pre>{h.patch.split('\n').map((line, j) => <span key={j} data-sign={line[0]}>{line + '\n'}</span>)}</pre>
            </article>;
          })}
        </div>
        <form onSubmit={event => {
          event.preventDefault();
          if (!draft?.reason.trim() || !draft.status) return setError('Include a rationale.');
          try {
            localStorage.setItem(storage + ':' + selected, JSON.stringify(draft));
            update(saved.map((v, i) => i === selected ? draft : v));
            setError('');
          } catch { setError('Could not save in this browser.'); }
        }}>
          <select required aria-label="Decision" value={draft?.status || ''} onChange={e => edit({ status: e.target.value })}>
            <option value="">Decision…</option><option>Verified</option><option>Needs evidence</option><option>Out of scope</option>
          </select>
          <input required aria-label="Rationale" placeholder="Why? Links to all entries above are included." value={draft?.reason || ''}
            onChange={e => edit({ reason: e.target.value })} />
          <button disabled={draft === saved[selected]}>Save decision</button>
          {error && <span role="alert">{error}</span>}
        </form>
      </section>
    </div> : <p>No changes in this comparison.</p>}
  </>;
}
