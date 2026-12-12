/** What SPANDAN is, in one screen and four steps, with a way in. */
import { Hand, IndianRupee, WifiOff } from "lucide-react";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { BearingStory } from "../components/BearingStory";
import { LiveSignal } from "../components/LiveSignal";
import { DemoPulse } from "../components/Pulse";
import { Brand } from "../components/Shell";
import { LANGUAGES, session } from "../lib/api";
import { MEDIA } from "../media";

const FLOW = [
  { title: "Sense", text: "A ₹1,000 clip-on sensor on the motor sends vibration readings to a phone in the mill." },
  { title: "Notice", text: "The phone learns this machine's normal and spots early changes, even with no internet." },
  { title: "Plan", text: "The cloud names the fault and the days left. An AI agent gets part prices and a mechanic slot." },
  { title: "Decide", text: "The owner hears the plan in their own language and says yes or no. Nothing happens without it." },
];

const PROMISES = [
  { icon: <Hand size={22} />, title: "Nothing without your yes", text: "Only the owner's own number can approve. No reply in 48 hours and the plan simply expires." },
  { icon: <IndianRupee size={22} />, title: "Real prices, your limit", text: "Prices come from dealers' quotes, never from the AI, and no plan goes over your spending limit." },
  { icon: <WifiOff size={22} />, title: "Keeps watching offline", text: "The phone checks every reading itself and uploads when the network is back." },
];

export default function Home() {
  const paired = session.get() != null;
  const [stage, setStage] = useState("Healthy bearing");
  const [videoOk, setVideoOk] = useState(true);
  const onPhase = useCallback((worn: number) => {
    setStage(worn > 0.6 ? "Worn bearing: repair soon" : worn > 0.28 ? "Early wear: SPANDAN notices here" : "Healthy bearing");
  }, []);

  return (
    <>
      <header className="home-top">
        <Brand />
        <nav aria-label="Main">
          <Link to="/fleet" className="btn btn-quiet hide-sm">Fleet</Link>
          <Link to={paired ? "/machine" : "/setup"} className="btn btn-dark">{paired ? "Open my machine" : "Set up a machine"}</Link>
        </nav>
      </header>

      <main className="home">
        <section className="hero">
          <div className="video-hero">
            {videoOk && (
              <video className="video-hero-media" autoPlay muted loop playsInline poster={MEDIA.heroPoster}
                onError={() => setVideoOk(false)} aria-hidden>
                <source src={MEDIA.heroVideo} type="video/mp4" onError={() => setVideoOk(false)} />
              </video>
            )}
            <div className="video-hero-shade" />
            <h1>Hear a bearing wear out weeks before it stops the mill.</h1>
            <span className="video-hero-credit">{MEDIA.credits[0]}</span>
          </div>
          <div>
            <div className="hero-pulse"><DemoPulse onPhase={onPhase} /></div>
            <div className="hero-legend"><span>A motor's vibration</span><span>{stage}</span></div>
          </div>
          <div className="hero-foot">
            <p className="lede">SPANDAN listens to a small flour mill's motor, spots trouble early, and brings the owner a repair plan with real prices. The owner decides with one word.</p>
            <div className="btn-row">
              <Link to={paired ? "/machine" : "/setup"} className="btn btn-primary btn-big">{paired ? "Open my machine" : "Set up a machine"}</Link>
              <Link to="/fleet" className="btn btn-big">See every machine</Link>
            </div>
          </div>
        </section>

        <section className="section" aria-labelledby="how">
          <h2 id="how">From a change in vibration to a booked mechanic</h2>
          <ol className="flow">
            {FLOW.map((f, i) => (
              <li key={f.title}>
                <span className="step">Step {i + 1}</span>
                <h3>{f.title}</h3>
                <p className="muted">{f.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="section" aria-labelledby="live">
          <h2 id="live">Watch a bearing wear out</h2>
          <p className="muted section-lede">The real detection running in your browser on a simulated bearing: healthy, then the outer race wears, then it is repaired.</p>
          <LiveSignal />
        </section>

        <BearingStory />

        <section className="section" aria-labelledby="trust">
          <h2 id="trust">The owner stays in charge</h2>
          <div className="promise">
            {PROMISES.map((p) => (
              <div key={p.title} className="panel">{p.icon}<h3>{p.title}</h3><p className="muted">{p.text}</p></div>
            ))}
          </div>
        </section>

        <section className="section" aria-labelledby="langs">
          <h2 id="langs">Messages and voice notes in 11 languages</h2>
          <div className="lang-cloud">
            {LANGUAGES.map((l) => <span key={l.code} lang={l.code}>{l.native}</span>)}
          </div>
        </section>

        <section className="closing">
          <h2>Pair your first machine in a minute.</h2>
          <p>Add the owner and the motor. The sensor learns how it normally runs, then keeps watch.</p>
          <Link to={paired ? "/machine" : "/setup"} className="btn btn-primary btn-big">{paired ? "Open my machine" : "Set up a machine"}</Link>
        </section>
      </main>
    </>
  );
}
