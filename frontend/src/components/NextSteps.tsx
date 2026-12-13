/** No plan for this alert (the agent couldn't make one, the cause is unclear, or the last plan wasn't used):
 *  the owner can ask the agent again, or choose a nearby mechanic with the right skill and book their earliest
 *  free slot for a visit (from the owner's own number; nothing is bought), or just call them. */
import { Check, Phone, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type MechanicContact } from "../lib/api";

export default function NextSteps({ eventId, phone, canRetry, canBook, retryLabel, onPlanned }: {
  eventId: string; phone: string; canRetry: boolean; canBook: boolean; retryLabel: string; onPlanned: () => void;
}) {
  const [mechanics, setMechanics] = useState<MechanicContact[] | null>(null);
  const [chosen, setChosen] = useState<MechanicContact | null>(null);
  const [busy, setBusy] = useState<"retry" | "book" | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.mechanicsToCall(eventId).then((m) => { if (alive) setMechanics(m); }).catch(() => { if (alive) setMechanics([]); });
    return () => { alive = false; };
  }, [eventId]);

  async function retry() {
    setBusy("retry");
    setNote("Asking dealers and mechanics again. This can take up to a minute…");
    try {
      const r = await api.planEvent(eventId);
      setNote(r.status === "planned" ? null : "Still no plan. You can choose a mechanic below.");
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(null);
      onPlanned();
    }
  }

  async function book() {
    if (!chosen) return;
    setBusy("book");
    setNote(null);
    try {
      const r = await api.bookMechanic(eventId, chosen.id, phone);
      setNote(r.executed ? null : `Not booked: ${r.reason}.`);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(null);
      onPlanned();
    }
  }

  return (
    <div className="next-steps">
      {canRetry && (
        <button className="btn btn-ghost" disabled={busy !== null} onClick={retry}>
          <RefreshCw size={15} className={busy === "retry" ? "spin" : ""} /> {retryLabel}
        </button>
      )}
      {mechanics && mechanics.length === 0 && (
        <p className="muted small">No mechanic with the right skill is on record near you yet. Call your usual mechanic.</p>
      )}
      {mechanics && mechanics.length > 0 && (
        <>
          <h3 className="next-steps-title">{canBook ? "Or choose a mechanic" : "Mechanics near you"}</h3>
          <ul className="mech-list" role={canBook ? "radiogroup" : undefined} aria-label="Mechanics">
            {mechanics.map((m) => {
              const on = chosen?.id === m.id;
              return (
                <li key={m.id} className={on ? "chosen" : ""}>
                  <span className="mech-name"><b>{m.name}</b>
                    <span className="muted small">
                      <a href={`tel:${m.phone}`}>{m.phone}</a> · {m.skills.join(", ")}
                      {m.distance_km != null ? ` · ${m.distance_km} km` : ""} · ₹{m.rate_inr.toLocaleString("en-IN")} visit
                    </span>
                  </span>
                  <span className="mech-buttons">
                    <a className="btn btn-ghost" href={`tel:${m.phone}`} aria-label={`Call ${m.name}`}><Phone size={15} /> Call</a>
                    {canBook && (
                      <button className={`btn ${on ? "btn-primary" : "btn-ghost"}`} role="radio" aria-checked={on}
                        onClick={() => setChosen(on ? null : m)}>
                        {on ? <><Check size={15} /> Chosen</> : "Choose"}
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {canBook && chosen && (
            <button className="btn btn-primary" disabled={busy !== null} onClick={book}>
              <Check size={15} /> Book {chosen.name}'s earliest free visit (₹{chosen.rate_inr.toLocaleString("en-IN")})
            </button>
          )}
          <p className="muted small">The mechanic checks the machine first; nothing is bought until they confirm the problem.
            Fixed it another way? Tap "I fixed it myself" and write what was done.</p>
        </>
      )}
      {note && <p className="small notice">{note}</p>}
    </div>
  );
}
