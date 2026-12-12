/** Pair a machine in three steps: who owns it, which motor, then learn its normal vibration. */
import { ArrowLeft, Check, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Brand, ThemeToggle } from "../components/Shell";
import { ApiError, api, LANGUAGES, session, type Language } from "../lib/api";
import { useMachine } from "../lib/machine";

const STEPS = ["Owner", "Machine", "Start"];

export default function Setup() {
  const nav = useNavigate();
  const [step, setStep] = useState(0);
  const { connect } = useMachine();
  const [backendUp, setBackendUp] = useState<boolean | null>(null);
  const [dbDown, setDbDown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [owner, setOwner] = useState({ name: "", phone: "", language: "kn" as Language, spending_limit_inr: 2000 });
  const [machine, setMachine] = useState({ name: "Main grinder motor", motor_rpm: 2880, bearing_model: "6205-2RS" });

  useEffect(() => {
    // Re-check every 5 s until the server (and its database) answers.
    if (backendUp) return;
    const check = () => api.health()
      .then(() => { setBackendUp(true); setDbDown(false); })
      .catch((e) => { setBackendUp(false); setDbDown(e instanceof ApiError && e.status === 503); });
    if (backendUp === null) void check();
    const t = setInterval(check, 5000);
    return () => clearInterval(t);
  }, [backendUp]);

  async function finish() {
    setBusy(true);
    setError(null);
    try {
      session.clear(); // a new owner is registered with the admin token, not an old device's
      const o = await api.createOwner(owner);
      const m = await api.createMachine({ owner_id: o.id, ...machine, sensor_id: `sim-${crypto.randomUUID().slice(0, 8)}` });
      const device = await api.addDevice(o.id, "Web app");
      session.set({ ownerId: o.id, machineId: m.id, phone: owner.phone, token: device.token });
      connect({ baseline: true }); // the shared sensor switches to the new machine and learns its baseline
      nav("/machine");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const next = (e: FormEvent) => {
    e.preventDefault();
    setStep((s) => s + 1);
  };
  const lang = LANGUAGES.find((l) => l.code === owner.language)!;

  return (
    <>
      <header className="home-top"><Brand /><ThemeToggle /></header>
      <main className="main">
        <div className="setup">
          <aside style={{ display: "grid", gap: 18 }}>
            <div>
              <h1>Set up a machine</h1>
              <p className="muted" style={{ marginTop: 8 }}>Takes about a minute. Nothing is bought or booked without the owner's yes.</p>
            </div>
            <ol className="steps" aria-label="Steps">
              {STEPS.map((s, i) => (
                <li key={s} className={i === step ? "now" : i < step ? "done" : ""} aria-current={i === step ? "step" : undefined}>
                  <span className="n">{i < step ? <Check size={16} /> : i + 1}</span> {s}
                </li>
              ))}
            </ol>
            {backendUp === false && <p className="note error">{dbDown ? "The server is up but its database is down. Start Postgres; this page re-checks by itself." : "The server isn't reachable. Start the backend; this page re-checks by itself."}</p>}
          </aside>

          <div className="panel">
            {step === 0 && (
              <form className="fields" onSubmit={next}>
                <h2>Who owns the mill?</h2>
                <div className="fields-2">
                  <label className="field">Owner's name
                    <input required autoFocus value={owner.name} onChange={(e) => setOwner({ ...owner, name: e.target.value })} placeholder="For example, Ramesh" />
                  </label>
                  <label className="field">Mobile number
                    <input required type="tel" inputMode="tel" pattern="\+?[0-9]{10,13}" value={owner.phone}
                      onChange={(e) => setOwner({ ...owner, phone: e.target.value })} placeholder="+91 98xxx xxxxx" />
                    <span className="hint">Only this number can approve repairs.</span>
                  </label>
                </div>
                <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
                  <legend className="label" style={{ marginBottom: 8, color: "var(--ink)" }}>Language for messages and voice notes</legend>
                  <div className="langs">
                    {LANGUAGES.map((l) => (
                      <button type="button" key={l.code} className="lang" aria-pressed={owner.language === l.code}
                        onClick={() => setOwner({ ...owner, language: l.code })}>
                        <b lang={l.code}>{l.native}</b>
                        {l.code !== "en" && <span>{l.name}</span>}
                      </button>
                    ))}
                  </div>
                </fieldset>
                <label className="field" style={{ maxWidth: 280 }}>Spending limit per repair (₹)
                  <input type="number" min={0} step={100} value={owner.spending_limit_inr}
                    onChange={(e) => setOwner({ ...owner, spending_limit_inr: Number(e.target.value) })} />
                  <span className="hint">Plans above this are never offered.</span>
                </label>
                <div className="btn-row"><button className="btn btn-dark btn-big" type="submit">Next: the machine</button></div>
              </form>
            )}

            {step === 1 && (
              <form className="fields" onSubmit={next}>
                <h2>Which motor gets the sensor?</h2>
                <label className="field">Machine name
                  <input required autoFocus value={machine.name} onChange={(e) => setMachine({ ...machine, name: e.target.value })} />
                </label>
                <div className="fields-2">
                  <label className="field">Motor speed (rpm)
                    <input type="number" min={300} max={6000} value={machine.motor_rpm} onChange={(e) => setMachine({ ...machine, motor_rpm: Number(e.target.value) })} />
                    <span className="hint">On the motor's name plate.</span>
                  </label>
                  <label className="field">Bearing model
                    <input value={machine.bearing_model} onChange={(e) => setMachine({ ...machine, bearing_model: e.target.value })} />
                    <span className="hint">Used to order the right part.</span>
                  </label>
                </div>
                <div className="btn-row">
                  <button type="button" className="btn btn-quiet" onClick={() => setStep(0)}><ArrowLeft size={16} /> Back</button>
                  <button className="btn btn-dark btn-big" type="submit">Next: check and start</button>
                </div>
              </form>
            )}

            {step === 2 && (
              <div className="fields">
                <h2>Check, then start</h2>
                <dl className="facts" style={{ gridTemplateColumns: "1fr 1fr" }}>
                  <div className="fact"><dt>Owner</dt><dd style={{ fontSize: 19 }}>{owner.name}</dd><span className="faint small num">{owner.phone}</span></div>
                  <div className="fact"><dt>Language</dt><dd style={{ fontSize: 19 }} lang={lang.code}>{lang.native}</dd><span className="faint small">{lang.name}</span></div>
                  <div className="fact"><dt>Machine</dt><dd style={{ fontSize: 19 }}>{machine.name}</dd><span className="faint small num">{machine.motor_rpm} rpm, bearing {machine.bearing_model}</span></div>
                  <div className="fact"><dt>Spending limit</dt><dd className="num" style={{ fontSize: 19 }}>₹{owner.spending_limit_inr.toLocaleString("en-IN")}</dd><span className="faint small">per repair</span></div>
                </dl>
                <p className="muted">Next, the sensor learns how this machine normally runs (30 readings). Keep it running as usual.</p>
                {error && <p className="note error">{error}</p>}
                <div className="btn-row">
                  <button type="button" className="btn btn-quiet" onClick={() => setStep(1)} disabled={busy}><ArrowLeft size={16} /> Back</button>
                  <button className="btn btn-primary btn-big" onClick={finish} disabled={busy || backendUp === false}>
                    {busy ? <><Loader2 className="spin" size={18} /> Setting up…</> : "Start learning"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </>
  );
}
