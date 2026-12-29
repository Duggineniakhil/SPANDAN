/**
 * Landing hero visual: the product itself. The clip-on sensor on the motor, its live vibration line, and the
 * owner's phone. The phone follows the line through one loop: running normally → wear found → a plan with a real
 * price → the owner's "ಹೌದು" → repaired. Driven by DemoPulse, so the line and the phone always agree.
 */
import { Check, IndianRupee, Mic, Wrench } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { SensorArt } from "../art/Illustrations";
import { useT } from "../lib/i18n";
import { DemoPulse } from "./Pulse";

type Stage = "ok" | "notice" | "plan" | "booked" | "fixed";

export function HeroProduct() {
  const { lang, t } = useT();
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
  const legend: Record<Stage, string> = {
    ok: t("heroProd.legendOk"),
    notice: t("heroProd.legendNotice"),
    plan: t("heroProd.legendPlan"),
    booked: t("heroProd.legendBooked"),
    fixed: t("heroProd.legendFixed"),
  };

  return (
    <div className="hp" aria-label={t("heroProd.aria")}>
      <div className="hp-sensor">
        <SensorArt className="hp-sensor-art" />
        <span className="hp-tag">{t("heroProd.sensorTag")}</span>
      </div>

      <div className="hp-line">
        <DemoPulse onPhase={onPhase} />
        <span className="hp-legend">{legend[stage]}</span>
      </div>

      <div className="hp-phone" aria-live="polite">
        <div className="phone">
          <div className="phone-notch" />
          <div className="phone-screen">
            <div className="ph-top"><b>SPANDAN</b><span className={`hp-health ${tone}`}>{health}%</span></div>
            <div key={stage} className="ph-card hp-card">
              {stage === "ok" && <><span className="ph-chip ok">{t("heroProd.okChip")}</span><p>{t("heroProd.okText")}</p></>}
              {stage === "notice" && <><span className="ph-chip watch">{t("heroProd.noticeChip")}</span><p>{t("heroProd.noticeText")}</p></>}
              {stage === "plan" && (
                <>
                  <span className="ph-chip wheat">{t("heroProd.planChip")}</span>
                  <p lang={lang === "en" ? "kn" : lang}>{t("heroProd.planSampleText")}</p>
                  <div className="ph-line"><IndianRupee size={13} /> 1,450 <Wrench size={13} /> {t("heroProd.planSampleLine")}</div>
                  <div className="ph-actions"><span className="ph-yes">{t("heroProd.approve")}</span><span className="ph-no">{t("heroProd.reject")}</span></div>
                </>
              )}
              {stage === "booked" && (
                <>
                  <span className="ph-bubble" lang="kn"><Mic size={13} /> ಹೌದು</span>
                  <span className="ph-chip ok"><Check size={12} /> {t("heroProd.bookedChip")}</span>
                  <p>{t("heroProd.bookedText")}</p>
                </>
              )}
              {stage === "fixed" && <><span className="ph-chip ok"><Check size={12} /> {t("heroProd.fixedChip")}</span><p>{t("heroProd.fixedText")}</p></>}
            </div>
          </div>
        </div>
        <span className="hp-tag">{t("heroProd.phoneTag")}</span>
      </div>
    </div>
  );
}
