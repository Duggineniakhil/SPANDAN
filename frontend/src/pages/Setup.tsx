import { motion } from "framer-motion";
import { CheckCircle2, Loader2, Plus, Server, ServerOff, UserPlus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { SensorArt } from "../art/Illustrations";
import { ApiError, api, LANGUAGES, session, type Language, type Machine } from "../lib/api";
import { useMachine } from "../lib/machine";


export default function Setup() {
  const nav = useNavigate();
  const { connect, switchMachine } = useMachine();
  const [backendUp, setBackendUp] = useState<boolean | null>(null);
  const [dbDown, setDbDown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const existing = session.get();
  // This browser's saved owner and machines, checked with the server: "ok" lists them instead of an empty form;
  // a session the server rejects (machine gone, device token revoked) is cleared; offline keeps it.
  const [saved, setSaved] = useState<{ state: "checking" | "ok" | "offline" | "none"; machines: Machine[] }>(
    { state: existing ? "checking" : "none", machines: [] });
  // null: show the saved machines; "machine": add a machine for the same owner; "owner": register a new owner
  const [mode, setMode] = useState<null | "machine" | "owner">(null);

  useEffect(() => {
    if (!existing) return;
    let alive = true;
    api.getMachine(existing.machineId)
      .then(async (m) => {
        const all = await api.listMachines(existing.ownerId).catch(() => [m]);
        if (alive) setSaved({ state: "ok", machines: all.length ? all : [m] });
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
          session.clear();
          setSaved({ state: "none", machines: [] });
        } else {
          setSaved({ state: "offline", machines: [] });
        }
      });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const hasSaved = saved.state === "ok" || saved.state === "offline";
  const formMode = hasSaved ? mode : "owner"; // no saved owner: the full form

  const [owner, setOwner] = useState({ name: "", phone: "", language: "kn" as Language, spending_limit_inr: 2000 });
  const [machine, setMachine] = useState({ name: "Main grinder motor", motor_rpm: 2880, bearing_model: "6205-2RS" });

  // Re-check every 5 s until the server (and its database) answers, so the pill turns green by itself.
  useEffect(() => {
    if (backendUp) return;
    const check = () => api.health()
      .then(() => { setBackendUp(true); setDbDown(false); })
      .catch((e) => { setBackendUp(false); setDbDown(e instanceof ApiError && e.status === 503); });
    if (backendUp === null) void check();
    const t = setInterval(check, 5000);
    return () => clearInterval(t);
  }, [backendUp]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const sensor_id = `sim-${crypto.randomUUID().slice(0, 8)}`;
      if (formMode === "machine" && existing) {
        // Same owner: this browser's device token may add machines for its own owner.
        const m = await api.createMachine({ owner_id: existing.ownerId, ...machine, sensor_id });
        session.selectMachine(m.id);
      } else {
        session.clear(); // a new owner is registered with the admin token, not an old device's
        const o = await api.createOwner(owner);
        const m = await api.createMachine({ owner_id: o.id, ...machine, sensor_id });
        const device = await api.addDevice(o.id, "Web app");
        session.set({ ownerId: o.id, machineId: m.id, phone: owner.phone, token: device.token });
      }
      connect({ baseline: true }); // the shared sensor switches to the new machine and learns its baseline
      nav("/machine");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function open(id: string) {
    if (id !== existing?.machineId) switchMachine(id);
    nav("/machine");
  }

  return (
    <div className="page setup">
      <motion.div className="setup-intro" initial={{ opacity: 0, x: -30 }} animate={{ opacity: 1, x: 0 }}>
        <span className="kicker">Mill owner setup</span>
        <h1>Pair a machine</h1>
        <p className="muted">
          Register the owner and the motor. SPANDAN then learns this machine's normal vibration before it starts
          watching for faults. Until the hardware sensor is ready, a simulated sensor stands in for it.
        </p>
        <SensorArt className="art-lg" />
        <div className={`backend-pill ${backendUp ? "up" : backendUp === false ? "down" : ""}`}>
          {backendUp === null ? <Loader2 className="spin" size={16} /> : backendUp ? <Server size={16} /> : <ServerOff size={16} />}
          {backendUp === null ? "Checking server…" : backendUp ? "Server connected"
            : dbDown ? "Server up, database down — start Postgres" : "Server not reachable — start the backend"}
        </div>
      </motion.div>

      {saved.state === "checking" ? (
        <div className="card form"><Loader2 className="spin" size={18} /> Checking this browser's machines…</div>
      ) : hasSaved && formMode === null ? (
        <motion.div className="card form setup-done" initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }}>
          <span className="kicker"><CheckCircle2 size={14} /> Already set up on this browser</span>
          {saved.state === "offline" ? (
            <>
              <h2>Your machine</h2>
              <p className="muted">The server can't be reached to check it right now; it is still saved here.</p>
              <button className="btn btn-primary wide" onClick={() => nav("/machine")}>Open my machine</button>
            </>
          ) : (
            <>
              <h2>{saved.machines.length === 1 ? "Your machine" : `Your ${saved.machines.length} machines`}</h2>
              <ul className="machine-list">
                {saved.machines.map((m) => (
                  <li key={m.id} className={m.id === existing?.machineId ? "current" : ""}>
                    <span><b>{m.name}</b>
                      <span className="muted small">{m.motor_rpm ?? "?"} RPM · bearing {m.bearing_model ?? "?"}
                        {m.id === existing?.machineId ? " · open now" : ""}</span>
                    </span>
                    <button className={`btn ${m.id === existing?.machineId ? "btn-primary" : "btn-ghost"}`} onClick={() => open(m.id)}>
                      Open
                    </button>
                  </li>
                ))}
              </ul>
              <button className="btn btn-ghost wide" onClick={() => setMode("machine")}>
                <Plus size={16} /> Add another machine
              </button>
            </>
          )}
          <button className="btn btn-ghost wide" onClick={() => setMode("owner")}>
            <UserPlus size={16} /> Set up a different owner
          </button>
          <p className="muted small">A different owner replaces this owner's machines on this browser.</p>
        </motion.div>
      ) : (

      <motion.form className="card form" onSubmit={submit} initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
        {formMode === "owner" && (
          <>
            <h2>Owner</h2>
            <label>Name<input required value={owner.name} onChange={(e) => setOwner({ ...owner, name: e.target.value })} placeholder="e.g. Ramesh" /></label>
            <label>Phone<input required pattern="\+?[0-9]{10,13}" value={owner.phone} onChange={(e) => setOwner({ ...owner, phone: e.target.value })} placeholder="+91 98xxxxxxxx" /></label>
            <div className="row">
              <label>Language
                <select value={owner.language} onChange={(e) => setOwner({ ...owner, language: e.target.value as Language })}>
                  {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.native}{l.code === "en" ? "" : ` · ${l.name}`}</option>)}
                </select>
              </label>
              <label>Spending limit (₹)
                <input type="number" min={0} step={100} value={owner.spending_limit_inr} onChange={(e) => setOwner({ ...owner, spending_limit_inr: Number(e.target.value) })} />
              </label>
            </div>
          </>
        )}

        <h2>{formMode === "machine" ? "New machine for the same owner" : "Machine"}</h2>
        <label>Name<input required value={machine.name} onChange={(e) => setMachine({ ...machine, name: e.target.value })} /></label>
        <div className="row">
          <label>Motor speed (RPM)
            <input type="number" min={300} max={6000} value={machine.motor_rpm} onChange={(e) => setMachine({ ...machine, motor_rpm: Number(e.target.value) })} />
          </label>
          <label>Bearing
            <input value={machine.bearing_model} onChange={(e) => setMachine({ ...machine, bearing_model: e.target.value })} />
          </label>
        </div>

        {error && <div className="error">{error}</div>}
        <button className="btn btn-primary wide" disabled={busy || backendUp === false}>
          {busy ? <Loader2 className="spin" size={18} /> : null} {formMode === "machine" ? "Add machine and start learning" : "Save and start learning"}
        </button>
        {hasSaved && (
          <button type="button" className="btn btn-ghost wide" onClick={() => { setMode(null); setError(null); }}>Back</button>
        )}
      </motion.form>
      )}
    </div>
  );
}
