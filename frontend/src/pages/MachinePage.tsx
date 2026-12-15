/** The machine: is it okay, and the repair plan. Owner view (plain words) or technical view (health, twin, plan). */
import { lazy, Suspense } from "react";
import { useSearchParams } from "react-router-dom";
import { HealthRing, healthColor } from "../components/Charts";
import { useChartColors } from "../lib/theme";
import MachineFrame from "../components/MachineFrame";
import MaintenanceCard from "../components/MaintenanceCard";
import OwnerView from "../components/OwnerView";
import RepairPanel from "../components/RepairPanel";
import ReportCard from "../components/ReportCard";
import AccountCard from "../components/AccountCard";
import SetupCard from "../components/SetupCard";
import PlanHistory from "../components/PlanHistory";
import ReadingClock from "../components/ReadingClock";
import RunHoursCard from "../components/RunHoursCard";
import { Tilt } from "../components/Tilt";
import { FAULT_LABELS } from "../lib/signal";
import { can3D } from "../three/support";

const MotorTwin = lazy(() => import("../three/MotorTwin"));

export default function MachinePage() {
  const cc = useChartColors();
  const [params, setParams] = useSearchParams();
  // Owner view: plain words for the mill owner; technical view: for us and the judges. ?view=owner links to it.
  const ownerView = params.get("view") === "owner";
  const setView = (v: "owner" | "tech") => setParams(v === "owner" ? { view: "owner" } : {}, { replace: true });

  const viewSwitch = (
    <div className="view-switch" role="tablist" aria-label="View">
      <button role="tab" aria-selected={ownerView} className={ownerView ? "active" : ""} onClick={() => setView("owner")}>Owner</button>
      <button role="tab" aria-selected={!ownerView} className={ownerView ? "" : "active"} onClick={() => setView("tech")}>Technical</button>
    </div>
  );

  return (
    <MachineFrame kicker="Machine" showSource actions={viewSwitch} banner={!ownerView}>
      {({ machine, owner, gw, state, openDemo }) => {
        const setup = <SetupCard gw={gw} state={state} onTryDemo={() => { openDemo(); void gw.useSimulator(); }} />;
        if (ownerView && owner) {
          return (
            <>
              {setup}
              <OwnerView machine={machine} owner={owner} state={state} onFalseAlarm={(t, pct) => gw.applyThreshold(t, pct)}
                onRepaired={() => void gw.afterRepair()} />
              <section className="owner-records" aria-label="Machine records">
                <h2 className="records-title">Records</h2>
                <div className="records-grid">
                  <RunHoursCard machineId={machine.id} />
                  <MaintenanceCard machineId={machine.id} phone={owner.phone} onRepaired={() => void gw.afterRepair()} />
                  <PlanHistory ownerId={owner.id} />
                  <ReportCard ownerId={owner.id} />
                  <AccountCard owner={owner} machine={machine} />
                </div>
              </section>
            </>
          );
        }
        const use3D = can3D();
        const learning = state.phase === "baseline";
        const status = state.sensorSilent ? "Sensor silent" : state.motorOff ? "Motor off" : learning ? "Learning normal vibration" : state.alertActive ? "Fault warning" : state.hot ? "Running hot"
          : state.phase === "monitoring" && state.baseline && (state.scoreValue ?? 0) > state.baseline.threshold ? "Unusual vibration"
          : state.phase === "monitoring" ? "Running normally" : "Idle";
        return (
          <>
          {setup}
          <div className="monitor-grid">
            <Tilt className={`card health-card ${use3D ? "" : "solo"}`} max={6} lift={10}>
              <HealthRing health={learning ? null : state.health} label={learning ? "learned" : "machine health"}
                learning={learning ? state.baselineProgress : undefined} />
              <div className="status-chip" style={{ borderColor: learning ? cc.mid : healthColor(state.health, cc), color: learning ? cc.mid : healthColor(state.health, cc) }}>
                <span className="dot" style={{ background: "currentColor" }} /> {status}
              </div>
              <ReadingClock state={state} />
              <dl className="mini-stats">
                <div><dt>Anomaly score</dt><dd>{state.scoreValue?.toFixed(2) ?? "—"}</dd></div>
                <div><dt>Threshold</dt><dd>{state.baseline?.threshold.toFixed(2) ?? "—"}</dd></div>
                <div><dt>Speed</dt><dd>{state.windowCount === 0 ? "—" : state.motorOff ? "0 rpm (off)" : `${Math.round(state.rpm)} rpm`}</dd></div>
                <div><dt>Readings</dt><dd>{state.windowCount}</dd></div>
                {state.temperatureC !== null && (
                  <div className={state.hot ? "hot" : ""}><dt>Motor temp</dt>
                    <dd>{state.temperatureC.toFixed(1)} °C{state.baseline?.tempC !== undefined && <small> normal {state.baseline.tempC.toFixed(0)}</small>}</dd></div>
                )}
              </dl>
            </Tilt>

            {use3D && (
              <section className="card twin-card">
                <div className="card-head">
                  <h2>Digital twin</h2>
                  <span className="muted small">{state.fault === "none" ? "drag to turn" : `${FAULT_LABELS[state.fault]} · ${Math.round(state.severity * 100)}%`}</span>
                </div>
                <Suspense fallback={<div className="twin-canvas" />}>
                  <MotorTwin health={learning ? null : state.health} fault={state.fault} severity={state.severity}
                    rpm={state.rpm} running={state.running} alert={state.alertActive} />
                </Suspense>
              </section>
            )}

            {owner && (
              <RepairPanel machineId={machine.id} owner={owner} />
            )}

          </div>
          </>
        );
      }}
    </MachineFrame>
  );
}
