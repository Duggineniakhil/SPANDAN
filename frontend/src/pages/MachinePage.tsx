/** The machine: is it okay, and the repair plan. Owner view (plain words) or technical view (health, twin, plan). */
import { motion } from "framer-motion";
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
import LearningControls from "../components/LearningControls";
import PlanHistory from "../components/PlanHistory";
import ReadingClock from "../components/ReadingClock";
import RunHoursCard from "../components/RunHoursCard";
import { Tilt } from "../components/Tilt";
import { BASELINE_WINDOWS } from "../lib/gateway";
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
      {({ machine, owner, gw, state }) => {
        if (ownerView && owner) {
          return (
            <>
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
        const status = state.sensorSilent ? "Sensor silent" : learning ? "Learning normal vibration" : state.alertActive ? "Fault warning" : state.hot ? "Running hot"
          : state.phase === "monitoring" && state.baseline && (state.scoreValue ?? 0) > state.baseline.threshold ? "Unusual vibration"
          : state.phase === "monitoring" ? "Running normally" : "Idle";
        return (
          <div className="monitor-grid">
            <Tilt className={`card health-card ${use3D ? "" : "solo"}`} max={6} lift={10}>
              <HealthRing health={learning ? null : state.health} label={learning ? "learned" : "machine health"}
                learning={learning ? state.baselineProgress : undefined} />
              <div className="status-chip" style={{ borderColor: learning ? cc.mid : healthColor(state.health, cc), color: learning ? cc.mid : healthColor(state.health, cc) }}>
                <span className="dot" style={{ background: "currentColor" }} /> {status}
              </div>
              {learning && (
                <div className="progress">
                  <motion.div className="progress-bar" animate={{ width: `${state.baselineProgress * 100}%` }} />
                  <span>{Math.round(state.baselineProgress * BASELINE_WINDOWS)} / {BASELINE_WINDOWS} readings</span>
                </div>
              )}
              <ReadingClock state={state} />
              <LearningControls gw={gw} state={state} />
              <dl className="mini-stats">
                <div><dt>Anomaly score</dt><dd>{state.scoreValue?.toFixed(2) ?? "—"}</dd></div>
                <div><dt>Threshold</dt><dd>{state.baseline?.threshold.toFixed(2) ?? "—"}</dd></div>
                <div><dt>Speed</dt><dd>{Math.round(state.rpm)} rpm</dd></div>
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
        );
      }}
    </MachineFrame>
  );
}
