/** The real detection pipeline on a simulated bearing that wears out and gets repaired (from main's landing). */
import { useInView } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { fitBaseline, healthIndex, score, type Baseline } from "../lib/detector";
import { extractFeatures, type Spectrum } from "../lib/features";
import { BPFO_RATIO, generateWindow, makeRng } from "../lib/signal";
import { useT } from "../lib/i18n";
import { C, STATUS_COLOR, statusOf } from "../lib/theme";
import { SpectrumChart, Waveform } from "./Charts";

const RPM = 2880;
const CYCLE = 36; // readings per demo cycle: healthy → worn → repaired

export function LiveSignal() {
  const { t } = useT();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { margin: "-100px" });
  const baseline = useRef<Baseline | null>(null);
  const step = useRef(0);
  const [view, setView] = useState<{ wave: Float64Array; env: Spectrum; health: number; severity: number; kurt: number } | null>(null);

  useEffect(() => {
    if (!inView) return;
    if (!baseline.current) {
      const rng = makeRng(7);
      baseline.current = fitBaseline(Array.from({ length: 24 }, () => extractFeatures(generateWindow("none", 0, RPM, rng)).features));
    }
    const tick = () => {
      const i = step.current++ % CYCLE;
      const severity = i < 8 ? 0 : i < 30 ? 0.05 + ((i - 8) / 22) * 0.2 : 0;
      const w = generateWindow(severity > 0 ? "bearing_outer" : "none", severity, RPM);
      const { features, envSpectrum } = extractFeatures(w);
      const h = Math.round(healthIndex(baseline.current!, score(baseline.current!, features)));
      setView({ wave: w.y.subarray(0, 480), env: envSpectrum, health: h, severity, kurt: features.kurtosis_y });
    };
    tick();
    const t = setInterval(tick, 700);
    return () => clearInterval(t);
  }, [inView]);

  const bpfo = (BPFO_RATIO * RPM) / 60;
  const status = statusOf(view?.health ?? null);
  const say = !view ? t("live.starting") : status === "ok" ? t("live.ok") : status === "watch" ? t("live.watch") : t("live.bad");

  return (
    <div ref={ref} className="live panel">
      <div className="live-head">
        <div>
          <span className="small muted">{t("live.health")}</span>
          <b className="live-health num" style={{ color: STATUS_COLOR[status] }}>{view ? view.health : "—"}<small>%</small></b>
        </div>
        <div className="live-meta small">
          <span><i className="live-dot" style={{ background: STATUS_COLOR[status] }} /> {say}</span>
          <span className="num muted">{t("live.kurtosisWear", { kurt: view ? view.kurt.toFixed(2) : "—", wear: view ? Math.round(view.severity * 100) : 0 })}</span>
        </div>
      </div>
      <div className="live-panels">
        <div>
          <span className="small muted">{t("live.vibCaption")}</span>
          <div className="live-chart"><Waveform data={view?.wave ?? null} /></div>
        </div>
        <div>
          <span className="small muted">{t("live.envCaption")}</span>
          <div className="live-chart">
            <SpectrumChart spectrum={view?.env ?? null} maxHz={500}
              markers={[{ f: bpfo, label: "BPFO", color: C.wheat }, { f: 2 * bpfo, label: "2×", color: C.wheat }]} />
          </div>
        </div>
      </div>
    </div>
  );
}
