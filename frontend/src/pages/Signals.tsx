/** For engineers and judges: what the phone's detector sees, live. The owner never needs this page. */
import { AlertTriangle, CheckCircle2, CloudUpload, Info, XCircle } from "lucide-react";
import { lazy, Suspense, useMemo } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { SpectrumChart, Waveform, type Marker } from "../components/Charts";
import type { LogEntry } from "../lib/gateway";
import { intlLocale, useT } from "../lib/i18n";
import { useMachine } from "../lib/machine";
import { BPFO_RATIO } from "../lib/signal";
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
  const { lang, t } = useT();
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
          <h1>{t("signals.title")}</h1>
          <p className="muted">{t("signals.subtitle", { name: machine.name })}</p>
        </div>
        <span className="chip plain">{state.baseline?.components ? t("signals.modelAutoencoder") : t("signals.modelZscore")}</span>
      </header>

      <section className="panel">
        <div className="panel-head">
          <h2>{t("signals.anomalyScore")}</h2>
          <span className="legend"><span><i style={{ background: C.ink }} />{t("signals.score")}</span><span><i style={{ background: C.bad }} />{t("signals.alertLimit")}</span></span>
        </div>
        <div className="chart-box">
          {chart.length === 0 ? (
            <div className="empty">{learning ? t("signals.scoresStart") : t("signals.waitingReadings")}</div>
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
            {t("signals.largestChanges", { items: state.contributors.map((c) => `${c.name.replace(/_/g, " ")} (${c.z.toFixed(1)})`).join(", ") })}
          </p>
        )}
      </section>

      <div className="grid-3">
        <section className="panel">
          <div className="panel-head"><h2>{t("signals.vibration")}</h2><span className="faint small">{t("signals.radial")}</span></div>
          <div className="chart-box short"><Waveform data={state.lastWave} /></div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>{t("signals.spectrum")}</h2><span className="faint small">{t("signals.shaft1x2x")}</span></div>
          <div className="chart-box short"><SpectrumChart spectrum={state.spectrum} maxHz={1600} markers={markers} /></div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>{t("signals.envelope")}</h2><span className="faint small">{t("signals.bearingImpacts")}</span></div>
          <div className="chart-box short"><SpectrumChart spectrum={state.envSpectrum} maxHz={500} markers={envMarkers} color={C.ink2} /></div>
        </section>
      </div>

      {use3D && (
        <div className="grid-2">
          <section className="panel">
            <div className="panel-head">
              <h2>{t("signals.digitalTwin")}</h2>
              <span className="faint small">{state.fault === "none" ? t("signals.dragTurn") : `${t(`signals.fault_${state.fault}`)}, ${Math.round(state.severity * 100)}%`}</span>
            </div>
            <Suspense fallback={<div className="twin-canvas" />}>
              <MotorTwin health={learning ? null : state.health} fault={state.fault} severity={state.severity}
                rpm={state.rpm} running={state.running} alert={state.alertActive} />
            </Suspense>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>{t("signals.spectrumOverTime")}</h2><span className="faint small">{t("signals.dragTurn")}</span></div>
            <Suspense fallback={<div className="waterfall-canvas" />}>
              <Waterfall spectrum={state.spectrum} maxHz={1600} />
            </Suspense>
          </section>
        </div>
      )}

      <section className="panel">
        <div className="panel-head"><h2>{t("signals.phoneEvents")}</h2><span className="faint small">{t("signals.newestFirst")}</span></div>
        <ul className="log">
          {state.log.map((e) => {
            const Icon = LOG_ICON[e.kind];
            return (
              <li key={e.id}>
                <Icon size={16} className={e.kind} />
                <time>{e.at.toLocaleTimeString(intlLocale(lang), { hour12: false })}</time>
                <span>{e.text}</span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
