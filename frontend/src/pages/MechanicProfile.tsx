/** The signed-in mechanic's profile: rate, skills, radius, hours, email. Log out. */
import { Check, Loader2, LogOut } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { Stars } from "../components/Stars";
import { api, mechanicSession, type MechanicMe } from "../lib/api";
import { SKILLS } from "../lib/mechanicJoin";
import { DAY_NAMES, EMAIL_RE, mechanicLogout, useRole } from "../lib/role";

export default function MechanicProfile() {
  const role = useRole();
  const nav = useNavigate();
  const [me, setMe] = useState<MechanicMe | null>(mechanicSession.get()?.mechanic ?? null);
  const [f, setF] = useState<{ rate: number; radius: number; skills: string[]; days: number[]; from: string; to: string; email: string; area: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const fill = (m: MechanicMe) => setF({ rate: m.rate_inr, radius: m.radius_km, skills: m.skills, days: m.hours.days, from: m.hours.start, to: m.hours.end, email: m.email ?? "", area: m.area });
  useEffect(() => {
    api.mechanicMe().then((m) => { setMe(m); fill(m); }).catch((e) => setMsg({ ok: false, text: (e as Error).message }));
  }, []);

  if (role !== "mechanic" || !mechanicSession.get()) return <Navigate to="/mechanic" replace />;
  if (!me || !f) return <div className="page">{msg ? <p className="error">{msg.text}</p> : <div className="loader" />}</div>;
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const toggle = <T,>(l: T[], v: T) => (l.includes(v) ? l.filter((x) => x !== v) : [...l, v]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!f || !me) return;
    const bad = f.skills.length === 0 ? "Pick at least one skill" : f.days.length === 0 ? "Pick at least one working day"
      : !(f.rate >= 100) ? "Visit charge is at least ₹100" : f.to <= f.from ? "Closing time must be after opening time"
      : !EMAIL_RE.test(f.email.trim()) ? "Enter a valid email" : !f.area.trim() ? "Enter your area" : null;
    if (bad) { setMsg({ ok: false, text: bad }); return; }
    setBusy(true); setMsg(null);
    try {
      const m = await api.updateMechanic(me.id, {
        rate_inr: f.rate, radius_km: f.radius, skills: f.skills, email: f.email.trim().toLowerCase(), area: f.area.trim(),
        hours: { days: [...f.days].sort(), start: f.from, end: f.to },
      });
      setMe(m); mechanicSession.set({ token: mechanicSession.get()!.token, mechanic: m });
      setMsg({ ok: true, text: "Saved." });
    } catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
    finally { setBusy(false); }
  }

  return (
    <div className="page join-page">
      <header className="monitor-head">
        <div>
          <span className="kicker">Mechanic · profile</span>
          <h1>{me.name}</h1>
          <p className="muted small">{me.phone} · {me.email}</p>
          <Stars value={me.rating_avg} count={me.rating_count} />
        </div>
      </header>
      <form className="card form profile-form" onSubmit={save} noValidate>
        <label>Shop area<input value={f.area} onChange={(e) => set({ area: e.target.value })} /></label>
        <label>Email<input type="email" value={f.email} autoCapitalize="none" onChange={(e) => set({ email: e.target.value })} /></label>
        <label>Visit charge (₹)<input type="number" inputMode="numeric" min={100} step={50} value={f.rate} onChange={(e) => set({ rate: Number(e.target.value) })} /></label>
        <label>Service radius: {f.radius} km<input type="range" min={2} max={30} value={f.radius} onChange={(e) => set({ radius: Number(e.target.value) })} /></label>
        <h2>What you repair</h2>
        <div className="join-chips" role="group" aria-label="Skills">
          {SKILLS.map((s) => (
            <button type="button" key={s.id} aria-pressed={f.skills.includes(s.id)} className={f.skills.includes(s.id) ? "on" : ""} onClick={() => set({ skills: toggle(f.skills, s.id) })}>{s.label}</button>
          ))}
        </div>
        <h2>When you work</h2>
        <div className="join-chips" role="group" aria-label="Working days">
          {DAY_NAMES.map((d, i) => (
            <button type="button" key={d} aria-pressed={f.days.includes(i)} className={f.days.includes(i) ? "on" : ""} onClick={() => set({ days: toggle(f.days, i) })}>{d}</button>
          ))}
        </div>
        <div className="row">
          <label>From<input type="time" value={f.from} onChange={(e) => set({ from: e.target.value })} /></label>
          <label>To<input type="time" value={f.to} onChange={(e) => set({ to: e.target.value })} /></label>
        </div>
        {msg && <p className={msg.ok ? "notice small" : "error small"} role="alert">{msg.text}</p>}
        <div className="sticky-actions">
          <button className="btn btn-primary wide" disabled={busy}>{busy ? <Loader2 size={16} className="spin" /> : <Check size={16} />} Save changes</button>
        </div>
        <button type="button" className="btn btn-ghost wide" onClick={() => void mechanicLogout().then(() => nav("/"))}><LogOut size={16} /> Log out</button>
      </form>
    </div>
  );
}
