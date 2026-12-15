import { Star } from "lucide-react";

/** Read-only stars (rounded to the nearest whole star) with the average and count when given. */
export function Stars({ value, count }: { value: number | null; count?: number }) {
  if (value == null) return <span className="stars muted small">No ratings yet</span>;
  const r = Math.round(value);
  return (
    <span className="stars" role="img" aria-label={`${value.toFixed(1)} out of 5${count != null ? `, ${count} ratings` : ""}`}>
      {[1, 2, 3, 4, 5].map((n) => <Star key={n} size={15} className={n <= r ? "on" : ""} />)}
      <span className="small">{value.toFixed(1)}{count != null && <span className="muted"> ({count})</span>}</span>
    </span>
  );
}

/** Five tap targets (44 px) to pick 1 to 5. */
export function StarInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="star-input" role="radiogroup" aria-label="Stars">
      {[1, 2, 3, 4, 5].map((n) => (
        <button type="button" key={n} role="radio" aria-checked={value === n} aria-label={`${n} star${n > 1 ? "s" : ""}`}
          className={n <= value ? "on" : ""} onClick={() => onChange(n)}><Star size={26} /></button>
      ))}
    </div>
  );
}
