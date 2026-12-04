/** For engineers and judges: what the phone's detector sees, live. The owner never needs this page. */
import { AlertTriangle, CheckCircle2, CloudUpload, Info, XCircle } from "lucide-react";
import { lazy, Suspense, useMemo } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { SpectrumChart, Waveform, type Marker } from "../components/Charts";
import type { LogEntry } from "../lib/gateway";
import { useMachine } from "../lib/machine";
import { BPFO_RATIO, FAULT_LABELS } from "../lib/signal";
import { AXIS, C, TOOLTIP } from "../lib/theme";
import { can3D } from "../three/support";
import { LoadFailed, NotPaired } from "./MachinePage";

const MotorTwin = lazy(() => import("../three/MotorTwin"));
const Waterfall = lazy(() => import("../three/Waterfall"));

const LOG_ICON: Record<LogEntry["kind"], typeof Info> = {
  info: Info, alert: AlertTriangle, ok: CheckCircle2, sync: CloudUpload, error: XCircle,
};

export default function Signals() {
  const { machine, state, error, paired } = useMachine();
  const rpm = state?.rpm ?? 2880;
  const markers = useMemo<Marker[]>(() => [
    { f: rpm / 60, label: "1×", color: C.ink3 }, { f: (2 * rpm) / 60, label: "2×", color: C.ink3 },
  ], [rpm]);
  const envMarkers = useMemo<Marker[]>(() => [
    { f: (BPFO_RATIO * rpm) / 60, label: "BPFO", color: C.bad }, { f: (2 * BPFO_RATIO * rpm) / 60, label: "2×BPFO", color: C.bad },
  ], [rpm]);
  if (!paired) return <NotPaired />;
  if (error) return <LoadFailed error={error} />;
  if (!machine || !state) return <div className="page" style={{ placeItems: "center", minHeight: "50vh" }}><div className="loader" /></div>;

  const learning = state.phase === "baseline";
  const use3D = can3D();
  const chart = state.history.map((p, i) => ({ i, score: Number(p.score?.toFixed(2)), threshold: p.threshold }));

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>Signals</h1>
          <p className="muted">What the phone's detector sees on {machine.name}: one reading a second here (once a minute in a mill).</p>
        </div>
        <span className="chip plain">Model {state.baseline?.components ? "autoencoder v1" : "z-score v0"}</span>
      </header>

      <section className="panel">
        <div className="panel-head">
          <h2>Anomaly score</h2>
          <span className="legend"><span><i style={{ background: C.ink }} />score</span><span><i style={{ background: C.bad }} />alert limit</span></span>
        </div>
        <div className="chart-box">
          {chart.length === 0 ? (
            <div className="empty">{learning ? "Scores start once normal vibration is learned." : "Waiting for readings…"}</div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: -8 }}>
                <defs>
                  <linearGradient id="scoreFill" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0" stopColor={C.ink} stopOpacity={0.16} />
                    <stop offset="1" stopColor={C.ink} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={C.line} vertical={false} />
                <XAxis dataKey="i" hide />
                <YAxis scale="log" domain={[0.05, "auto"]} allowDataOverflow tick={AXIS} />
                <Tooltip contentStyle={TOOLTIP} labelFormatter={() => ""} />
                {state.baseline && <ReferenceLine y={state.baseline.threshold} stroke={C.bad} strokeDasharray="6 4" />}
                <Area type="monotone" dataKey="score" stroke={C.ink} fill="url(#scoreFill)" strokeWidth={2} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
        {state.contributors.length > 0 && !learning && (
          <p className="small muted" style={{ marginTop: 10 }}>
            Largest changes from normal: {state.contributors.map((c) => `${c.name.replace(/_/g, " ")} (${c.z.toFixed(1)})`).join(", ")}
          </p>
        )}
      </section>

      <div className="grid-3">
        <section className="panel">
          <div className="panel-head"><h2>Vibration</h2><span className="faint small">radial, 0.2 s</span></div>
          <div className="chart-box short"><Waveform data={state.lastWave} /></div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Spectrum</h2><span className="faint small">shaft 1× and 2×</span></div>
          <div className="chart-box short"><SpectrumChart spectrum={state.spectrum} maxHz={1600} markers={markers} /></div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Envelope</h2><span className="faint small">bearing impacts</span></div>
          <div className="chart-box short"><SpectrumChart spectrum={state.envSpectrum} maxHz={500} markers={envMarkers} color={C.ink2} /></div>
        </section>
      </div>

      {use3D && (
        <div className="grid-2">
          <section className="panel">
            <div className="panel-head">
              <h2>Digital twin</h2>
              <span className="faint small">{state.fault === "none" ? "drag to turn" : `${FAULT_LABELS[state.fault]}, ${Math.round(state.severity * 100)}%`}</span>
            </div>
            <Suspense fallback={<div className="twin-canvas" />}>
              <MotorTwin health={learning ? null : state.health} fault={state.fault} severity={state.severity}
                rpm={state.rpm} running={state.running} alert={state.alertActive} />
            </Suspense>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>Spectrum over time</h2><span className="faint small">drag to turn</span></div>
            <Suspense fallback={<div className="waterfall-canvas" />}>
              <Waterfall spectrum={state.spectrum} maxHz={1600} />
            </Suspense>
          </section>
        </div>
      )}

      <section className="panel">
        <div className="panel-head"><h2>Phone events</h2><span className="faint small">newest first</span></div>
        <ul className="log">
          {state.log.map((e) => {
            const Icon = LOG_ICON[e.kind];
            return (
              <li key={e.id}>
                <Icon size={16} className={e.kind} />
                <time>{e.at.toLocaleTimeString("en-IN", { hour12: false })}</time>
                <span>{e.text}</span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
