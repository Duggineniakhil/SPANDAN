/** No plan for this alert (the agent couldn't make one, or the cause is unclear): the owner can ask the agent
 *  again, or call a nearby mechanic with the right skill directly. Nothing is booked from here. */
import { Phone, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type MechanicContact } from "../lib/api";

export default function NextSteps({ eventId, canRetry, retryLabel, onPlanned }: {
  eventId: string; canRetry: boolean; retryLabel: string; onPlanned: () => void;
}) {
  const [mechanics, setMechanics] = useState<MechanicContact[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.mechanicsToCall(eventId).then((m) => { if (alive) setMechanics(m); }).catch(() => { if (alive) setMechanics([]); });
    return () => { alive = false; };
  }, [eventId]);

  async function retry() {
    setBusy(true);
    setNote("Asking dealers and mechanics again. This can take up to a minute…");
    try {
      const r = await api.planEvent(eventId);
      setNote(r.status === "planned" ? null : "Still no plan. You can call a mechanic below.");
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
      onPlanned();
    }
  }

  return (
    <div className="next-steps">
      {canRetry && (
        <button className="btn" disabled={busy} onClick={retry}>
          <RefreshCw size={15} className={busy ? "spin" : ""} /> {retryLabel}
        </button>
      )}
      {note && <p className="small notice">{note}</p>}
      {mechanics && mechanics.length === 0 && (
        <p className="muted small">No mechanic with the right skill is on record near you yet. Call your usual mechanic.</p>
      )}
      {mechanics && mechanics.length > 0 && (
        <>
          <h3 className="next-steps-title">Or call a mechanic yourself</h3>
          <ul className="mech-list">
            {mechanics.map((m) => (
              <li key={m.phone}>
                <span className="mech-name"><b>{m.name}</b>
                  <span className="muted small">{m.distance_km != null ? `${m.distance_km} km · ` : ""}₹{m.rate_inr.toLocaleString("en-IN")} visit</span>
                </span>
                <a className="btn btn-ghost" href={`tel:${m.phone}`}><Phone size={15} /> Call</a>
              </li>
            ))}
          </ul>
          <p className="muted small">After the repair, tap "I fixed it myself" and write what was done, so the sensor learns the repaired machine.</p>
        </>
      )}
    </div>
  );
}
