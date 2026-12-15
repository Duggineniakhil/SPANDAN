/** First-time setup, in order, on the Machine page: connect the sensor box, learn the normal sound, then watching.
 *  Shown to the main phone until the machine is being watched. Joined (member) phones only get a note: learning is
 *  done on the main phone. Also shows "Reconnect sensor" after a reload when the browser could not do it by itself. */
import { motion } from "framer-motion";
import { Bluetooth, BluetoothOff, Check, Play, RotateCcw } from "lucide-react";
import { useState } from "react";
import { BASELINE_WINDOWS, LEARN_PERIOD_S, bleErrorText, type Gateway, type GatewayState } from "../lib/gateway";
import { bluetoothSupported } from "../lib/ble";
import LearningControls from "./LearningControls";

export default function SetupCard({ gw, state, onTryDemo }: { gw: Gateway; state: GatewayState; onTryDemo: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const watching = state.phase === "monitoring";
  const demo = state.source === "simulated";
  const sensorBar = <SensorBar gw={gw} state={state} connect={() => void connect()} busy={busy} error={error} />;
  if (watching && !state.needsReconnect && !state.chipFault && !(demo && state.main)) return sensorBar;

  if (!state.main) {
    return (
      <>
        <section className="card setup-card" aria-label="Setup">
          <h2>Setup happens on the main phone</h2>
          <p className="muted small">Learning is done on the owner's main phone. This phone only watches. It will show the machine's health once that is done.</p>
        </section>
        {state.needsReconnect || state.source === "none" ? sensorBar : null}
      </>
    );
  }

  async function connect() {
    setBusy(true); setError(null);
    try {
      await gw.connectBluetooth();
    } catch (e) {
      setError(bleErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  const connectButton = (
    <button className="btn btn-primary" disabled={busy || !bluetoothSupported()} onClick={() => void connect()}>
      <Bluetooth size={15} /> {busy ? "Connecting…" : state.needsReconnect ? "Reconnect sensor" : "Connect sensor box"}
    </button>
  );

  if (watching && demo && !state.needsReconnect) {
    return (
      <section className="card setup-card" aria-label="Setup">
        <h2>Showing demo data</h2>
        <ol className="setup-steps">
          <li className="setup-step active">
            <b>Connect the sensor box</b>
            <span className="muted small">These readings are made up. Switch the box on, clip it on the motor, then tap the button.</span>
            <div className="setup-actions">{connectButton}<LearnAgain gw={gw} state={state} /></div>
            {!bluetoothSupported() && <span className="muted small">This browser has no Bluetooth. Use Chrome on Android or a laptop.</span>}
            {error && <span className="error small">{error}</span>}
            {state.notice && <span className="error small">{state.notice}</span>}
          </li>
        </ol>
      </section>
    );
  }

  const linked = state.source === "simulated" || state.source === "microphone" || (state.source === "bluetooth" && state.bleLinked);
  const learning = state.phase === "baseline";
  const mins = Math.round((BASELINE_WINDOWS * LEARN_PERIOD_S) / 60 * 10) / 10;
  const reconnecting = state.source === "bluetooth" && !state.bleLinked && !state.needsReconnect;
  const step = (done: boolean, active: boolean) => `setup-step ${done ? "done" : active ? "active" : ""}`;

  return (
    <section className="card setup-card" aria-label="Setup">
      <h2>{state.needsReconnect ? "Reconnect the sensor box" : "Set up this machine"}</h2>
      <ol className="setup-steps">
        <li className={step(linked, !linked)}>
          <b>{linked && <Check size={14} />} Connect the sensor box</b>
          {linked ? (
            demo ? (
              <>
                <span className="muted small">Using demo data. Have the sensor box? Connect it instead.</span>
                <div className="setup-actions">{connectButton}</div>
                {error && <span className="error small">{error}</span>}
              </>
            ) : (
              <>
                <span className="muted small">{state.sensorName ?? "Connected."}</span>
                {state.chipFault && <span className="error small">Sensor chip not found inside the box: check the wiring. Learning waits until it answers.</span>}
              </>
            )
          ) : reconnecting ? (
            <span className="muted small">Reconnecting to {state.sensorName}…</span>
          ) : (
            <>
              <span className="muted small">Switch the box on, clip it on the motor, then tap the button.</span>
              <div className="setup-actions">
                {connectButton}
                {state.source === "none" && (
                  <button className="link-btn" onClick={onTryDemo}>No sensor box yet? Try the demo</button>
                )}
              </div>
              {!bluetoothSupported() && <span className="muted small">This browser has no Bluetooth. Use Chrome on Android or a laptop.</span>}
              {error && <span className="error small">{error}</span>}
            </>
          )}
        </li>
        <li className={step(watching, linked && !watching)}>
          <b>Learn the normal sound</b>
          {state.notice && <span className="error small">{state.notice}</span>}
          <span className="muted small">Takes about {mins} minutes. Keep the motor running at its normal load.</span>
          {linked && !learning && !watching && (
            <div className="setup-actions">
              <button className="btn btn-primary" onClick={() => void gw.startBaseline()}><Play size={15} /> Start learning</button>
            </div>
          )}
          {learning && (
            <>
              <div className="progress">
                <motion.div className="progress-bar" animate={{ width: `${state.baselineProgress * 100}%` }} />
                <span>{Math.round(state.baselineProgress * BASELINE_WINDOWS)} / {BASELINE_WINDOWS} readings</span>
              </div>
              <LearningControls gw={gw} state={state} />
            </>
          )}
        </li>
        <li className={step(watching, false)}>
          <b>{watching && <Check size={14} />} Watching</b>
          <span className="muted small">The machine's health and alerts show here once learning is done.</span>
        </li>
      </ol>
    </section>
  );
}

/** "Learn again" for the main phone: replaces the old normal, so it asks first. */
function LearnAgain({ gw, state }: { gw: Gateway; state: GatewayState }) {
  if (!state.main || state.source === "none") return null;
  return (
    <button className="btn btn-ghost" title="Learn this machine's normal vibration again, e.g. after a repair"
      onClick={() => { if (window.confirm("Learn this machine again? The old normal is replaced.")) void gw.startBaseline(); }}>
      <RotateCcw size={15} /> Learn again
    </button>
  );
}

/** Always on the Machine page once watching: connect the sensor box (every phone), disconnect it, learn again (main phone). */
function SensorBar({ gw, state, connect, busy, error }: { gw: Gateway; state: GatewayState; connect: () => void; busy: boolean; error: string | null }) {
  const ble = state.source === "bluetooth";
  return (
    <section className="card setup-card" aria-label="Sensor box">
      <h2>Sensor box</h2>
      <p className="muted small">{ble ? `${state.sensorName ?? "Sensor box"} ${state.bleLinked ? "connected" : "not linked: reconnecting"}` : state.source === "none" ? "No sensor box connected." : "Not using the sensor box."}</p>
      <div className="setup-actions">
        {!ble && (
          <button className="btn btn-primary" disabled={busy || !bluetoothSupported()} onClick={connect}>
            <Bluetooth size={15} /> {busy ? "Connecting…" : state.needsReconnect ? "Reconnect sensor" : "Connect sensor box"}
          </button>
        )}
        {ble && (
          <button className="btn btn-ghost" onClick={() => {
            if (window.confirm(`Disconnect ${state.sensorName ?? "the sensor"}? It stops watching the machine until you connect it again.`)) gw.disconnectSensor();
          }}><BluetoothOff size={15} /> Disconnect sensor</button>
        )}
        <LearnAgain gw={gw} state={state} />
      </div>
      {!ble && !bluetoothSupported() && <span className="muted small">This browser has no Bluetooth. Use Chrome on Android or a laptop.</span>}
      {error && <p className="error small">{error}</p>}
      {state.notice && <p className="error small">{state.notice}</p>}
    </section>
  );
}
