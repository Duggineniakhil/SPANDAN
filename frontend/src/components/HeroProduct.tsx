/**
 * Landing hero visual: the product itself. The clip-on sensor on the motor, its live vibration line, and the
 * owner's phone. The phone follows the line through one loop: running normally → wear found → a plan with a real
 * price → the owner's "ಹೌದು" → repaired. Driven by DemoPulse, so the line and the phone always agree.
 */
import { Check, IndianRupee, Mic, Wrench } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { SensorArt } from "../art/Illustrations";
import { DemoPulse } from "./Pulse";

type Stage = "ok" | "notice" | "plan" | "booked" | "fixed";

const LEGEND: Record<Stage, string> = {
  ok: "Healthy bearing",
  notice: "Early wear: SPANDAN notices here",
  plan: "Worn bearing: plan sent to the owner",
  booked: "Owner said yes: repair booked",
  fixed: "Repaired: healthy again",
};

export function HeroProduct() {
  const [stage, setStage] = useState<Stage>("ok");
  const [health, setHealth] = useState(96);
  const last = useRef(0);
  const onPhase = useCallback((worn: number) => {
    const rising = worn >= last.current;
    last.current = worn;
    const s: Stage = worn > 0.6 ? (rising ? "plan" : "booked") : worn > 0.28 ? (rising ? "notice" : "booked") : rising ? "ok" : worn > 0.02 ? "fixed" : "ok";
    setStage((p) => (p === s ? p : s));
    const h = Math.round(96 - worn * 62);
    setHealth((p) => (p === h ? p : h));
  }, []);
  const tone = health >= 70 ? "ok" : health >= 40 ? "watch" : "bad";

  return (
    <div className="hp" aria-label="The sensor on the motor sends its vibration to the owner's phone">
      <div className="hp-sensor">
        <SensorArt className="hp-sensor-art" />
        <span className="hp-tag">Clip-on sensor, ₹1,000</span>
      </div>

      <div className="hp-line">
        <DemoPulse onPhase={onPhase} />
        <span className="hp-legend">{LEGEND[stage]}</span>
      </div>

      <div className="hp-phone" aria-live="polite">
        <div className="phone">
          <div className="phone-notch" />
          <div className="phone-screen">
            <div className="ph-top"><b>SPANDAN</b><span className={`hp-health ${tone}`}>{health}%</span></div>
            <div key={stage} className="ph-card hp-card">
              {stage === "ok" && <><span className="ph-chip ok">Running normally</span><p>Main grinder motor. Nothing to do.</p></>}
              {stage === "notice" && <><span className="ph-chip watch">Bearing wear found</span><p>Outer race. About 4–8 days before it fails.</p></>}
              {stage === "plan" && (
                <>
                  <span className="ph-chip wheat">Plan for you</span>
                  <p lang="kn">ಬೇರಿಂಗ್ ಬದಲಾಯಿಸಬೇಕು. ಒಟ್ಟು ₹1,450.</p>
                  <div className="ph-line"><IndianRupee size={13} /> 1,450 <Wrench size={13} /> Ravi, Sun 10:00</div>
                  <div className="ph-actions"><span className="ph-yes">Approve</span><span className="ph-no">Reject</span></div>
                </>
              )}
              {stage === "booked" && (
                <>
                  <span className="ph-bubble" lang="kn"><Mic size={13} /> ಹೌದು</span>
                  <span className="ph-chip ok"><Check size={12} /> Booked</span>
                  <p>Ravi comes Sunday at 10:00.</p>
                </>
              )}
              {stage === "fixed" && <><span className="ph-chip ok"><Check size={12} /> Repaired</span><p>New bearing fitted. Watching again.</p></>}
            </div>
          </div>
        </div>
        <span className="hp-tag">The owner's own phone</span>
      </div>
    </div>
  );
}
