/**
 * Demo controls for the simulated sensor (stands in for the real motor): inject a fault, pause,
 * go offline, re-learn. Kept out of the owner's screens; opens from any app page.
 */
import { motion } from "framer-motion";
import { CloudUpload, Pause, Play, RotateCcw, Wifi, WifiOff, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { FAULT_LABELS, type FaultType } from "../lib/signal";
import { useMachine } from "../lib/machine";

const FAULTS: { id: FaultType; hint: string }[] = [
  { id: "none", hint: "Healthy, or just repaired" },
  { id: "bearing_outer", hint: "Needs a new bearing" },
  { id: "imbalance", hint: "Mechanic only" },
  { id: "looseness", hint: "Mechanic only" },
];

export default function DemoDrawer({ onClose }: { onClose: () => void }) {
  const { gw, state } = useMachine();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!gw || !state) return null;
  const learning = state.phase === "baseline";

  return (
    <>
      <motion.div className="drawer-scrim" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} />
      <motion.aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="demo-title"
        initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
        <div className="drawer-head">
          <div>
            <h2 id="demo-title">Demo controls</h2>
            <p className="muted small">The sensor is simulated. Change what the motor does and watch SPANDAN react.</p>
          </div>
          <button ref={closeRef} className="btn btn-quiet" onClick={onClose} aria-label="Close demo controls"><X size={18} /></button>
        </div>

        <section style={{ display: "grid", gap: 10 }}>
          <h3>Make the motor…</h3>
          <div className="fault-grid">
            {FAULTS.map((f) => (
              <button key={f.id} className={`fault-btn ${state.fault === f.id ? "active" : ""}`} disabled={learning}
                aria-pressed={state.fault === f.id} onClick={() => gw.injectFault(f.id, state.progressive)}>
                {f.id === "none" ? "Run healthy" : FAULT_LABELS[f.id]}
                <span>{f.hint}</span>
              </button>
            ))}
          </div>
          {learning && <p className="note">Faults unlock once the sensor has learned normal vibration.</p>}
          <label className="switch">
            <input type="checkbox" checked={state.progressive} onChange={(e) => gw.injectFault(state.fault, e.target.checked)} />
            Wear gets worse over time
          </label>
          {state.fault !== "none" && (
            <div style={{ display: "grid", gap: 6 }}>
              <span className="small">Fault strength: <b className="num">{Math.round(state.severity * 100)}%</b></span>
              <div className="learn-track"><i style={{ width: `${state.severity * 100}%`, background: "var(--bad)" }} /></div>
            </div>
          )}
        </section>

        <section style={{ display: "grid", gap: 10 }}>
          <h3>Sensor and phone</h3>
          <div className="btn-row">
            <button className="btn" onClick={() => (state.running ? gw.pause() : gw.start())}>
              {state.running ? <><Pause size={16} /> Pause sensor</> : <><Play size={16} /> Resume sensor</>}
            </button>
            <button className="btn" onClick={() => gw.setOnline(!state.online)} aria-pressed={!state.online}>
              {state.online ? <><WifiOff size={16} /> Go offline</> : <><Wifi size={16} /> Go online</>}
            </button>
            <button className="btn" onClick={() => void gw.startBaseline()} title="For example after a repair">
              <RotateCcw size={16} /> Re-learn normal
            </button>
          </div>
          <p className="sync"><CloudUpload size={16} /> <span><b className="num">{state.synced}</b> readings uploaded</span>
            <span><b className="num">{state.queued}</b> waiting{state.online ? "" : " (offline: kept on the phone)"}</span></p>
        </section>
      </motion.aside>
    </>
  );
}
