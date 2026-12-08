/**
 * Shared top of the machine pages (Machine, Signals, Messages): name, demo controls, the live alert banner, and
 * the "not set up / can't load / loading" states. Pages render inside it once the sensor is ready.
 */
import { AnimatePresence, motion } from "framer-motion";
import { Bell, SlidersHorizontal, Unplug } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import DemoDrawer, { demoSummary } from "./DemoDrawer";
import { session, type Machine, type Owner } from "../lib/api";
import type { Gateway, GatewayState } from "../lib/gateway";
import { useMachine } from "../lib/machine";

export interface Ready { machine: Machine; owner: Owner | null; gw: Gateway; state: GatewayState }

export default function MachineFrame({ kicker, actions, banner = true, children }: {
  kicker: string;
  actions?: ReactNode;
  banner?: boolean;           // the live "unusual vibration" banner (hidden on the owner's plain-words view)
  children: (r: Ready) => ReactNode;
}) {
  const { ids, machine, owner, gw, state, error } = useMachine();
  const [demoOpen, setDemoOpen] = useState(false);
  const closeDemo = useCallback(() => setDemoOpen(false), []);

  if (!ids) {
    return (
      <div className="page center-page">
        <h1>No machine set up yet</h1>
        <p className="muted">Pair a machine first, then come back here to watch it live.</p>
        <Link to="/setup" className="btn btn-primary">Go to setup</Link>
      </div>
    );
  }
  if (error) {
    return (
      <div className="page center-page">
        <h1>Couldn't load the machine</h1>
        <p className="error">{error}</p>
        <p className="muted">Is the backend running? If the database was reset, set the machine up again.</p>
        <button className="btn btn-ghost" onClick={() => { session.clear(); location.href = "/setup"; }}>Set up again</button>
      </div>
    );
  }
  if (!state || !machine || !gw) return <div className="page center-page"><div className="loader" /></div>;

  return (
    <div className="page monitor">
      <header className="monitor-head">
        <div>
          <span className="kicker">{kicker}</span>
          <h1>{machine.name}</h1>
          <p className="muted small">{machine.motor_rpm} RPM · bearing {machine.bearing_model} · 1 reading/second (stands for 1/minute)</p>
        </div>
        <div className="head-actions">
          {actions}
          <button className="btn btn-ghost demo-open-btn" onClick={() => setDemoOpen(true)} aria-haspopup="dialog"
            title="Pause, go offline, re-learn or inject a fault into the simulated sensor">
            <SlidersHorizontal size={16} /> Demo controls
            {demoSummary(state) && <span className="demo-state">{demoSummary(state)}</span>}
          </button>
        </div>
      </header>
      <DemoDrawer open={demoOpen} gw={gw} state={state} onClose={closeDemo} />

      {banner && (
        <AnimatePresence>
          {state.sensorSilent && (
            <motion.div className="alert-banner silent-banner" initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20 }}>
              <Unplug size={22} />
              <div>
                <strong>The sensor has stopped sending readings</strong> (last one at {new Date(state.silentSince ?? Date.now()).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false })}).{" "}
                <span className="muted">Health and alerts are paused until it is back. Check the sensor clip, cable and battery.</span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      )}
      {banner && (
        <AnimatePresence>
          {state.alertActive && (
            <motion.div className="alert-banner" initial={{ opacity: 0, y: -20, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -20 }}>
              <Bell className="ring-bell" size={22} />
              <div>
                <strong>Unusual vibration on {machine.name}.</strong>{" "}
                Biggest changes: {state.contributors.map((c) => c.name.replace(/_/g, " ")).join(", ")}.
                <span className="muted"> Sent to the cloud: the diagnosis and repair plan are on the <Link to="/machine">Machine</Link> page.</span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      )}
      {children({ machine, owner, gw, state })}
    </div>
  );
}
