/** The owner's main screen: is my machine okay, and if not, what do I need to do? */
import { RotateCw, ShieldCheck } from "lucide-react";
import { lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import { HealthRing } from "../components/Charts";
import { Pulse } from "../components/Pulse";
import RepairPanel from "../components/RepairPanel";
import ServerNote from "../components/ServerNote";
import { BASELINE_WINDOWS } from "../lib/gateway";
import { useT } from "../lib/i18n";
import { useMachine } from "../lib/machine";
import { session } from "../lib/api";
import { ownerStatus, type Tone } from "../lib/ownerStatus";
import type { Status } from "../lib/theme";
import { can3D } from "../three/support";

const MotorTwin = lazy(() => import("../three/MotorTwin"));

const TONE: Record<Tone, Status> = { ok: "ok", done: "ok", learning: "learning", warn: "watch", bad: "bad" };

export function NotPaired() {
  const { t } = useT();
  return (
    <div className="page">
      <div className="panel" style={{ display: "grid", gap: 14, justifyItems: "start", maxWidth: 560 }}>
        <h1>{t("machine.notPairedTitle")}</h1>
        <p className="muted">{t("machine.notPairedText")}</p>
        <Link to="/setup" className="btn btn-primary btn-big">{t("nav.setupMachine")}</Link>
      </div>
    </div>
  );
}

/** Server down: retry (never push the owner into clearing their machine). Machine gone (404): set up again. */
export function LoadFailed({ error }: { error: { message: string; status: number } }) {
  const { connect } = useMachine();
  const { t } = useT();
  const gone = error.status === 404;
  return (
    <div className="page">
      <div className="panel" style={{ display: "grid", gap: 14, justifyItems: "start", maxWidth: 600 }}>
        <h1>{gone ? t("machine.goneTitle") : t("machine.downTitle")}</h1>
        <p className="muted">{gone ? t("machine.goneText") : error.message}</p>
        {gone
          ? <button className="btn btn-primary" onClick={() => { session.clear(); location.href = "/setup"; }}>{t("machine.setupAgain")}</button>
          : <button className="btn btn-primary" onClick={() => connect()}><RotateCw size={16} /> {t("machine.tryAgain")}</button>}
      </div>
    </div>
  );
}

export default function MachinePage() {
  const { machine, owner, gw, state, error, paired, cloud } = useMachine();
  const { t } = useT();
  if (!paired) return <NotPaired />;
  if (error) return <LoadFailed error={error} />;
  if (!machine || !state) return <div className="page" style={{ placeItems: "center", minHeight: "50vh" }}><div className="loader" /></div>;

  const learning = state.phase === "baseline";
  const health = learning || state.sensorSilent ? null : state.health;
  const pending = cloud.event?.plans.some((p) => p.state === "pending");
  // plain words for the owner (shared, tested logic); a plan waiting for their answer comes first
  const st = ownerStatus(state, cloud.event);
  const tone = TONE[st.tone];
  const [say, sub] = pending
    ? [t("machine.pendingTitle"), t("machine.pendingSub")]
    : [st.title, st.detail];

  return (
    <div className="page">
      <section className="status-hero" aria-live="polite">
        <div>
          <span className={`chip ${tone === "learning" ? "" : tone}`}>{machine.name}</span>
          <p className="say">{say}</p>
          <p className="sub muted">{sub}</p>
        </div>
        <HealthRing health={health} size={176} label={learning ? t("machine.ringLearning") : t("machine.ringHealth")} />
        <div className="pulse-band">
          <Pulse wave={state.lastWave} status={tone} label={t("machine.waveAria", { name: machine.name, say })} />
        </div>
        {learning && (
          <div className="learn-bar">
            <div className="learn-track"><i style={{ width: `${state.baselineProgress * 100}%` }} /></div>
            <span className="small muted num">{t("machine.readingsProgress", { done: Math.round(state.baselineProgress * BASELINE_WINDOWS), total: BASELINE_WINDOWS })}</span>
          </div>
        )}
      </section>

      <ServerNote error={cloud.error} />

      {cloud.event && owner ? (
        <RepairPanel cloud={cloud} owner={owner}
          onRepaired={() => void gw?.afterRepair()}
          onFalseAlarm={(t, pct) => gw?.applyThreshold(t, pct)} />
      ) : !learning && (
        <section className="panel calm">
          <span className="calm-icon"><ShieldCheck size={24} /></span>
          <div>
            <h2>{t("machine.calmTitle")}</h2>
            <p className="muted">{t("machine.calmText")}</p>
          </div>
        </section>
      )}

      {can3D() && (
        <section className="panel twin-panel" aria-label={t("machine.twinAria")}>
          <div className="twin-head">
            <h2>{t("machine.twinTitle")}</h2>
            <span className="small muted">{t("machine.twinHint")}</span>
          </div>
          <Suspense fallback={<div className="twin-canvas" />}>
            <MotorTwin health={health} fault={state.fault} severity={state.severity}
              rpm={state.rpm} running={state.running} alert={state.alertActive} />
          </Suspense>
        </section>
      )}

      <dl className="facts">
        <div className="fact"><dt>{t("machine.dtSpeed")}</dt><dd className="num">{t("machine.rpmUnit", { rpm: Math.round(state.rpm) })}</dd></div>
        <div className="fact"><dt>{t("machine.dtChecked")}</dt><dd className="num">{state.windowCount}</dd></div>
        <div className="fact"><dt>{t("machine.dtSensor")}</dt><dd>{!state.running ? t("machine.paused") : state.online ? t("machine.online") : t("machine.offline")}</dd></div>
        <div className="fact"><dt>{t("machine.dtQueued")}</dt><dd className="num">{state.queued}</dd></div>
      </dl>
    </div>
  );
}
