/** Owner's own details, this machine's details, and the phones that can reach this owner (add with a one-time
 *  code, remove a lost one). Folded by default: it is opened rarely. */
import { ChevronDown, Copy, Loader2, RotateCcw, Smartphone, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, isMainPhone, LANGUAGES, session, type DeviceInfo, type Language, type Machine, type Owner } from "../lib/api";
import { useMachine } from "../lib/machine";

const KEY = "spandan.accountOpen";
const KEY_M = "spandan.machineOpen";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
const last4 = (phone: string) => `•••• ${phone.replace(/\D/g, "").slice(-4)}`;

/** "9:41" left on a pairing code, or null once it has expired. */
export function codeLeft(expiresAt: string, now: number): string | null {
  const s = Math.floor((new Date(expiresAt).getTime() - now) / 1000);
  return s <= 0 ? null : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function AccountCard({ owner, machine }: { owner: Owner; machine: Machine }) {
  const { connect, refreshDetails, gw } = useMachine();
  const nav = useNavigate();
  const [open, setOpen] = useState(() => localStorage.getItem(KEY) === "1");
  const [openM, setOpenM] = useState(() => localStorage.getItem(KEY_M) === "1");
  const [msgAt, setMsgAt] = useState<"phones" | "machine">("phones"); // which card shows the last note or error
  const [who, setWho] = useState({ name: owner.name, language: owner.language, spending_limit_inr: owner.spending_limit_inr });
  const [mc, setMc] = useState({ name: machine.name, motor_rpm: machine.motor_rpm ?? 2880, bearing_model: machine.bearing_model ?? "" });
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDevices = useCallback(() => api.listDevices(owner.id).then(setDevices).catch(() => setDevices([])), [owner.id]);
  useEffect(() => { if (open) void loadDevices(); }, [open, loadDevices]);
  // While a code is shown: tick the countdown, and reload the phone list so a phone that just joined appears.
  const [nowMs, setNowMs] = useState(Date.now());
  useEffect(() => {
    if (!code) return;
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    const list = setInterval(() => void loadDevices(), 5000);
    return () => { clearInterval(tick); clearInterval(list); };
  }, [code, loadDevices]);
  useEffect(() => { setWho({ name: owner.name, language: owner.language, spending_limit_inr: owner.spending_limit_inr }); }, [owner]);
  useEffect(() => {
    setMc({ name: machine.name, motor_rpm: machine.motor_rpm ?? 2880, bearing_model: machine.bearing_model ?? "" });
  }, [machine]);

  function toggle() {
    setOpen((o) => { localStorage.setItem(KEY, o ? "0" : "1"); return !o; });
  }
  function toggleM() {
    setOpenM((o) => { localStorage.setItem(KEY_M, o ? "0" : "1"); return !o; });
  }

  async function run(work: () => Promise<string | null>, at: "phones" | "machine" = "phones") {
    setBusy(true); setError(null); setNote(null); setMsgAt(at);
    try { setNote(await work()); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const saveOwner = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    await api.updateOwner(owner.id, who);
    await refreshDetails(); // only the details: the sensor link and the page keep running
    return "Your details are saved.";
  }); };

  const saveMachine = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    await api.updateMachine(machine.id, { name: mc.name, motor_rpm: mc.motor_rpm, bearing_model: mc.bearing_model || null });
    // a new motor speed changes what the sensor's readings mean: restart the session; a name or bearing does not
    if ((mc.motor_rpm ?? 2880) !== (machine.motor_rpm ?? 2880)) connect(); else await refreshDetails();
    return "Machine details are saved.";
  }, "machine"); };

  const resetData = () => {
    if (!window.confirm(`Reset ${machine.name}? Its readings, run hours and learned normal are deleted and it learns again. This cannot be undone.`)) return;
    void run(async () => {
      if (gw) await gw.resetMachineData(); else await api.resetMachine(machine.id);
      await refreshDetails();
      return "Data reset. Tap Start learning when the motor runs at its normal load.";
    }, "machine");
  };

  const removeMachine = () => {
    if (!window.confirm(`Remove ${machine.name} from your machines? It stops being watched. Its records are kept.`)) return;
    void run(async () => {
      await api.removeMachine(machine.id);
      gw?.disconnectSensor();
      const left = (await api.listMachines(owner.id)).filter((m) => m.id !== machine.id);
      if (left.length) { session.selectMachine(left[0].id); connect(); nav("/machine"); }
      else nav("/setup");
      return null;
    }, "machine");
  };

  const newCode = () => run(async () => { setCode(await api.pairingCode(owner.id)); return null; });

  const remove = (d: DeviceInfo) => {
    const msg = d.current
      ? "Remove THIS phone? It will be signed out and need a new code to come back."
      : `Remove "${d.name}"? It loses access at once.`;
    if (!window.confirm(msg)) return;
    void run(async () => {
      await api.removeDevice(owner.id, d.id);
      if (d.current) { session.clear(); connect(); nav("/setup"); return null; }
      await loadDevices();
      return `${d.name} removed.`;
    });
  };

  const active = (devices ?? []).filter((d) => !d.revoked_at);
  const main = isMainPhone();

  const msg = (at: "phones" | "machine") => msgAt === at && <>
    {note && <p className="ok small" role="status">{note}</p>}
    {error && <p className="error small" role="alert">{error}</p>}
  </>;

  return (
    <>
    <section className="card account-card" aria-label="Phones and owner details">
      <div className="card-head">
        <h2>
          <button className="fold-btn" aria-expanded={open} aria-controls="account-body" onClick={toggle}>
            Phones &amp; owner <ChevronDown size={18} className={open ? "fold-open" : ""} />
          </button>
        </h2>
        {!open && devices && <span className="muted small">{active.length} phone{active.length === 1 ? "" : "s"} with access</span>}
      </div>
      {open && (
        <div id="account-body" className="account-body">
          <div className="account-block">
            <h3>Phones with access</h3>
            {devices === null ? <p className="muted small"><Loader2 className="spin" size={14} /> Loading…</p> : (
              <ul className="device-list">
                {active.map((d) => (
                  <li key={d.id}>
                    <Smartphone size={16} aria-hidden />
                    <span><b>{d.name}</b>{d.current && <span className="badge">this phone</span>}
                      <span className="muted small">{d.role === "main" ? "main phone: approves and changes" : "can watch and connect the sensor"} · added {day(d.created_at)}</span></span>
                    {main && d.role === "member" ? (
                      <button className="btn btn-ghost" disabled={busy} onClick={() => remove(d)} aria-label={`Remove ${d.name}`}>
                        <Trash2 size={15} /> Remove
                      </button>
                    ) : <span />}
                  </li>
                ))}
              </ul>
            )}
            {!main ? (
              <p className="muted small">This phone can watch and connect the sensor. Approvals, changes and adding
                phones are done on the main phone.</p>
            ) : code ? (
              <div className="pair-code" role="status">
                <span className="muted small">{codeLeft(code.expires_at, nowMs) === null
                  ? "This code has expired."
                  : `Code for the new phone, one use. Expires in ${codeLeft(code.expires_at, nowMs)} (at ${time(code.expires_at)}).`}</span>
                <strong style={codeLeft(code.expires_at, nowMs) === null ? { textDecoration: "line-through", opacity: 0.5 } : undefined}>{code.code}</strong>
                {codeLeft(code.expires_at, nowMs) === null
                  ? <button className="btn" disabled={busy} onClick={newCode}><Smartphone size={14} /> Get a new code</button>
                  : <button className="btn btn-ghost" onClick={() => void navigator.clipboard?.writeText(code.code)}><Copy size={14} /> Copy</button>}
                <ol className="small muted">
                  <li>On the new phone, open SPANDAN and go to <b>Setup</b>.</li>
                  <li>Tap <b>Join with a code</b>, type this code and the owner's phone number ({last4(owner.phone)}).</li>
                </ol>
              </div>
            ) : (
              <button className="btn" disabled={busy} onClick={newCode}><Smartphone size={15} /> Add another phone</button>
            )}
          </div>

          {main && <>
          <form className="account-block" onSubmit={saveOwner}>
            <h3>Your details</h3>
            <label>Name<input required maxLength={120} value={who.name} onChange={(e) => setWho({ ...who, name: e.target.value })} /></label>
            <div className="row">
              <label>Language
                <select value={who.language} onChange={(e) => setWho({ ...who, language: e.target.value as Language })}>
                  {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.native}{l.code === "en" ? "" : ` · ${l.name}`}</option>)}
                </select>
              </label>
              <label>Spending limit (₹)
                <input type="number" min={0} max={500000} step={100} required value={who.spending_limit_inr}
                  onChange={(e) => setWho({ ...who, spending_limit_inr: Number(e.target.value) })} />
              </label>
            </div>
            <p className="muted small">Phone {last4(owner.phone)}: this number approves repairs, so only SPANDAN support can change it.</p>
            <button className="btn" disabled={busy}>Save my details</button>
          </form>

          </>}

          {msg("phones")}
        </div>
      )}
    </section>

    {main && (
      <section className="card account-card" aria-label="Machine details">
        <div className="card-head">
          <h2>
            <button className="fold-btn" aria-expanded={openM} aria-controls="machine-body" onClick={toggleM}>
              Machine details <ChevronDown size={18} className={openM ? "fold-open" : ""} />
            </button>
          </h2>
          {!openM && <span className="muted small">{machine.name}</span>}
        </div>
        {openM && (
          <div id="machine-body" className="account-body">
          <form className="account-block" onSubmit={saveMachine}>
            <h3>Name and motor</h3>
            <label>Name<input required maxLength={120} value={mc.name} onChange={(e) => setMc({ ...mc, name: e.target.value })} /></label>
            <div className="row">
              <label>Motor speed (RPM)
                <input type="number" min={300} max={6000} required value={mc.motor_rpm} onChange={(e) => setMc({ ...mc, motor_rpm: Number(e.target.value) })} />
              </label>
              <label>Bearing
                <input maxLength={40} value={mc.bearing_model} onChange={(e) => setMc({ ...mc, bearing_model: e.target.value })} />
              </label>
            </div>
            <p className="muted small">Speed and bearing help name the fault. The learned normal vibration is kept.</p>
            <button className="btn" disabled={busy}>Save machine</button>
          </form>

            <div className="account-block">
              <h3>Start again or remove</h3>
              <p className="muted small"><b>Reset data</b> deletes this machine's readings, run hours and learned normal, so it learns again from the start. Past repairs stay.</p>
              <p className="muted small"><b>Remove machine</b> takes it off your list and stops watching it. Its records are kept; SPANDAN support can bring it back.</p>
              <div className="row">
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={resetData}><RotateCcw size={15} /> Reset data</button>
                <button type="button" className="btn btn-ghost danger" disabled={busy} onClick={removeMachine}><Trash2 size={15} /> Remove machine</button>
              </div>
            </div>

            {msg("machine")}
          </div>
        )}
      </section>
    )}
    </>
  );
}
