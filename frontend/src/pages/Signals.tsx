/** What the sensor measures: anomaly score, waveform, spectra, the 3D waterfall and the phone's event log. */
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, CloudUpload, Info, XCircle } from "lucide-react";
import { lazy, Suspense, useMemo } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { SpectrumChart, Waveform, type Marker } from "../components/Charts";
import MachineFrame from "../components/MachineFrame";
import type { GatewayState, LogEntry } from "../lib/gateway";
import { BPFO_RATIO } from "../lib/signal";
import { can3D } from "../three/support";

const Waterfall = lazy(() => import("../three/Waterfall"));

const LOG_ICON: Record<LogEntry["kind"], typeof Info> = {
  info: Info, alert: AlertTriangle, ok: CheckCircle2, sync: CloudUpload, error: XCircle,
};

export default function Signals() {
  return (
    <MachineFrame kicker="Signals · simulated sensor">
      {({ state }) => <SignalsBody state={state} />}
    </MachineFrame>
  );
}

function SignalsBody({ state }: { state: GatewayState }) {
  const markers = useMemo<Marker[]>(() => {
    const f1 = state.rpm / 60;
    return [{ f: f1, label: "1×", color: "#f2f2f2" }, { f: 2 * f1, label: "2×", color: "#f2f2f2" }];
  }, [state.rpm]);
  const envMarkers = useMemo<Marker[]>(() => {
    const f1 = state.rpm / 60;
    return [{ f: BPFO_RATIO * f1, label: "BPFO", color: "#ff4d3d" }, { f: 2 * BPFO_RATIO * f1, label: "2×BPFO", color: "#ff4d3d" }];
  }, [state.rpm]);
  const use3D = can3D();
  const learning = state.phase === "baseline";
  const chartData = state.history.map((p, i) => ({ i, score: Number(p.score?.toFixed(2)), threshold: p.threshold }));

  return (
    <div className="monitor-grid">
      <section className="card chart-card wide">
        <div className="card-head"><h2>Anomaly score</h2><span className="legend"><i className="lg-score" /> score <i className="lg-thr" /> alert threshold</span></div>
        <div className="chart-box">
          {chartData.length === 0 ? (
            <div className="empty">{learning ? "Scores start once the baseline is learned." : "Waiting for readings…"}</div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 10, bottom: 0, left: -10 }}>
                <defs>
                  <linearGradient id="scoreFill" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0" stopColor="#ccff00" stopOpacity={0.45} />
                    <stop offset="1" stopColor="#ccff00" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#1a1a1a" vertical={false} />
                <XAxis dataKey="i" hide />
                <YAxis scale="log" domain={[0.1, "auto"]} allowDataOverflow tick={{ fill: "#666", fontSize: 10, fontFamily: "JetBrains Mono, monospace" }} />
                <Tooltip contentStyle={{ background: "#0a0a0a", border: "1px solid #2a2a2a", borderRadius: 2, fontFamily: "JetBrains Mono, monospace", fontSize: 12 }} labelFormatter={() => ""} />
                {state.baseline && <ReferenceLine y={state.baseline.threshold} stroke="#ff4d3d" strokeDasharray="6 4" />}
                <Area type="monotone" dataKey="score" stroke="#ccff00" fill="url(#scoreFill)" strokeWidth={2} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      <section className="card chart-card">
        <div className="card-head"><h2>Vibration (radial axis)</h2><span className="muted small">0.2 s</span></div>
        <div className="chart-box short"><Waveform data={state.lastWave} /></div>
      </section>

      <section className="card chart-card">
        <div className="card-head"><h2>Spectrum</h2><span className="muted small">shaft 1× / 2×</span></div>
        <div className="chart-box short"><SpectrumChart spectrum={state.spectrum} maxHz={1600} markers={markers} /></div>
      </section>

      <section className="card chart-card">
        <div className="card-head"><h2>Envelope spectrum</h2><span className="muted small">bearing impacts</span></div>
        <div className="chart-box short"><SpectrumChart spectrum={state.envSpectrum} maxHz={500} markers={envMarkers} color="#e8e8e8" /></div>
      </section>

      {use3D && (
        <section className="card chart-card wide">
          <div className="card-head"><h2>Spectrum over time</h2><span className="muted small">3D waterfall · drag to turn</span></div>
          <Suspense fallback={<div className="waterfall-canvas" />}>
            <Waterfall spectrum={state.spectrum} maxHz={1600} />
          </Suspense>
        </section>
      )}

      <section className="card log-card">
        <h2>Events on the phone</h2>
        <ul className="log">
          <AnimatePresence initial={false}>
            {state.log.map((e) => {
              const Icon = LOG_ICON[e.kind];
              return (
                <motion.li key={e.id} className={`log-${e.kind}`} layout initial={{ opacity: 0, x: -20, height: 0 }} animate={{ opacity: 1, x: 0, height: "auto" }} exit={{ opacity: 0 }}>
                  <Icon size={15} />
                  <span className="log-time">{e.at.toLocaleTimeString()}</span>
                  <span>{e.text}</span>
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      </section>
    </div>
  );
}
