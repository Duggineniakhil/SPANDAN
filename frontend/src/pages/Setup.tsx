import { motion } from "framer-motion";
import { CheckCircle2, KeyRound, Loader2, Plus, Server, ServerOff, UserPlus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { SensorArt } from "../art/Illustrations";
import { ApiError, api, LANGUAGES, session, type Language, type Machine } from "../lib/api";
import { useMachine } from "../lib/machine";


// A new owner is made in three calls. If the 2nd or 3rd fails, what was made is kept here so a retry with the same
// phone continues from the failed step instead of hitting "already registered".
const PARTIAL = "spandan.setupPartial";
// token: the new main phone's token from sign-up, kept until the machine is made too
interface Partway { phone: string; ownerId: string; token: string; machineId?: string }
function readPartway(phone: string): Partway | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(PARTIAL) ?? "null") as Partway | null;
    return p && p.phone === phone && p.token ? p : null; // older saves (admin flow) have no token: start again
  } catch { return null; }
}
const savePartway = (p: Partway) => sessionStorage.setItem(PARTIAL, JSON.stringify(p));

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
  const [mode, setMode] = useState<null | "machine" | "owner" | "join">(null);
  const [join, setJoin] = useState({ code: "", phone: "", name: "My phone" });
  const [exists, setExists] = useState(false); // owner's phone is already registered: offer joining instead

  useEffect(() => {
    if (!existing) return;
    let alive = true;
    api.getMachine(existing.machineId)
      .then(async (m) => {
        const all = await api.listMachines(existing.ownerId).catch(() => (m.removed_at ? [] : [m]));
        const machines = all.length || m.removed_at ? all : [m];
        if (!alive) return;
        setSaved({ state: "ok", machines });
        if (!machines.length) setMode("machine"); // every machine was removed: straight to adding one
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
  // no saved owner: the full form, or joining an owner set up on another phone
  const formMode = hasSaved ? mode : mode === "join" ? "join" : "owner";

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
        session.clear(); // a new owner signs up; an old device's token must not be used
        let p = readPartway(owner.phone);
        if (!p) {
          const r = await api.signup({ ...owner, device_name: "Web app" }); // this browser becomes the main phone
          p = { phone: owner.phone, ownerId: r.owner_id, token: r.token };
          savePartway(p);
        }
        if (!p.machineId) {
          p = { ...p, machineId: (await api.createMachine({ owner_id: p.ownerId, ...machine, sensor_id }, p.token)).id };
          savePartway(p);
        }
        session.set({ ownerId: p.ownerId, machineId: p.machineId!, phone: owner.phone, token: p.token, role: "main" });
        sessionStorage.removeItem(PARTIAL);
      }
      connect(); // the shared page switches to the new machine; its Machine page then guides sensor setup
      nav("/machine");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError("This phone number is already registered. Open SPANDAN on the owner's main phone → Machine → "
          + "Phones & details → Add another phone, then join here with that code. Lost the main phone? "
          + "SPANDAN support can give you a new main-phone code.");
        setExists(true);
      } else {
        const kept = formMode === "owner" && sessionStorage.getItem(PARTIAL) != null;
        setError(`${(err as Error).message}${kept ? " Your details are saved. Tap the button again to finish." : ""}`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function joinOwner(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // the old session stays until the code is accepted: a wrong code must not log this phone out
      const r = await api.pair(join.code, join.phone, join.name);
      if (!r.machine_ids.length) {
        throw new Error("This owner has no machine yet, and this code is now used up. Add a machine on the main phone, then ask it for a new code.");
      }
      session.set({ ownerId: r.owner_id, machineId: r.machine_ids[0], phone: join.phone, token: r.token, role: r.role });
      connect(); // this phone only watches: the main phone learns the machine's normal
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
          watching for faults. If you have no sensor box yet, you can try the demo on the next screen.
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
          <button className="btn btn-ghost wide" onClick={() => setMode("join")}>
            <KeyRound size={16} /> Join another owner with a code
          </button>
          <p className="muted small">A different owner replaces this owner's machines on this browser.</p>
        </motion.div>
      ) : formMode === "join" ? (
        <motion.form className="card form" onSubmit={joinOwner} initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }}>
          <h2>Join with a code</h2>
          <p className="muted small">On the phone that already has SPANDAN: Machine → Phones &amp; details → Add another phone. It shows a code for 10 minutes.</p>
          <label>Code<input required autoCapitalize="characters" autoComplete="one-time-code" placeholder="ABCD-2345"
            value={join.code} onChange={(e) => setJoin({ ...join, code: e.target.value.toUpperCase() })} /></label>
          <label>Owner's phone number<input required pattern="\+?[0-9]{10,13}" inputMode="tel" placeholder="+91 98xxxxxxxx"
            value={join.phone} onChange={(e) => setJoin({ ...join, phone: e.target.value.replace(/\s/g, "") })} /></label>
          <label>Name for this phone<input required maxLength={60} value={join.name} onChange={(e) => setJoin({ ...join, name: e.target.value })} /></label>
          {error && <div className="error">{error}</div>}
          <button className="btn btn-primary wide" disabled={busy || backendUp === false}>
            {busy ? <Loader2 className="spin" size={18} /> : null} Join
          </button>
          <button type="button" className="btn btn-ghost wide" onClick={() => { setMode(null); setError(null); }}>Back</button>
        </motion.form>
      ) : (

      <motion.form className="card form" onSubmit={submit} initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
        {formMode === "owner" && (
          <>
            {!hasSaved && (
              <button type="button" className="link-button" onClick={() => { setMode("join"); setError(null); }}>
                <KeyRound size={14} /> Already using SPANDAN on another phone? Join with a code
              </button>
            )}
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
        {exists && formMode === "owner" && (
          <button type="button" className="btn wide" onClick={() => {
            setJoin({ ...join, phone: owner.phone }); setMode("join"); setError(null); setExists(false);
          }}><KeyRound size={16} /> I have a code: join this owner</button>
        )}
        <button className="btn btn-primary wide" disabled={busy || backendUp === false}>
          {busy ? <Loader2 className="spin" size={18} /> : null} {formMode === "machine" ? "Add machine and continue" : "Save and continue"}
        </button>
        {hasSaved && (
          <button type="button" className="btn btn-ghost wide" onClick={() => { setMode(null); setError(null); }}>Back</button>
        )}
      </motion.form>
      )}
    </div>
  );
}
