/**
 * How jobs reach a mechanic (try your area; nothing is saved; real sign-up is /mechanic/signup): how a mechanic joins SPANDAN (shop location, service radius, skills, rate,
 * working hours) and how jobs reach them. Nothing is saved; the sandbox mechanics on /mechanic stand in for now.
 */
import { motion } from "framer-motion";
import { ArrowLeft, BadgeCheck, CalendarClock, ClipboardCheck, IndianRupee, LocateFixed, MapPin, Radar, Wrench } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import ServiceMap from "../components/ServiceMap";
import { DEFAULT_SHOP, EXAMPLE_MILLS, millsInRange, SKILLS, type Point } from "../lib/mechanicJoin";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const STEPS = [
  { icon: Radar, title: "A mill in your radius has a problem", text: "The sensor on a flour mill motor notices unusual vibration and the cloud names the likely fault." },
  { icon: CalendarClock, title: "SPANDAN offers your free slot", text: "Only mechanics with the right skill whose radius covers the mill are offered, nearest and earliest first." },
  { icon: BadgeCheck, title: "The owner says yes", text: "Nothing is booked without the owner's yes. Then the job appears on your Mechanic page with the pay." },
  { icon: Wrench, title: "You check the machine first", text: "The diagnosis is a guess: the part is ordered only after you confirm the fault on the machine." },
  { icon: ClipboardCheck, title: "File the job card", text: "Say what was really wrong and what you replaced. The machine learns its new normal, and you get paid." },
];

interface Profile {
  name: string; shop: string; phone: string; rate: number; radius: number;
  skills: string[]; days: string[]; from: string; to: string;
}

export default function MechanicJoin() {
  const [p, setP] = useState<Profile>({
    name: "", shop: "", phone: "", rate: 450, radius: 15, skills: ["bearing", "general"],
    days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], from: "09:00", to: "18:00",
  });
  const [shopAt, setShopAt] = useState<Point>(DEFAULT_SHOP);
  const [locating, setLocating] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const inRange = useMemo(() => millsInRange(shopAt, p.radius, EXAMPLE_MILLS), [shopAt, p.radius]);
  const set = (patch: Partial<Profile>) => { setP({ ...p, ...patch }); setDone(false); };
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  function locate() {
    if (!navigator.geolocation) { setLocating("This browser can't share its location."); return; }
    setLocating("Finding your shop…");
    navigator.geolocation.getCurrentPosition(
      (pos) => { setShopAt({ lat: pos.coords.latitude, lng: pos.coords.longitude }); setLocating("Shop location set from this device."); setDone(false); },
      () => setLocating("Location not shared: the preview uses Mysuru."),
      { timeout: 10_000 },
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setDone(true);
  }

  return (
    <div className="page join-page">
      <header className="monitor-head">
        <div>
          <span className="kicker">How jobs reach you · try your area</span>
          <h1>Join SPANDAN as a mechanic</h1>
          <p className="muted small">Get repair jobs from flour mills near your shop. You choose how far you travel, what you repair and when you work.</p>
        </div>
        <Link to="/mechanic" className="btn btn-ghost"><ArrowLeft size={16} /> Mechanic jobs</Link>
      </header>

      <div className="join-grid">
        <motion.form className="card form" onSubmit={submit} initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }}>
          <h2>You and your shop</h2>
          <label>Your name<input required value={p.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Manjunath" /></label>
          <div className="row">
            <label>Shop name<input value={p.shop} onChange={(e) => set({ shop: e.target.value })} placeholder="e.g. Sri Ganesh Motor Works" /></label>
            <label>Phone<input required pattern="\+?[0-9]{10,13}" value={p.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="+91 98xxxxxxxx" /></label>
          </div>

          <h2>Where you work</h2>
          <button type="button" className="btn btn-ghost" onClick={locate}><LocateFixed size={16} /> Use my shop's location</button>
          {locating && <p className="muted small">{locating}</p>}
          <label>Service radius: {p.radius} km
            <input type="range" min={2} max={30} value={p.radius} onChange={(e) => set({ radius: Number(e.target.value) })} />
          </label>

          <h2>What you repair</h2>
          <div className="join-chips" role="group" aria-label="Skills">
            {SKILLS.map((s) => (
              <button type="button" key={s.id} aria-pressed={p.skills.includes(s.id)} className={p.skills.includes(s.id) ? "on" : ""}
                onClick={() => set({ skills: toggle(p.skills, s.id) })}>{s.label}</button>
            ))}
          </div>
          <label>Visit charge (₹)<input type="number" min={100} step={50} value={p.rate} onChange={(e) => set({ rate: Number(e.target.value) })} /></label>

          <h2>When you work</h2>
          <div className="join-chips" role="group" aria-label="Working days">
            {DAYS.map((d) => (
              <button type="button" key={d} aria-pressed={p.days.includes(d)} className={p.days.includes(d) ? "on" : ""}
                onClick={() => set({ days: toggle(p.days, d) })}>{d}</button>
            ))}
          </div>
          <div className="row">
            <label>From<input type="time" value={p.from} onChange={(e) => set({ from: e.target.value })} /></label>
            <label>To<input type="time" value={p.to} onChange={(e) => set({ to: e.target.value })} /></label>
          </div>

          <button className="btn btn-primary wide" disabled={p.skills.length === 0 || p.days.length === 0}>See my profile</button>
          <p className="muted small">This only shows which mills you would cover; nothing is saved. <Link to="/mechanic/signup">Sign up as a mechanic</Link> to get jobs.</p>
        </motion.form>

        <div className="join-side">
          <ServiceMap shopAt={shopAt} radius={p.radius} />

          {done && (
            <motion.section className="card join-profile" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} aria-label="Your profile">
              <span className="kicker">How mill owners see you</span>
              <h2>{p.name || "Your name"}{p.shop ? ` · ${p.shop}` : ""}</h2>
              <ul className="join-facts">
                <li><Wrench size={15} /> {p.skills.map((s) => SKILLS.find((k) => k.id === s)?.label).join(", ")}</li>
                <li><IndianRupee size={15} /> ₹{p.rate.toLocaleString("en-IN")} a visit</li>
                <li><MapPin size={15} /> Comes up to {p.radius} km: {inRange.length} example mills in reach</li>
                <li><CalendarClock size={15} /> {p.days.join(", ")} · {p.from}–{p.to}</li>
              </ul>
              <p className="muted small">Owners also see your distance from their mill and your phone number, so they can call you when SPANDAN couldn't make a plan.</p>
            </motion.section>
          )}
        </div>
      </div>

      <section className="join-steps" aria-label="How you get jobs">
        <h2>How you get jobs</h2>
        <ol>
          {STEPS.map((s, i) => (
            <li key={s.title} className="card">
              <span className="join-step-no">{i + 1}</span>
              <s.icon size={20} />
              <b>{s.title}</b>
              <p className="muted small">{s.text}</p>
            </li>
          ))}
        </ol>
        <p className="muted small">Jobs come only from mills inside your service radius, matched by skill, rating, distance, your free time and your charge.</p>
      </section>
    </div>
  );
}
