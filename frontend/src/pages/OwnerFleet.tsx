/** Owner's Fleet: every machine of this owner at a glance (state, last reading, open alert). Tap one to open it.
 *  Support's Fleet (every owner's machines) is Dashboard.tsx; this one uses only the owner's own device token. */
import { CircleAlert, Plus, ShieldCheck, Hourglass, Unplug } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, session, type Health, type Machine } from "../lib/api";

type Row = { machine: Machine; health: Health | null };

function status(h: Health | null): { label: string; tone: string; Icon: typeof ShieldCheck } {
  if (h?.open_event) return { label: "Check needed", tone: "bad", Icon: CircleAlert };
  if (h?.state === "baseline") return { label: "Learning", tone: "learning", Icon: Hourglass };
  if (h?.state !== "monitoring") return { label: "Not watching yet", tone: "learning", Icon: Unplug };
  if (h.minutes_since_last_reading == null || h.minutes_since_last_reading > 30) return { label: "No readings", tone: "warn", Icon: Unplug };
  return { label: "All good", tone: "ok", Icon: ShieldCheck };
}

const ago = (m: number | null) =>
  m == null ? "no readings yet" : m < 1 ? "reading just now" : m < 60 ? `last reading ${Math.round(m)} min ago` : `last reading ${Math.round(m / 60)} h ago`;

export default function OwnerFleet() {
  const s = session.get();
  const nav = useNavigate();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!s) return;
    let alive = true;
    const load = async () => {
      try {
        const machines = await api.listMachines(s.ownerId);
        const health = await Promise.all(machines.map((m) => api.machineHealth(m.id).catch(() => null)));
        if (alive) { setRows(machines.map((machine, i) => ({ machine, health: health[i] }))); setError(null); }
      } catch {
        if (alive) setError("Could not load your machines. Check the connection and try again.");
      }
    };
    void load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, [s?.ownerId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!s) {
    return (
      <div className="page center-page">
        <h1>No machine set up yet</h1>
        <p className="muted">Set up your first machine, then all of them show here.</p>
        <Link to="/setup" className="btn btn-primary">Go to setup</Link>
      </div>
    );
  }

  const open = (id: string) => { session.selectMachine(id); nav("/machine"); };

  return (
    <div className="page owner-fleet">
      <header className="monitor-head">
        <div>
          <span className="kicker">Fleet</span>
          <h1>Your machines</h1>
          <p className="muted small">{rows ? `${rows.length} machine${rows.length === 1 ? "" : "s"}` : "Loading…"} · tap one to open it</p>
        </div>
        {s.role !== "member" && <Link to="/setup" className="btn btn-ghost"><Plus size={16} /> Add machine</Link>}
      </header>
      {error && <p className="error small">{error}</p>}
      <div className="owner-fleet-grid">
        {rows?.map(({ machine, health }) => {
          const st = status(health);
          return (
            <button key={machine.id} className={`card owner-fleet-card ${machine.id === s.machineId ? "current" : ""}`} onClick={() => open(machine.id)}>
              <span className={`owner-fleet-status tone-${st.tone}`}><st.Icon size={15} /> {st.label}</span>
              <b>{machine.name}</b>
              <span className="muted small">{machine.motor_rpm} RPM · bearing {machine.bearing_model}</span>
              <span className="muted small">{ago(health?.minutes_since_last_reading ?? null)}{health ? ` · ${health.readings_24h} readings today` : ""}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
