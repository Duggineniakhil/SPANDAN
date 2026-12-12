/**
 * The landing page's signature: one morning at a mill, played by scrolling. The section locks to the screen;
 * as you scroll, the vibration line wears, the owner's phone drops from 98 % to 36 %, the fault is named,
 * a plan arrives in Kannada, and the owner's "ಹೌದು" books the repair. Everything shown is what the real app
 * does. With "reduce motion" on (or no room), it is a plain list instead.
 */
import { motion, useMotionValueEvent, useReducedMotion, useScroll } from "framer-motion";
import { Check, CloudOff, IndianRupee, Mic, Wrench } from "lucide-react";
import { useRef, useState } from "react";
import { C } from "../lib/theme";

const STEPS = [
  { t: "6:10", title: "A change nobody can hear", text: "The grinder motor's bearing starts to wear. The clip-on sensor feels it first." },
  { t: "6:13", title: "The phone notices", text: "Health drops from 98 % to 36 %. The alert is raised on the phone itself, with no internet." },
  { t: "6:15", title: "The cloud names it", text: "Outer-race wear on the 6205 bearing. About 4 to 8 days before it fails." },
  { t: "6:16", title: "A plan, with real prices", text: "₹1,450 bearing from the nearest dealer. Mechanic Ravi, Sunday 10:00, the mill's day off." },
  { t: "7:02", title: "“ಹೌದು”, and it's booked", text: "The owner says yes in Kannada. Nothing was bought before that word." },
];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const W = 1000;
const H = 160;

/** The vibration line for a given wear (0 healthy → 1 worn): shaft hum plus impacts at the bearing's rate. */
function wave(wear: number, phase: number): string {
  let d = "";
  for (let i = 0; i <= 240; i++) {
    const x = i / 240;
    const t = x * 12 + phase;
    let y = 0.32 * Math.sin(t * 2.1) + 0.12 * Math.sin(t * 7.3 + 1);
    const k = (x * 23 + phase * 0.7) % 1; // impacts, sharper and taller as wear grows
    y += wear * 0.95 * Math.exp(-k * 18) * Math.sin(k * 90);
    d += `${i ? "L" : "M"}${(x * W).toFixed(1)} ${(H / 2 - y * (H / 2 - 10)).toFixed(1)}`;
  }
  return d;
}

export function BreakdownStory() {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  const [p, setP] = useState(0);
  useMotionValueEvent(scrollYProgress, "change", (v) => setP(v));

  if (reduce) return <StaticStory />;

  const step = Math.min(STEPS.length - 1, Math.floor(p * STEPS.length));
  // wear grows over the first two steps; health follows it down; the repair is booked at the end
  const wear = clamp01((p - 0.06) / 0.34);
  const health = Math.round(98 - 62 * wear);
  const booked = step === 4;
  const tone = health >= 70 ? C.ok : health >= 40 ? C.watch : C.bad; // the machine is still worn until Sunday

  return (
    <section ref={ref} className="bstory" aria-label="One breakdown, prevented: a morning at a flour mill">
      <div className="bstory-pin">
        <div className="bstory-copy">
          <span className="bstory-kicker">One breakdown, prevented</span>
          <div className="bstory-clock num" aria-hidden>{STEPS[step].t}<small> am</small></div>
          <motion.div key={step} className="bstory-step" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}>
            <h2>{STEPS[step].title}</h2>
            <p>{STEPS[step].text}</p>
          </motion.div>
          <ol className="bstory-rail" aria-label="Steps">
            {STEPS.map((s, i) => (
              <li key={s.t} className={i < step ? "done" : i === step ? "now" : ""}><span>{s.t}</span></li>
            ))}
          </ol>
        </div>

        <div className="bstory-phone" aria-hidden>
          <div className="phone">
            <div className="phone-notch" />
            <div className="phone-screen">
              <div className="ph-top"><b>SPANDAN</b>{step === 1 && <span className="ph-offline"><CloudOff size={12} /> offline</span>}</div>
              <div className="ph-health">
                <svg viewBox="0 0 100 100">
                  <circle cx="50" cy="50" r="42" fill="none" stroke={C.line} strokeWidth="7" />
                  <circle cx="50" cy="50" r="42" fill="none" stroke={tone} strokeWidth="7" strokeLinecap="round"
                    strokeDasharray={264} strokeDashoffset={264 * (1 - health / 100)} transform="rotate(-90 50 50)" />
                </svg>
                <div><b className="num" style={{ color: tone }}>{health}%</b><span>machine health</span></div>
              </div>
              <motion.div key={step} className="ph-card" initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ duration: 0.35 }}>
                {step === 0 && <><span className="ph-chip ok">Running normally</span><p>Nothing to do.</p></>}
                {step === 1 && <><span className="ph-chip watch">Unusual vibration</span><p>Checking what it is…</p></>}
                {step === 2 && (
                  <>
                    <span className="ph-chip bad">Repair needed</span>
                    <p><b>Bearing outer-race wear</b></p>
                    <div className="ph-bars"><span>Outer race</span><i style={{ width: "86%" }} /><span>Inner race</span><i style={{ width: "9%" }} /></div>
                    <p className="ph-small">Repair within 4–8 days</p>
                  </>
                )}
                {step === 3 && (
                  <>
                    <span className="ph-chip wheat">Plan for you</span>
                    <p lang="kn">ಬೇರಿಂಗ್ ಬದಲಾಯಿಸಬೇಕು. ಒಟ್ಟು ₹1,450. ರವಿ ಭಾನುವಾರ 10ಕ್ಕೆ ಬರುತ್ತಾರೆ.</p>
                    <div className="ph-line"><IndianRupee size={13} /> 1,450 · <Wrench size={13} /> Ravi · Sun 10:00</div>
                    <div className="ph-actions"><span className="ph-yes">Approve</span><span className="ph-no">Reject</span></div>
                  </>
                )}
                {step === 4 && (
                  <>
                    <span className="ph-bubble" lang="kn"><Mic size={13} /> ಹೌದು</span>
                    <span className="ph-chip ok"><Check size={12} /> Booked</span>
                    <p>Ravi comes Sunday at 10:00. You pay the dealer at pickup.</p>
                  </>
                )}
              </motion.div>
            </div>
          </div>
        </div>

        <div className="bstory-wave" aria-hidden>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke={C.line} strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <path d={wave(wear, p * 40)} fill="none" stroke={tone} strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
          <span className="num">{booked ? "Repair booked for Sunday" : wear > 0.05 ? `Bearing wear ${Math.round(wear * 100)} %` : "Healthy bearing"}</span>
        </div>
      </div>
    </section>
  );
}

function StaticStory() {
  return (
    <section className="section" aria-labelledby="story">
      <h2 id="story">One breakdown, prevented</h2>
      <ol className="story">
        {STEPS.map((s) => (
          <li key={s.t}><span className="story-time num">{s.t}</span><h3>{s.title}</h3><p className="muted">{s.text}</p></li>
        ))}
      </ol>
    </section>
  );
}
