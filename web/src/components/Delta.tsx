import { useDelta } from '../hooks';

/** A small "+6.1" / "−2.0" badge that pops up next to a number when it changes. */
export function Delta({ value, invert = false }: { value: number | undefined; invert?: boolean }) {
  const d = useDelta(value);
  if (!d) return null;
  const good = invert ? d.delta < 0 : d.delta > 0;
  return (
    <span key={d.n} className={`delta ${good ? 'delta-good' : 'delta-bad'}`} aria-live="polite">
      {d.delta > 0 ? '+' : '−'}
      {Math.abs(d.delta).toFixed(1)}
    </span>
  );
}
