/** The owner's main screen: is my machine okay, and if not, what do I need to do? */
import { ShieldCheck } from "lucide-react";
import { lazy, Suspense } from "react";
import { Link } from "react-router-dom";
import { HealthRing } from "../components/Charts";
import { Pulse } from "../components/Pulse";
import RepairPanel from "../components/RepairPanel";
import { BASELINE_WINDOWS } from "../lib/gateway";
import { useMachine } from "../lib/machine";
import { statusOf } from "../lib/theme";
import { can3D } from "../three/support";

const MotorTwin = lazy(() => import("../three/MotorTwin"));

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

export function LoadFailed({ error }: { error: string }) {
  return (
    <div className="page">
      <div className="panel" style={{ display: "grid", gap: 14, justifyItems: "start", maxWidth: 600 }}>
        <h1>Couldn't load your machine</h1>
        <p className="note error">{error}</p>
        <p className="muted">Check that the server is running. If its database was reset, set the machine up again.</p>
        <Link to="/setup" className="btn">Set up again</Link>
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
  const health = learning ? null : state.health;
  const pending = cloud.event?.plans.some((p) => p.state === "pending");
  const openAlert = state.alertActive || (cloud.event != null && ["open", "diagnosed", "planned"].includes(cloud.event.status));
  const status = statusOf(health, learning);
  const tone = openAlert && status === "ok" ? "watch" : status;

  const [say, sub] = learning
    ? ["Learning how your machine normally runs", "Keep it running as usual. This takes about 30 readings; after that SPANDAN watches for changes."]
    : pending
      ? ["A repair plan needs your answer", "Read or listen to the plan below, then approve or reject it."]
      : openAlert
        ? ["Unusual vibration found", cloud.event?.diagnosis
          ? "Here is what is likely wrong and how long the machine has."
          : "SPANDAN is working out what it is. This takes a few seconds."]
        : ["Running normally", "SPANDAN is listening. You'll get a message if anything changes."];

  return (
    <div className="page">
      <section className="status-hero" aria-live="polite">
        <div>
          <span className={`chip ${tone === "learning" || tone === "idle" ? "" : tone}`}>{machine.name}</span>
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

      {cloud.error && <p className="note error">Can't reach the server: {cloud.error}</p>}

      {cloud.event && owner ? (
        <RepairPanel cloud={cloud} owner={owner}
          onRepaired={() => void gw?.afterRepair()}
          onFalseAlarm={(t, pct) => gw?.applyThreshold(t, pct)} />
      ) : !learning && (
        <section className="panel calm">
          <span className="calm-icon"><ShieldCheck size={24} /></span>
          <div>
            <h2>Nothing to do</h2>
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
