/** Mechanic accounts: welcome, sign up, log in, forgot password. Tokens live in api.mechanicSession (not the owner's). */
import { motion } from "framer-motion";
import { ArrowLeft, Eye, EyeOff, Loader2, LocateFixed, LogIn, UserPlus, Wrench } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import ServiceMap from "../components/ServiceMap";
import { api, mechanicSession, type MechanicAuth } from "../lib/api";
import { DEFAULT_SHOP, SKILLS } from "../lib/mechanicJoin";
import { DAY_NAMES, loginMessage, openRolePicker, setRole, validateReset, validateSignup, type SignupForm } from "../lib/role";

function useSignedIn() {
  const nav = useNavigate();
  return (r: MechanicAuth) => { mechanicSession.set(r); setRole("mechanic"); nav("/mechanic"); };
}

function Shell({ kicker, title, sub, children }: { kicker: string; title: string; sub?: string; children: ReactNode }) {
  return (
    <div className="page auth-page">
      <motion.div className="auth-box" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <span className="kicker">{kicker}</span>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
        {children}
      </motion.div>
    </div>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <label className={error ? "has-error" : ""}>
      {label}
      {children}
      {error && <span className="field-error" role="alert">{error}</span>}
    </label>
  );
}

function PasswordInput({ value, onChange, autoComplete, id }: { value: string; onChange: (v: string) => void; autoComplete: string; id?: string }) {
  const [show, setShow] = useState(false);
  return (
    <span className="pw">
      <input id={id} type={show ? "text" : "password"} value={value} autoComplete={autoComplete} onChange={(e) => onChange(e.target.value)} />
      <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
    </span>
  );
}

export function MechanicWelcome() {
  return (
    <Shell kicker="Mechanic" title="Repair jobs from flour mills near you" sub="Log in to see your jobs, or sign up to start getting them.">
      <div className="auth-stack">
        <Link to="/mechanic/login" className="btn btn-primary wide"><LogIn size={18} /> Log in</Link>
        <Link to="/mechanic/signup" className="btn btn-ghost wide"><UserPlus size={18} /> Sign up as a mechanic</Link>
        <Link to="/mechanic/demo" className="btn btn-ghost wide">Demo: skip login</Link>
        <Link to="/mechanic/join" className="muted small">How do I get jobs?</Link>
        <p className="muted small">Mill owner instead? <button type="button" className="auth-link" onClick={openRolePicker}>Switch</button></p>
      </div>
    </Shell>
  );
}

export function MechanicLogin() {
  const signedIn = useSignedIn();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // set when the home page sent the mechanic here (e.g. a suspended account)
  const [error, setError] = useState<string | null>((useLocation().state as { notice?: string } | null)?.notice ?? null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) { setError("Enter your email and password"); return; }
    setBusy(true); setError(null);
    try { signedIn(await api.mechanicLogin(email.trim().toLowerCase(), password)); }
    catch (err) { setError(loginMessage(err)); }
    finally { setBusy(false); }
  }

  return (
    <Shell kicker="Mechanic · log in" title="Welcome back">
      <form className="card form" onSubmit={submit} noValidate>
        <Field label="Email"><input value={email} type="email" autoComplete="email" autoCapitalize="none" onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><PasswordInput value={password} onChange={setPassword} autoComplete="current-password" /></Field>
        {error && <p className="error small" role="alert">{error}</p>}
        <button className="btn btn-primary wide" disabled={busy}>{busy ? <Loader2 size={16} className="spin" /> : <LogIn size={16} />} Log in</button>
        <p className="small auth-links"><Link to="/mechanic/forgot">Forgot password?</Link><Link to="/mechanic/signup">Sign up</Link></p>
      </form>
    </Shell>
  );
}

export function MechanicForgot() {
  const signedIn = useSignedIn();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function ask(e: FormEvent) {
    e.preventDefault();
    if (!email.trim()) { setError("Enter your email"); return; }
    setBusy(true); setError(null);
    try { await api.mechanicForgot(email.trim().toLowerCase()); setSent(true); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function reset(e: FormEvent) {
    e.preventDefault();
    const bad = validateReset(code, password);
    if (bad) { setError(bad); return; }
    setBusy(true); setError(null);
    try { signedIn(await api.mechanicReset(email.trim().toLowerCase(), code.trim(), password)); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <Shell kicker="Mechanic · password" title="Forgot your password?">
      {!sent ? (
        <form className="card form" onSubmit={ask} noValidate>
          <Field label="Email"><input value={email} type="email" autoCapitalize="none" onChange={(e) => setEmail(e.target.value)} /></Field>
          {error && <p className="error small" role="alert">{error}</p>}
          <button className="btn btn-primary wide" disabled={busy}>{busy && <Loader2 size={16} className="spin" />} Send me a code</button>
          <p className="small auth-links"><Link to="/mechanic/login"><ArrowLeft size={14} /> Back to log in</Link></p>
        </form>
      ) : (
        <form className="card form" onSubmit={reset} noValidate>
          <p className="notice">If an account uses that email, we sent a 6-digit code to it. No email? Call SPANDAN support for a code.</p>
          <Field label="6-digit code"><input value={code} inputMode="numeric" maxLength={6} autoComplete="one-time-code" onChange={(e) => setCode(e.target.value)} /></Field>
          <Field label="New password"><PasswordInput value={password} onChange={setPassword} autoComplete="new-password" /></Field>
          {error && <p className="error small" role="alert">{error}</p>}
          <button className="btn btn-primary wide" disabled={busy}>{busy && <Loader2 size={16} className="spin" />} Set password and log in</button>
        </form>
      )}
    </Shell>
  );
}

export function MechanicSignup() {
  const signedIn = useSignedIn();
  const [f, setF] = useState({
    name: "", phone: "", password: "", email: "", area: "", lat: "", lng: "", radius: 15,
    skills: ["bearing", "general"], rate: 450, days: [0, 1, 2, 3, 4, 5], from: "09:00", to: "18:00",
  });
  const [tried, setTried] = useState(false);
  const [locating, setLocating] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF((o) => ({ ...o, ...patch }));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const lat = parseFloat(f.lat), lng = parseFloat(f.lng);
  const located = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  const form: SignupForm = { ...f, days: f.days, located };
  const errors = tried ? validateSignup(form) : {};

  function locate() {
    if (!navigator.geolocation) { setLocating("This browser can't share its location. Type it below."); return; }
    setLocating("Finding your shop…");
    navigator.geolocation.getCurrentPosition(
      (pos) => { set({ lat: pos.coords.latitude.toFixed(5), lng: pos.coords.longitude.toFixed(5) }); setLocating("Shop location set from this device."); },
      () => setLocating("Location not shared. Type your latitude and longitude below."),
      { timeout: 10_000 },
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (Object.keys(validateSignup(form)).length) return;
    setBusy(true); setError(null);
    try {
      const profile = {
        phone: f.phone.replace(/[\s-]/g, ""), area: f.area.trim(), lat, lng, radius_km: f.radius,
        skills: f.skills, rate_inr: f.rate, hours: { days: [...f.days].sort(), start: f.from, end: f.to },
      };
      signedIn(await api.mechanicRegister({ ...profile, name: f.name.trim(), email: f.email.trim().toLowerCase(), password: f.password }));
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="page join-page auth-signup">
      <header className="monitor-head">
        <div>
          <span className="kicker">Mechanic · sign up</span>
          <h1>Join SPANDAN as a mechanic</h1>
          <p className="muted small">Get repair jobs from flour mills near your shop. You choose how far you travel, what you repair and when you work.</p>
        </div>
        <Link to="/mechanic/welcome" className="btn btn-ghost"><ArrowLeft size={16} /> Back</Link>
      </header>
      <div className="join-grid">
        <form className="card form" onSubmit={submit} noValidate>
          <h2>You</h2>
          <Field label="Your name" error={errors.name}><input value={f.name} autoComplete="name" onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Manjunath" /></Field>
          <Field label="Email (you log in with it)" error={errors.email}><input value={f.email} type="email" autoComplete="email" autoCapitalize="none" onChange={(e) => set({ email: e.target.value })} /></Field>
          <Field label="Mobile number" error={errors.phone}><input value={f.phone} type="tel" inputMode="tel" autoComplete="tel" onChange={(e) => set({ phone: e.target.value })} placeholder="+91 98xxxxxxxx" /></Field>
          <Field label="Password" error={errors.password}><PasswordInput value={f.password} onChange={(v) => set({ password: v })} autoComplete="new-password" /></Field>

          <h2>Where you work</h2>
          <Field label="Shop area or town" error={errors.area}><input value={f.area} onChange={(e) => set({ area: e.target.value })} placeholder="e.g. Hebbal, Mysuru" /></Field>
          <button type="button" className="btn btn-ghost" onClick={locate}><LocateFixed size={16} /> Use my shop's location</button>
          {locating && <p className="muted small">{locating}</p>}
          <div className="row">
            <Field label="Latitude"><input value={f.lat} inputMode="decimal" onChange={(e) => set({ lat: e.target.value })} placeholder={String(DEFAULT_SHOP.lat)} /></Field>
            <Field label="Longitude"><input value={f.lng} inputMode="decimal" onChange={(e) => set({ lng: e.target.value })} placeholder={String(DEFAULT_SHOP.lng)} /></Field>
          </div>
          {errors.located && <p className="field-error" role="alert">{errors.located}</p>}
          <label>Service radius: {f.radius} km
            <input type="range" min={2} max={30} value={f.radius} onChange={(e) => set({ radius: Number(e.target.value) })} />
          </label>

          <h2>What you repair</h2>
          <div className="join-chips" role="group" aria-label="Skills">
            {SKILLS.map((s) => (
              <button type="button" key={s.id} aria-pressed={f.skills.includes(s.id)} className={f.skills.includes(s.id) ? "on" : ""}
                onClick={() => set({ skills: toggle(f.skills, s.id) })}>{s.label}</button>
            ))}
          </div>
          {errors.skills && <p className="field-error" role="alert">{errors.skills}</p>}
          <Field label="Visit charge (₹)" error={errors.rate}><input type="number" inputMode="numeric" min={100} step={50} value={f.rate} onChange={(e) => set({ rate: Number(e.target.value) })} /></Field>

          <h2>When you work</h2>
          <div className="join-chips" role="group" aria-label="Working days">
            {DAY_NAMES.map((d, i) => (
              <button type="button" key={d} aria-pressed={f.days.includes(i)} className={f.days.includes(i) ? "on" : ""}
                onClick={() => set({ days: toggle(f.days, i) })}>{d}</button>
            ))}
          </div>
          {errors.days && <p className="field-error" role="alert">{errors.days}</p>}
          <div className="row">
            <Field label="From"><input type="time" value={f.from} onChange={(e) => set({ from: e.target.value })} /></Field>
            <Field label="To" error={errors.to}><input type="time" value={f.to} onChange={(e) => set({ to: e.target.value })} /></Field>
          </div>

          {error && <p className="error small" role="alert">{error}</p>}
          <div className="sticky-actions">
            <button className="btn btn-primary wide" disabled={busy}>{busy ? <Loader2 size={16} className="spin" /> : <Wrench size={16} />} Create my account</button>
          </div>
          <p className="small auth-links">Already have an account? <Link to="/mechanic/login">Log in</Link></p>
        </form>
        <div className="join-side"><ServiceMap shopAt={located ? { lat, lng } : DEFAULT_SHOP} radius={f.radius} /></div>
      </div>
    </div>
  );
}
