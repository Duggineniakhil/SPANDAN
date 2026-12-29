/**
 * Landing page: what SPANDAN is, why a mill owner cares, how it works and why it can be trusted, then a way in.
 * Millstone look: cool stone, indigo ink, one wheat accent; the pulse line (spandan = pulse) is the signature.
 * Motion is kept to a few moments: the headline, the counters, the live signal and the 3D bearing.
 */
import { Bluetooth, Cpu, Hand, IndianRupee, Magnet, Smartphone, WifiOff } from "lucide-react";
import { Link } from "react-router-dom";
import { CloudArt, OwnerArt, PhoneArt, SensorArt } from "../art/Illustrations";
import { BearingStory } from "../components/BearingStory";
import { BreakdownStory } from "../components/BreakdownStory";
import { HeroProduct } from "../components/HeroProduct";
import { LiveSignal } from "../components/LiveSignal";
import { CountUp, Reveal, RevealText } from "../components/Motion";
import { Brand, ThemeToggle } from "../components/Shell";
import { useReducedMotion } from "framer-motion";
import { useState } from "react";
import { LANGUAGES, session } from "../lib/api";
import { useT } from "../lib/i18n";
import { MEDIA } from "../media";

export default function Home() {
  const { lang, setLang, t } = useT();
  const paired = session.get() != null;
  const reduceMotion = useReducedMotion();
  const [videoOk, setVideoOk] = useState(true);
  const start = paired ? "/machine" : "/setup";
  const startLabel = paired ? t("nav.openMachine") : t("nav.setupMachine");

  const FLOW = [
    { title: t("home.flow1Title"), text: t("home.flow1Text"), Art: SensorArt },
    { title: t("home.flow2Title"), text: t("home.flow2Text"), Art: PhoneArt },
    { title: t("home.flow3Title"), text: t("home.flow3Text"), Art: CloudArt },
    { title: t("home.flow4Title"), text: t("home.flow4Text"), Art: OwnerArt },
  ];

  const RULES = [
    { k: t("home.rule1Title"), tone: "plain", items: [t("home.rule1Item1"), t("home.rule1Item2"), t("home.rule1Item3"), t("home.rule1Item4")] },
    { k: t("home.rule2Title"), tone: "wheat", items: [t("home.rule2Item1"), t("home.rule2Item2"), t("home.rule2Item3")] },
    { k: t("home.rule3Title"), tone: "bad", items: [t("home.rule3Item1"), t("home.rule3Item2"), t("home.rule3Item3")] },
  ];

  const PROMISES = [
    { icon: <Hand size={22} />, title: t("home.promise1Title"), text: t("home.promise1Text") },
    { icon: <IndianRupee size={22} />, title: t("home.promise2Title"), text: t("home.promise2Text") },
    { icon: <WifiOff size={22} />, title: t("home.promise3Title"), text: t("home.promise3Text") },
  ];

  const KIT = [
    { icon: <Cpu size={20} />, name: t("home.kit1Name"), note: t("home.kit1Note"), price: "₹400" },
    { icon: <Magnet size={20} />, name: t("home.kit2Name"), note: t("home.kit2Note"), price: "₹350" },
    { icon: <Bluetooth size={20} />, name: t("home.kit3Name"), note: t("home.kit3Note"), price: "₹250" },
    { icon: <Smartphone size={20} />, name: t("home.kit4Name"), note: t("home.kit4Note"), price: "₹0" },
  ];

  const PROOF = [
    { n: 94.5, d: 1, suffix: "%", label: t("home.proof1Label"), src: t("home.proof1Src") },
    { n: 20, d: 0, suffix: " / 20", label: t("home.proof2Label"), src: t("home.proof2Src") },
    { n: 80, d: 0, suffix: " / 80", label: t("home.proof3Label"), src: t("home.proof3Src") },
  ];

  return (
    <>
      <header className="home-top">
        <Brand />
        <nav aria-label={t("nav.mainAria")} className="home-nav">
          <a href="#how" className="hide-sm">{t("nav.how")}</a>
          <a href="#bearing" className="hide-sm">{t("nav.bearing")}</a>
          <a href="#trust" className="hide-sm">{t("nav.trust")}</a>
          <Link to="/fleet" className="hide-sm">{t("nav.fleet")}</Link>
          <ThemeToggle />
          <Link to={start} className="btn btn-dark">{startLabel}</Link>
        </nav>
      </header>

      {/* ---------- hero: what SPANDAN is, and the product itself, over a quiet mill video ---------- */}
      <div className="hero-wrap">
        {videoOk && !reduceMotion && (
          <video className="hero-bg" autoPlay muted loop playsInline preload="metadata" aria-hidden
            onError={() => setVideoOk(false)}>
            <source src={MEDIA.heroVideo} type="video/mp4" onError={() => setVideoOk(false)} />
          </video>
        )}
        <div className="hero-bg-wash" />
        <span className="hero-bg-credit">{MEDIA.credits[0]}</span>
      <main className="home">
        <section className="hero hero-product">
          <div className="hero-copy">
            <span className="hero-kicker">{t("home.kicker")}</span>
            <h1><RevealText key={lang} text={t("home.h1")} /></h1>
            <p className="lede">{t("home.lede")}</p>
            <ul className="hero-facts">
              <li><Magnet size={18} /> {t("home.fact1")}</li>
              <li><WifiOff size={18} /> {t("home.fact2")}</li>
              <li><Hand size={18} /> {t("home.fact3")}</li>
            </ul>
            <div className="btn-row">
              <Link to={start} className="btn btn-primary btn-big">{startLabel}</Link>
              <a href="#how" className="btn btn-big">{t("home.seeHow")}</a>
            </div>
          </div>
          <HeroProduct />
        </section>
      </main>
      </div>

      {/* ---------- languages strip ---------- */}
      <div className="lang-strip" role="region" aria-label={t("home.langStripAria")}>
        <div className="lang-strip-track">
          {[...LANGUAGES, ...LANGUAGES, ...LANGUAGES].map((l, i) => {
            const copy = i >= LANGUAGES.length;
            return (
              <button type="button" key={`${l.code}-${i}`} lang={l.code} aria-pressed={lang === l.code}
                tabIndex={copy ? -1 : undefined} aria-hidden={copy || undefined}
                onClick={() => setLang(l.code)}>
                {l.native}
              </button>
            );
          })}
        </div>
      </div>

      <main className="home">
        {/* ---------- problem ---------- */}
        <section className="section problem" aria-labelledby="problem">
          <h2 id="problem" className="statement">{t("home.problem")}</h2>
          <Reveal className="stats">
            <div className="stat"><b className="num"><CountUp to={4} />–<CountUp to={8} /><small>{t("home.stat1Unit")}</small></b><span>{t("home.stat1Text")}</span></div>
            <div className="stat"><b className="num">₹<CountUp to={1450} /></b><span>{t("home.stat2Text")}</span></div>
            <div className="stat"><b className="num"><CountUp to={0} /><small>{t("home.stat3Unit")}</small></b><span>{t("home.stat3Text")}</span></div>
          </Reveal>
        </section>

      </main>

      {/* ---------- signature: a breakdown, prevented, played by scrolling ---------- */}
      <BreakdownStory />

      <main className="home">
        {/* ---------- how ---------- */}
        <section className="section" id="how" aria-labelledby="how-h">
          <h2 id="how-h">{t("home.howTitle")}</h2>
          <ol className="flow flow-art">
            {FLOW.map(({ title, text, Art }, i) => (
              <li key={i}>
                <Reveal delay={i * 0.08}>
                  <Art className="flow-art-img" />
                  <span className="step">{t("home.stepN", { n: i + 1 })}</span>
                  <h3>{title}</h3>
                  <p className="muted">{text}</p>
                </Reveal>
              </li>
            ))}
          </ol>
        </section>

        {/* ---------- live ---------- */}
        <section className="section" id="live" aria-labelledby="live-h">
          <h2 id="live-h">{t("home.liveTitle")}</h2>
          <p className="muted section-lede">{t("home.liveLede")}</p>
          <LiveSignal />
        </section>

        {/* ---------- bearing (3D) ---------- */}
        <div id="bearing"><BearingStory /></div>

        {/* ---------- control ---------- */}
        <section className="section" id="trust" aria-labelledby="trust-h">
          <h2 id="trust-h">{t("home.trustTitle")}</h2>
          <Reveal className="rules">
            {RULES.map((r) => (
              <div key={r.k} className={`rule rule-${r.tone}`}>
                <h3>{r.k}</h3>
                <ul>{r.items.map((it) => <li key={it}>{it}</li>)}</ul>
              </div>
            ))}
          </Reveal>
          <div className="promise">
            {PROMISES.map((p) => (
              <div key={p.title} className="panel">{p.icon}<h3>{p.title}</h3><p className="muted">{p.text}</p></div>
            ))}
          </div>
        </section>

        {/* ---------- hardware ---------- */}
        <section className="section kit" aria-labelledby="kit">
          <div>
            <h2 id="kit">{t("home.kitTitle")}</h2>
            <p className="muted section-lede">{t("home.kitLede")}</p>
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
          <h2 id="proof">{t("home.proofTitle")}</h2>
          <Reveal className="proof">
            {PROOF.map((p) => (
              <div key={p.label} className="proof-item">
                <b className="num">{p.d ? p.n.toFixed(p.d) : <CountUp to={p.n} />}{p.suffix}</b>
                <span>{p.label}</span>
                <small className="muted">{p.src}</small>
              </div>
            ))}
          </Reveal>
          <p className="small muted">{t("home.proofHonest")}</p>
        </section>

        {/* ---------- languages ---------- */}
        <section className="section" aria-labelledby="langs">
          <h2 id="langs">{t("home.langsTitle")}</h2>
          <p className="muted small" style={{ marginTop: 6, marginBottom: 14 }}>{t("home.langsHint")}</p>
          <div className="lang-cloud">
            {LANGUAGES.map((l) => (
              <button type="button" key={l.code} lang={l.code} aria-pressed={lang === l.code}
                onClick={() => setLang(l.code)}>
                {l.native}
              </button>
            ))}
          </div>
        </section>

        {/* ---------- closing ---------- */}
        <section className="closing">
          <h2>{t("home.closingTitle")}</h2>
          <p>{t("home.closingText")}</p>
          <Link to={start} className="btn btn-primary btn-big">{startLabel}</Link>
        </section>
      </main>

      <footer className="home-foot">
        <Brand />
        <nav aria-label={t("nav.pagesAria")}>
          <Link to="/machine">{t("nav.machine")}</Link>
          <Link to="/signals">{t("nav.signals")}</Link>
          <Link to="/fleet">{t("nav.fleet")}</Link>
          <Link to="/mechanic">{t("nav.mechanic")}</Link>
          <Link to="/setup">{t("nav.setup")}</Link>
        </nav>
        <p className="small muted">{t("home.footerCredit")} · {MEDIA.credits.join(", ")}</p>
      </footer>
    </>
  );
}
