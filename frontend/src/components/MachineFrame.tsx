/**
 * Shared top of the machine pages (Machine, Signals, Messages): name, demo controls, the live alert banner, and
 * the "not set up / can't load / loading" states. Pages render inside it once the sensor is ready.
 */
import { AnimatePresence, motion } from "framer-motion";
import { Bell, SlidersHorizontal, Thermometer, Unplug } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import DemoDrawer, { demoSummary } from "./DemoDrawer";
import { api, session, type Machine, type Owner } from "../lib/api";
import { inputText, type Gateway, type GatewayState } from "../lib/gateway";
import { useMachine } from "../lib/machine";

const REMOVED_TEXT = "This phone was removed from the mill, or the machine was removed. Join again with a code or set up again.";

export interface Ready { machine: Machine; owner: Owner | null; gw: Gateway; state: GatewayState; openDemo: () => void }

export default function MachineFrame({ kicker, showSource = false, actions, banner = true, children }: {
  kicker: string;
  showSource?: boolean;       // add where the readings come from ("Bluetooth sensor", …) to the kicker
  actions?: ReactNode;
  banner?: boolean;           // the live "unusual vibration" banner (hidden on the owner's plain-words view)
  children: (r: Ready) => ReactNode;
}) {
  const { ids, machine, owner, gw, state, error, connect, switchMachine } = useMachine();
  const [demoOpen, setDemoOpen] = useState(false);
  // The owner's other machines (set up on /setup), to switch between them here.
  const [mine, setMine] = useState<Machine[]>([]);
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    api.listMachines(ids.ownerId).then((m) => { if (alive) setMine(m); }).catch(() => {});
    return () => { alive = false; };
  }, [ids?.ownerId, machine?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // a phone that was removed (or a machine that is gone) must not keep a session that fails on every load
  useEffect(() => { if ([401, 403, 404].includes(error?.status ?? 0)) session.clear(); }, [error?.status]);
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
  if (error || state?.removed) {
    // Server down: retry, never push the owner into clearing their machine. This phone removed, or the machine gone
    // (401, 403, 404): the saved session is no use, join or set up again.
    const gone = state?.removed || [401, 403, 404].includes(error?.status ?? 0);
    return (
      <div className="page center-page">
        <h1>{gone ? "This phone or machine is no longer on the mill" : "Couldn't load the machine"}</h1>
        <p className="muted">{gone ? REMOVED_TEXT : error?.message}</p>
        {gone
          ? <button className="btn btn-primary" onClick={() => { session.clear(); location.href = "/setup"; }}>Join or set up again</button>
          : <RetryButton onRetry={() => connect()} />}
      </div>
    );
  }
  if (!state || !machine || !gw) return <Connecting />;
  if (state.otherTab) {
    return (
      <div className="page center-page">
        <h1>This machine is open in another tab</h1>
        <p className="muted">Only one tab can watch a machine at a time. Close the other tab, then reload this one.</p>
      </div>
    );
  }
  const input = inputText(state);

  return (
    <div className="page monitor">
      <header className="monitor-head">
        <div>
          <span className="kicker">{showSource ? `${kicker} · ${input.source}` : kicker}</span>
          <h1>{machine.name}{state.source === "simulated" && <span className="demo-badge" title="Readings are made up by the built-in simulator">Demo data</span>}</h1>
          <p className="muted small">{machine.motor_rpm} RPM · bearing {machine.bearing_model} · {input.cadence}</p>
        </div>
        <div className="head-actions">
          {mine.length > 1 && (
            <select className="machine-switch" value={machine.id} aria-label="Switch machine"
              onChange={(e) => switchMachine(e.target.value)}>
              {mine.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          )}
          {actions}
          <button className="btn btn-ghost demo-open-btn" onClick={() => setDemoOpen(true)} aria-haspopup="dialog"
            title="Pause, go offline, use the microphone or the demo, or try a fault">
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
          {state.hot && !state.alertActive && (
            <motion.div className="alert-banner" initial={{ opacity: 0, y: -20, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -20 }}>
              <Thermometer size={22} />
              <div>
                <strong>{machine.name} is running hot: {state.temperatureC?.toFixed(1)} °C</strong>
                {state.baseline?.tempC !== undefined && <> ({((state.temperatureC ?? 0) - state.baseline.tempC).toFixed(0)} °C above its normal)</>}.{" "}
                <span className="muted">Check the load (overload, jammed feed) and the cooling (vents blocked by flour dust).</span>
              </div>
            </motion.div>
          )}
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
      {children({ machine, owner, gw, state, openDemo: () => setDemoOpen(true) })}
    </div>
  );
}

/** Spinner, then a word on what it's waiting for if the server is slow. */
function Connecting() {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 2500); return () => clearTimeout(t); }, []);
  return (
    <div className="page center-page" role="status" aria-live="polite">
      <div className="loader" />
      {slow && <p className="muted small">Connecting to the SPANDAN server…</p>}
    </div>
  );
}

/** "Try again" that also retries by itself every 15 s, with a countdown. */
function RetryButton({ onRetry }: { onRetry: () => void }) {
  const [left, setLeft] = useState(15);
  useEffect(() => {
    const t = setInterval(() => setLeft((s) => (s <= 1 ? (onRetry(), 15) : s - 1)), 1000);
    return () => clearInterval(t);
  }, [onRetry]);
  return (
    <button className="btn btn-primary" onClick={onRetry}>
      Try again <span className="mono retry-count">· auto in {left}s</span>
    </button>
  );
}

