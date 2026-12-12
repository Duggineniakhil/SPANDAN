/**
 * Landing page: what SPANDAN is, why a mill owner cares, how it works and why it can be trusted, then a way in.
 * Millstone look: cool stone, indigo ink, one wheat accent; the pulse line (spandan = pulse) is the signature.
 * Motion is kept to a few moments: the headline, the counters, the live signal and the 3D bearing.
 */
import { Bluetooth, Cpu, Hand, IndianRupee, Magnet, Smartphone, WifiOff } from "lucide-react";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { CloudArt, OwnerArt, PhoneArt, SensorArt } from "../art/Illustrations";
import { BearingStory } from "../components/BearingStory";
import { LiveSignal } from "../components/LiveSignal";
import { CountUp, Reveal, RevealText } from "../components/Motion";
import { DemoPulse } from "../components/Pulse";
import { Brand } from "../components/Shell";
import { LANGUAGES, session } from "../lib/api";
import { MEDIA } from "../media";

const FLOW = [
  { title: "Sense", text: "A ₹1,000 clip-on sensor on the motor sends vibration readings to a phone in the mill.", Art: SensorArt },
  { title: "Notice", text: "The phone learns this machine's normal and spots early changes, even with no internet.", Art: PhoneArt },
  { title: "Plan", text: "The cloud names the fault and the days left. An AI agent gets part prices and a mechanic slot.", Art: CloudArt },
  { title: "Decide", text: "The owner hears the plan in their own language and says yes or no. Nothing happens without it.", Art: OwnerArt },
];

const STORY = [
  { t: "Day 0, 6:10", title: "Vibration changes", text: "A small change on the grinder motor. Nobody can hear it yet." },
  { t: "6:13", title: "The phone notices", text: "Health drops to 41%. The alert is raised on the phone, offline." },
  { t: "6:15", title: "Outer-race wear", text: "The cloud names the fault: 4 to 8 days before it fails." },
  { t: "6:16", title: "A plan is ready", text: "₹1,450 bearing from the nearest dealer, mechanic Ravi on Sunday at 10." },
  { t: "7:02", title: "“ಹೌದು”", text: "The owner says yes in Kannada. Booked for the mill's day off. No lost grinding." },
];

const RULES = [
  { k: "Done for you", tone: "plain", items: ["Watch every reading", "Send alerts", "Ask dealers for prices", "Find a free mechanic slot"] },
  { k: "Only with your yes", tone: "wheat", items: ["Order the part, within your limit", "Book the mechanic", "Stop the machine for the repair"] },
  { k: "Never", tone: "bad", items: ["Pay anyone", "Start or stop the machine by itself", "Invent a price"] },
];

const PROMISES = [
  { icon: <Hand size={22} />, title: "Nothing without your yes", text: "Only the owner's own number can approve. No reply in 48 hours and the plan simply expires." },
  { icon: <IndianRupee size={22} />, title: "Real prices, your limit", text: "Prices come from dealers' quotes, never from the AI, and no plan goes over your spending limit." },
  { icon: <WifiOff size={22} />, title: "Keeps watching offline", text: "The phone checks every reading itself, keeps 30 days, and uploads when the network is back." },
];

const KIT = [
  { icon: <Cpu size={20} />, name: "ESP32 board", note: "Bluetooth built in", price: "₹400" },
  { icon: <Magnet size={20} />, name: "ADXL345 sensor on a magnet", note: "3,200 readings a second, no drilling", price: "₹350" },
  { icon: <Bluetooth size={20} />, name: "Box, cable, power", note: "Mains power, no battery to change", price: "₹250" },
  { icon: <Smartphone size={20} />, name: "The owner's Android phone", note: "Android 9+, already in the mill", price: "₹0" },
];

const PROOF = [
  { n: 94.5, d: 1, suffix: "%", label: "of alerts named the right bearing fault", src: "CWRU lab data, tested one motor load at a time" },
  { n: 20, d: 0, suffix: " / 20", label: "repair plans right, 0 unsafe", src: "20 scripted breakdowns, real AI models" },
  { n: 80, d: 0, suffix: " / 80", label: "spoken yes/no replies understood", src: "Kannada and Hindi, with mill noise; real voices next" },
];

const MARQUEE = LANGUAGES.map((l) => l.native);

export default function Home() {
  const paired = session.get() != null;
  const [stage, setStage] = useState("Healthy bearing");
  const [videoOk, setVideoOk] = useState(true);
  const onPhase = useCallback((worn: number) => {
    setStage(worn > 0.6 ? "Worn bearing: repair soon" : worn > 0.28 ? "Early wear: SPANDAN notices here" : "Healthy bearing");
  }, []);
  const start = paired ? "/machine" : "/setup";
  const startLabel = paired ? "Open my machine" : "Set up a machine";

  return (
    <>
      <header className="home-top">
        <Brand />
        <nav aria-label="Main" className="home-nav">
          <a href="#how" className="hide-sm">How it works</a>
          <a href="#bearing" className="hide-sm">Inside the bearing</a>
          <a href="#trust" className="hide-sm">Trust</a>
          <Link to="/fleet" className="hide-sm">Fleet</Link>
          <Link to={start} className="btn btn-dark">{startLabel}</Link>
        </nav>
      </header>

      <main className="home">
        {/* ---------- hero ---------- */}
        <section className="hero">
          <div className="video-hero">
            {videoOk && (
              <video className="video-hero-media" autoPlay muted loop playsInline poster={MEDIA.heroPoster}
                onError={() => setVideoOk(false)} aria-hidden>
                <source src={MEDIA.heroVideo} type="video/mp4" onError={() => setVideoOk(false)} />
              </video>
            )}
            <div className="video-hero-shade" />
            <span className="video-hero-credit">{MEDIA.credits[0]}</span>
            <div className="video-hero-body">
              <span className="hero-kicker">Predictive maintenance for small flour mills</span>
              <h1><RevealText text="Hear a bearing wear out weeks before it stops the mill." /></h1>
              <div className="readout num" aria-label="Example live reading">
                <span>RMS 0.21 g</span><span>Kurtosis 3.04</span><span>1× 48.0 Hz</span><span>BPFO 172.1 Hz</span><b>Health 96%</b>
              </div>
            </div>
          </div>
          <div>
            <div className="hero-pulse"><DemoPulse onPhase={onPhase} /></div>
            <div className="hero-legend"><span>A motor's vibration</span><span>{stage}</span></div>
          </div>
          <div className="hero-foot">
            <p className="lede">SPANDAN listens to a small flour mill's motor, spots trouble early, and brings the owner a repair plan with real prices. The owner decides with one word.</p>
            <div className="btn-row">
              <Link to={start} className="btn btn-primary btn-big">{startLabel}</Link>
              <a href="#live" className="btn btn-big">Watch it work</a>
            </div>
          </div>
        </section>
      </main>

      {/* ---------- languages strip ---------- */}
      <div className="lang-strip" aria-label="Messages and voice notes in 11 languages">
        <div className="lang-strip-track" aria-hidden>
          {[...MARQUEE, ...MARQUEE, ...MARQUEE].map((w, i) => <span key={i}>{w}</span>)}
        </div>
      </div>

      <main className="home">
        {/* ---------- problem ---------- */}
        <section className="section problem" aria-labelledby="problem">
          <h2 id="problem" className="statement">
            Small mills run their machines until something breaks. Then the grinding stops for days while someone finds a
            mechanic and buys the part in town, at emergency prices.
          </h2>
          <div className="stats">
            <div className="stat"><b className="num"><CountUp to={4} />–<CountUp to={8} /><small> days</small></b><span>warning before the bearing fails</span></div>
            <div className="stat"><b className="num">₹<CountUp to={1450} /></b><span>a planned repair, not an emergency one</span></div>
            <div className="stat"><b className="num"><CountUp to={0} /><small> actions</small></b><span>taken without the owner's yes</span></div>
          </div>
        </section>

        {/* ---------- how ---------- */}
        <section className="section" id="how" aria-labelledby="how-h">
          <h2 id="how-h">From a change in vibration to a booked mechanic</h2>
          <ol className="flow flow-art">
            {FLOW.map(({ title, text, Art }, i) => (
              <li key={title}>
                <Reveal delay={i * 0.08}>
                  <Art className="flow-art-img" />
                  <span className="step">Step {i + 1}</span>
                  <h3>{title}</h3>
                  <p className="muted">{text}</p>
                </Reveal>
              </li>
            ))}
          </ol>
        </section>

        {/* ---------- live ---------- */}
        <section className="section" id="live" aria-labelledby="live-h">
          <h2 id="live-h">Watch a bearing wear out</h2>
          <p className="muted section-lede">The real detection running in your browser on a simulated bearing: healthy, then the outer race wears, then it is repaired.</p>
          <LiveSignal />
        </section>

        {/* ---------- bearing (3D) ---------- */}
        <div id="bearing"><BearingStory /></div>

        {/* ---------- story ---------- */}
        <section className="section" aria-labelledby="story">
          <h2 id="story">One breakdown, prevented</h2>
          <ol className="story">
            {STORY.map((s, i) => (
              <li key={s.t}>
                <Reveal delay={i * 0.1}>
                  <span className="story-time num">{s.t}</span>
                  <h3>{s.title}</h3>
                  <p className="muted">{s.text}</p>
                </Reveal>
              </li>
            ))}
          </ol>
          <p className="small muted">An illustrative morning at one flour mill.</p>
        </section>

        {/* ---------- control ---------- */}
        <section className="section" id="trust" aria-labelledby="trust-h">
          <h2 id="trust-h">The owner stays in charge</h2>
          <div className="rules">
            {RULES.map((r) => (
              <div key={r.k} className={`rule rule-${r.tone}`}>
                <h3>{r.k}</h3>
                <ul>{r.items.map((it) => <li key={it}>{it}</li>)}</ul>
              </div>
            ))}
          </div>
          <div className="promise">
            {PROMISES.map((p) => (
              <div key={p.title} className="panel">{p.icon}<h3>{p.title}</h3><p className="muted">{p.text}</p></div>
            ))}
          </div>
        </section>

        {/* ---------- hardware ---------- */}
        <section className="section kit" aria-labelledby="kit">
          <div>
            <h2 id="kit">About ₹1,000 of hardware. No new screen.</h2>
            <p className="muted section-lede">A clip-on sensor on the motor's bearing housing, and the phone the owner already has.</p>
            <ul className="kit-list">
              {KIT.map((k) => (
                <li key={k.name}>{k.icon}<span><b>{k.name}</b><span className="muted">{k.note}</span></span><span className="num">{k.price}</span></li>
              ))}
            </ul>
          </div>
          <SensorArt className="kit-art" />
        </section>

        {/* ---------- proof ---------- */}
        <section className="section" aria-labelledby="proof">
          <h2 id="proof">Tested, with honest numbers</h2>
          <div className="proof">
            {PROOF.map((p) => (
              <div key={p.label} className="proof-item">
                <b className="num">{p.d ? p.n.toFixed(p.d) : <CountUp to={p.n} />}{p.suffix}</b>
                <span>{p.label}</span>
                <small className="muted">{p.src}</small>
              </div>
            ))}
          </div>
          <p className="small muted">Not yet tested on a working mill: that is the next step.</p>
        </section>

        {/* ---------- languages ---------- */}
        <section className="section" aria-labelledby="langs">
          <h2 id="langs">Messages and voice notes in 11 languages</h2>
          <div className="lang-cloud">
            {LANGUAGES.map((l) => <span key={l.code} lang={l.code}>{l.native}</span>)}
          </div>
        </section>

        {/* ---------- closing ---------- */}
        <section className="closing">
          <h2>Pair your first machine in a minute.</h2>
          <p>Add the owner and the motor. The sensor learns how it normally runs, then keeps watch.</p>
          <Link to={start} className="btn btn-primary btn-big">{startLabel}</Link>
        </section>
      </main>

      <footer className="home-foot">
        <Brand />
        <nav aria-label="Pages">
          <Link to="/machine">My machine</Link>
          <Link to="/signals">Signals</Link>
          <Link to="/fleet">Fleet</Link>
          <Link to="/mechanic">Mechanic</Link>
          <Link to="/setup">Setup</Link>
        </nav>
        <p className="small muted">Team CREED, Amrita Vishwa Vidyapeetham · Tech4Bharat 2026 · {MEDIA.credits.join(", ")}</p>
      </footer>
    </>
  );
}
