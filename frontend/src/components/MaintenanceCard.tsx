/** What was repaired on this machine, by you or a mechanic, and what it cost. Also the "I fixed it" form. */
import { Loader2, Wrench } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ACTUAL_FAULTS } from "./JobCardForm";
import { api, isMainPhone, type ActualFault, type MaintenanceRecord, type OwnerFixBody } from "../lib/api";

const POLL_MS = 60_000;
/** Fired after any saved fix (alert or maintenance form), so every repairs list reloads at once. */
const SAVED = "spandan-fix-saved";
const PROBLEMS = ACTUAL_FAULTS.map((f) => (f.id === "no_fault_found" ? { ...f, label: "Nothing wrong found" } : f));
const problemName = (id: string) => PROBLEMS.find((f) => f.id === id)?.label ?? id;

export interface FixFields { problem: ActualFault | ""; description: string; parts: string; cost: string }
// No problem picked by default: a wrong default would become a wrong training label.
export const EMPTY_FIX: FixFields = { problem: "", description: "", parts: "", cost: "" };

/** Form → request body. Throws a plain message when the owner must fill something in. */
export function fixBody(f: FixFields, phone: string): OwnerFixBody {
  const description = f.description.trim();
  if (!f.problem) throw new Error("Please choose what the problem was.");
  if (f.problem === "other" && !description) throw new Error("Please tell us what the problem was.");
  const cost = f.cost.trim();
  if (cost && !/^\d{1,8}$/.test(cost)) throw new Error("Cost must be a whole number of rupees.");
  return {
    from_phone: phone, problem: f.problem, description,
    parts: f.parts.split(",").map((p) => p.trim()).filter(Boolean), cost_inr: cost ? Number(cost) : null,
  };
}

/** The small form: used on an open alert ("I fixed it myself") and for a repair with no alert. */
export function FixForm({ phone, submit, onDone, onCancel, label }: {
  phone: string; submit: (body: OwnerFixBody) => Promise<unknown>; onDone: () => void; onCancel: () => void; label: string;
}) {
  const [f, setF] = useState<FixFields>(EMPTY_FIX);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await submit(fixBody(f, phone));
      window.dispatchEvent(new Event(SAVED));
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="job-card fix-form" onSubmit={go}>
      <label>
        <span>What was the problem?</span>
        <select value={f.problem} onChange={(e) => setF({ ...f, problem: e.target.value as ActualFault })}>
          <option value="" disabled>Choose…</option>
          {PROBLEMS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <label>
        <span>What did you do?</span>
        <textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} rows={2} maxLength={1000}
          placeholder="e.g. changed the bearing, tightened the bolts" />
      </label>
      <label>
        <span>Parts used <em className="muted">(optional, comma separated)</em></span>
        <input value={f.parts} onChange={(e) => setF({ ...f, parts: e.target.value })} placeholder="6205-2RS" maxLength={200} />
      </label>
      <label>
        <span>Cost ₹ <em className="muted">(optional)</em></span>
        <input value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} inputMode="numeric" placeholder="450" maxLength={8} />
      </label>
      <div className="fix-actions">
        <button className="btn btn-primary" disabled={busy}>
          {busy ? <Loader2 size={15} className="spin" /> : <Wrench size={15} />} {label}
        </button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
      {error && <p className="error small">{error}</p>}
    </form>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

export default function MaintenanceCard({ machineId, phone, onRepaired }: { machineId: string; phone: string; onRepaired: () => void }) {
  const [rows, setRows] = useState<MaintenanceRecord[] | null>(null);
  const [error, setError] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => api.maintenance(machineId, 10)
    .then((d) => { setRows(d); setError(false); })
    .catch(() => setError(true)), [machineId]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    const reload = () => void load();
    window.addEventListener(SAVED, reload);
    return () => { clearInterval(t); window.removeEventListener(SAVED, reload); };
  }, [load]);

  const form = adding && (
    <FixForm phone={phone} label="Save this repair" onCancel={() => setAdding(false)}
      submit={(b) => api.logMaintenance(machineId, { ...b, relearn: true })}
      onDone={() => { setAdding(false); void load(); onRepaired(); }} />
  );

  // No repair yet: a small card (alert fixes use "I fixed it myself" on the alert itself).
  if (rows !== null && rows.length === 0) {
    return (
      <section className="card maint-card maint-empty" aria-label="Repairs and maintenance">
        <div className="card-head"><h2>Repairs &amp; maintenance</h2></div>
        {form || (
          <>
            <p className="muted small">Nothing written down yet. Greased the bearing, changed a belt, tightened bolts? Note it here.</p>
            {isMainPhone() && <button className="btn btn-ghost" onClick={() => setAdding(true)}><Wrench size={15} /> Add a repair I did</button>}
          </>
        )}
      </section>
    );
  }
  if (rows === null) return null; // loading, or the first load failed: show nothing rather than an empty card

  return (
    <section className="card maint-card" aria-label="Repairs and maintenance">
      <div className="card-head">
        <h2>Repairs &amp; maintenance</h2>
        {!adding && isMainPhone() && <button className="btn btn-ghost" onClick={() => setAdding(true)}><Wrench size={15} /> Add a repair I did</button>}
      </div>
      {form}
      {error && <p className="muted small">Couldn't refresh the repairs. It will try again in a minute.</p>}
      <ul className="maint-list">
        {rows.map((r) => (
          <li key={r.id}>
            <span className="maint-date">{day(r.done_at)}</span>
            <span className="maint-who">{r.done_by === "owner" ? "You" : "Mechanic"}</span>
            <span className="maint-what">
              <b>{problemName(r.problem)}</b>
              {r.description && <> · {r.description}</>}
              {r.parts.length > 0 && <span className="muted small"> · parts: {r.parts.join(", ")}</span>}
            </span>
            <span className="maint-cost">{r.cost_inr != null ? `₹${r.cost_inr.toLocaleString("en-IN")}` : ""}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
