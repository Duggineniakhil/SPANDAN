/** "How was the repair?" The owner's main phone rates a finished job once; joined phones only read the rating. */
import { Loader2, Star } from "lucide-react";
import { useState } from "react";
import { api, ApiError, isMainPhone, RATING_TAGS, type Rating, type RatingTag } from "../lib/api";
import { canRate, TAG_LABEL, validateRating } from "../lib/role";
import { StarInput, Stars } from "./Stars";

export default function RatingForm({ jobId, mechanic, rating, onRated }: {
  jobId: string; mechanic: string; rating: Rating | null | undefined; onRated: () => void;
}) {
  const [sent, setSent] = useState<Rating | null>(null);
  const [stars, setStars] = useState(0);
  const [tags, setTags] = useState<RatingTag[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = sent ?? rating ?? null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const bad = validateRating(stars, tags, note);
    if (bad) { setError(bad); return; }
    setBusy(true); setError(null);
    try {
      const r = await api.rateJob(jobId, { stars, tags, ...(note.trim() ? { note: note.trim() } : {}) });
      setSent(r ?? { stars, tags, note: note.trim() || null });
      onRated();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? "This repair is already rated." : (err as Error).message);
      if (err instanceof ApiError && err.status === 409) onRated();
    } finally { setBusy(false); }
  }

  if (done) {
    return (
      <section className="card rating-card" aria-label="Your rating">
        <span className="kicker"><Star size={13} /> Your rating of {mechanic}</span>
        <Stars value={done.stars} />
        {done.tags.length > 0 && <ul className="rating-tags">{done.tags.map((t) => <li key={t}>{TAG_LABEL[t] ?? t}</li>)}</ul>}
        {done.note && <p className="small">“{done.note}”</p>}
      </section>
    );
  }
  if (!canRate(isMainPhone(), false)) {
    return (
      <section className="card rating-card" aria-label="Rate the repair">
        <span className="kicker"><Star size={13} /> Repair done</span>
        <p className="muted small">The owner's main phone rates {mechanic}'s visit. It shows here once sent.</p>
      </section>
    );
  }
  return (
    <form className="card rating-card" onSubmit={submit} aria-label="Rate the repair">
      <span className="kicker"><Star size={13} /> Repair done by {mechanic}</span>
      <h2>How was the repair?</h2>
      <StarInput value={stars} onChange={(n) => { setStars(n); setError(null); }} />
      <div className="join-chips" role="group" aria-label="What went well or badly">
        {RATING_TAGS.map((t) => (
          <button type="button" key={t} aria-pressed={tags.includes(t)} className={tags.includes(t) ? "on" : ""}
            onClick={() => setTags(tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t])}>{TAG_LABEL[t]}</button>
        ))}
      </div>
      <label className="rating-note"><span className="muted small">Anything to add? (optional)</span>
        <textarea value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <p className="error small" role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy}>{busy && <Loader2 size={15} className="spin" />} Send rating</button>
    </form>
  );
}
