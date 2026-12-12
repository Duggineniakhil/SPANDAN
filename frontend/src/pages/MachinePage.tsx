/** The owner's main screen: is my machine okay, and if not, what do I need to do? */
import { RotateCw, ShieldCheck } from "lucide-react";
import { lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import { HealthRing } from "../components/Charts";
import { Pulse } from "../components/Pulse";
import RepairPanel from "../components/RepairPanel";
import ServerNote from "../components/ServerNote";
import { BASELINE_WINDOWS } from "../lib/gateway";
import { useMachine } from "../lib/machine";
import { session } from "../lib/api";
import { ownerStatus, type Tone } from "../lib/ownerStatus";
import type { Status } from "../lib/theme";
import { can3D } from "../three/support";

const MotorTwin = lazy(() => import("../three/MotorTwin"));

const TONE: Record<Tone, Status> = { ok: "ok", done: "ok", learning: "learning", warn: "watch", bad: "bad" };

export function NotPaired() {
  return (
    <div className="page">
      <div className="panel" style={{ display: "grid", gap: 14, justifyItems: "start", maxWidth: 560 }}>
        <h1>Set up your machine first</h1>
        <p className="muted">Add the owner and the motor once. Then the sensor learns how the machine normally runs, and this page shows its health.</p>
        <Link to="/setup" className="btn btn-primary btn-big">Set up a machine</Link>
      </div>
    </div>
  );
}

/** Server down: retry (never push the owner into clearing their machine). Machine gone (404): set up again. */
export function LoadFailed({ error }: { error: { message: string; status: number } }) {
  const { connect } = useMachine();
  const gone = error.status === 404;
  return (
    <div className="page">
      <div className="panel" style={{ display: "grid", gap: 14, justifyItems: "start", maxWidth: 600 }}>
        <h1>{gone ? "This machine isn't on the server any more" : "Couldn't reach the server"}</h1>
        <p className="muted">{gone ? "The server was probably reset. Pair the machine again to continue." : error.message}</p>
        {gone
          ? <button className="btn btn-primary" onClick={() => { session.clear(); location.href = "/setup"; }}>Set up again</button>
          : <button className="btn btn-primary" onClick={() => connect()}><RotateCw size={16} /> Try again</button>}
      </div>
    </div>
  );
}

export default function MachinePage() {
  const { machine, owner, gw, state, error, paired, cloud } = useMachine();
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
    ? ["A repair plan needs your answer", "Read or listen to the plan below, then approve or reject it."]
    : [st.title, st.detail];

  return (
    <div className="page">
      <section className="status-hero" aria-live="polite">
        <div>
          <span className={`chip ${tone === "learning" ? "" : tone}`}>{machine.name}</span>
          <p className="say">{say}</p>
          <p className="sub muted">{sub}</p>
        </div>
        <HealthRing health={health} size={176} label={learning ? "learning" : "machine health"} />
        <div className="pulse-band">
          <Pulse wave={state.lastWave} status={tone} label={`Live vibration of ${machine.name}: ${say}`} />
        </div>
        {learning && (
          <div className="learn-bar">
            <div className="learn-track"><i style={{ width: `${state.baselineProgress * 100}%` }} /></div>
            <span className="small muted num">{Math.round(state.baselineProgress * BASELINE_WINDOWS)} of {BASELINE_WINDOWS} readings</span>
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
            <h2>If anything changes</h2>
            <p className="muted">If the vibration changes, SPANDAN works out what is wrong and how long it has, gets a part price and a mechanic slot, and asks you here.</p>
          </div>
        </section>
      )}

      {can3D() && (
        <section className="panel twin-panel" aria-label="3D view of the motor">
          <div className="twin-head">
            <h2>Your motor, live</h2>
            <span className="small muted">Drag to turn it. A fault shakes it the way that fault really shakes a motor.</span>
          </div>
          <Suspense fallback={<div className="twin-canvas" />}>
            <MotorTwin health={health} fault={state.fault} severity={state.severity}
              rpm={state.rpm} running={state.running} alert={state.alertActive} />
          </Suspense>
        </section>
      )}

      <dl className="facts">
        <div className="fact"><dt>Speed</dt><dd className="num">{Math.round(state.rpm)} rpm</dd></div>
        <div className="fact"><dt>Readings checked</dt><dd className="num">{state.windowCount}</dd></div>
        <div className="fact"><dt>Sensor</dt><dd>{!state.running ? "Paused" : state.online ? "Online" : "Offline"}</dd></div>
        <div className="fact"><dt>Waiting to upload</dt><dd className="num">{state.queued}</dd></div>
      </dl>
    </div>
  );
}
