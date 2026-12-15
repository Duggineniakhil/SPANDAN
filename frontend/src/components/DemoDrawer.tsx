/**
 * Demo controls for the simulated sensor (it stands in for the real motor): pause, go offline, re-learn and
 * inject a fault. Kept in a side drawer so the monitor shows only what the owner would see.
 */
import { AnimatePresence, motion } from "framer-motion";
import { Bluetooth, BluetoothOff, CloudUpload, Cpu, Download, Mic, Pause, Play, Plug, RotateCcw, Unplug, Wifi, WifiOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { bluetoothSupported } from "../lib/ble";
import { micSupported } from "../lib/mic";
import { createPortal } from "react-dom";
import { bleErrorText, type Gateway, type GatewayState } from "../lib/gateway";
import { FAULT_LABELS, type FaultType } from "../lib/signal";

export const DEMO_FAULTS: { id: FaultType; tag: string; hint: string }[] = [
  { id: "none", tag: "OK", hint: "Healthy, or just repaired" },
  { id: "bearing_outer", tag: "BRG", hint: "Needs a new bearing" },
  { id: "imbalance", tag: "IMB", hint: "Mechanic only" },
  { id: "looseness", tag: "LSE", hint: "Mechanic only" },
];

/** Short state for the button that opens the drawer, so the presenter sees what is injected. */
export function demoSummary(s: GatewayState): string {
  const parts = [];
  if (s.source === "none") return "no sensor";
  if (s.source === "simulated") parts.push("demo data");
  if (!s.running) parts.push("paused");
  if (!s.online) parts.push("offline");
  if (s.source === "bluetooth") parts.push(s.bleLinked ? `${s.sensorName} connected` : "sensor reconnecting");
  if (s.source === "microphone") parts.push("microphone");
  if (!s.sensorConnected) parts.push(s.sensorSilent ? "sensor silent" : "sensor unplugged");
  else if (s.sensorSilent) parts.push("sensor silent");
  if (s.fault !== "none") parts.push(FAULT_LABELS[s.fault].toLowerCase());
  return parts.join(" · ");
}

export default function DemoDrawer({ open, gw, state, onClose }: {
  open: boolean; gw: Gateway; state: GatewayState; onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const learning = state.phase === "baseline";
  const none = state.source === "none";
  const real = state.source === "bluetooth" || state.source === "microphone";
  const canInject = state.source === "simulated" || state.source === "bluetooth"; // test board: sent to it; real box: mixed into its readings
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [fw, setFw] = useState<{ busy: boolean; pct: number; msg: string | null; ok: boolean }>({ busy: false, pct: 0, msg: null, ok: false });

  async function updateFirmware(file: File | undefined) {
    if (!file) return;
    setFw({ busy: true, pct: 0, msg: null, ok: false });
    try {
      const image = new Uint8Array(await file.arrayBuffer());
      await gw.updateSensorFirmware(image, (sent, total) => setFw((f) => ({ ...f, pct: Math.round((sent / total) * 100) })));
      setFw({ busy: false, pct: 100, msg: "Sensor updated. It is restarting and will reconnect by itself.", ok: true });
    } catch (e) {
      setFw({ busy: false, pct: 0, msg: (e as Error).message, ok: false });
    }
    if (fileRef.current) fileRef.current.value = ""; // the same file can be picked again
  }

  async function pair() {
    setPairing(true); setPairError(null);
    try {
      await gw.connectBluetooth();
    } catch (e) {
      const err = e as Error;
      setPairError(bleErrorText(err)); // null when the picker was closed without choosing
    } finally {
      setPairing(false);
    }
  }

  async function listen() {
    setPairing(true); setPairError(null);
    try {
      await gw.connectMicrophone();
    } catch (e) {
      const err = e as Error;
      setPairError(err.name === "NotAllowedError" ? "Microphone permission was refused." : err.message);
    } finally {
      setPairing(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Rendered into <body>: the page-turn transition gives each page a transform, which would trap a fixed panel under the nav.
  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="demo-backdrop" onClick={onClose}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.aside className="demo-drawer" role="dialog" aria-modal="true" aria-labelledby="demo-title"
            initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}>
            <header className="demo-head">
              <div>
                <span className="kicker">{state.source === "microphone" ? "Phone microphone" : real ? (state.testBoard ? "Test board · Bluetooth" : "Real sensor · Bluetooth") : none ? "No sensor yet" : "Demo data"}</span>
                <h2 id="demo-title">Demo controls</h2>
              </div>
              <button ref={closeRef} className="btn btn-ghost icon-btn" onClick={onClose} aria-label="Close demo controls">
                <X size={18} />
              </button>
            </header>

            <section className="demo-section">
              <h3>Sensor input</h3>
              {real ? (
                <>
                  <p className="small">
                    {state.source === "microphone" ? <><Mic size={14} className="volt" /> Listening with the <b>phone microphone</b>. Only features leave the phone; no sound is recorded or uploaded.</>
                      : state.bleLinked ? <><Bluetooth size={14} className="volt" /> <b>{state.sensorName}</b> connected over Bluetooth</>
                      : <><BluetoothOff size={14} /> <b>{state.sensorName}</b> out of reach; reconnecting…</>}
                    {state.sensorFw && <span className="muted"> · firmware {state.sensorFw}</span>}
                    {state.droppedWindows > 0 && <span className="muted"> · {state.droppedWindows} incomplete windows discarded</span>}
                  </p>
                  {state.chipFault && state.source === "bluetooth" && <p className="error small">Sensor chip not found: check the wiring.</p>}
                  <div className="demo-row">
                    {state.source === "bluetooth" ? (
                      // switching to demo data would drop the sensor: only an explicit Disconnect lets it go
                      <button className="btn btn-ghost" onClick={() => {
                        if (window.confirm(`Disconnect ${state.sensorName ?? "the sensor"}? It stops watching the machine until you connect it again.`)) gw.disconnectSensor();
                      }}><BluetoothOff size={16} /> Disconnect sensor</button>
                    ) : <button className="btn btn-ghost" onClick={() => void gw.useSimulator()}><Cpu size={16} /> Use demo data</button>}
                  </div>
                  {state.source === "bluetooth" && state.main && (
                    <div className="demo-row">
                      <input ref={fileRef} type="file" accept=".bin" hidden onChange={(e) => void updateFirmware(e.target.files?.[0])} />
                      <button className="btn btn-ghost" disabled={fw.busy || !state.bleLinked || !state.sensorCanUpdate}
                        title={state.sensorCanUpdate ? "Choose the new firmware .bin file" : "This sensor's firmware is too old to update over Bluetooth: flash it once with a cable"}
                        onClick={() => fileRef.current?.click()}>
                        <Download size={16} /> {fw.busy ? `Updating… ${fw.pct}%` : "Update sensor firmware"}
                      </button>
                      {fw.busy && <progress value={fw.pct} max={100} aria-label="Firmware update progress" />}
                    </div>
                  )}
                  {fw.busy && <p className="muted small">Keep this screen on and stay close to the sensor.</p>}
                  {fw.msg && <p className={fw.ok ? "small" : "error small"}>{fw.msg}</p>}
                </>
              ) : (
                <>
                  <p className="muted small">{none ? "No sensor connected yet." : "Showing demo data."} Pair the clip-on ESP32 sensor, lay this phone on the motor and listen with its microphone, or try the demo.</p>
                  <div className="demo-row">
                    <button className="btn btn-ghost" disabled={pairing || !bluetoothSupported()} onClick={() => void pair()}
                      title={bluetoothSupported() ? "Opens the Bluetooth picker: choose SPANDAN-…" : "Needs Chrome on Android or a laptop, over https or localhost"}>
                      <Bluetooth size={16} /> {pairing ? "Connecting…" : "Pair Bluetooth sensor"}
                    </button>
                    <button className="btn btn-ghost" disabled={pairing || !micSupported()} onClick={() => void listen()}
                      title="Asks for the microphone. Only vibration features leave the phone, never the sound.">
                      <Mic size={16} /> Use phone microphone
                    </button>
                    {none && <button className="btn btn-ghost" onClick={() => void gw.useSimulator()}><Cpu size={16} /> Use demo data</button>}
                  </div>
                  {!bluetoothSupported() && <p className="muted small">This browser has no Bluetooth (use Chrome on Android or a laptop).</p>}
                </>
              )}
              {pairError && <p className="error small">{pairError}</p>}
            </section>

            <section className="demo-section">
              <h3>Sensor</h3>
              <div className="demo-row">
                <button className="btn btn-ghost" onClick={() => (state.running ? gw.stopReadings() : gw.resumeReadings())}>
                  {state.running ? <><Pause size={16} /> Pause</> : <><Play size={16} /> Resume</>}
                </button>
                <button className={`btn ${state.online ? "btn-ghost" : "btn-warn"}`} onClick={() => gw.setOnline(!state.online)}>
                  {state.online ? <><Wifi size={16} /> Online</> : <><WifiOff size={16} /> Offline</>}
                </button>
                <button className={`btn ${state.sensorConnected ? "btn-ghost" : "btn-warn"}`} disabled={real} onClick={() => gw.setSensorConnected(!state.sensorConnected)}
                  title="Unplug: the phone keeps running but gets no readings; after 5 minutes it warns the owner">
                  {state.sensorConnected ? <><Unplug size={16} /> Unplug sensor</> : <><Plug size={16} /> Plug in sensor</>}
                </button>
                <button className="btn btn-ghost" disabled={none || !state.main} onClick={() => void gw.startBaseline()}
                  title={state.main ? "Re-learn normal vibration, e.g. after a repair" : "Learning is done on the main phone"}>
                  <RotateCcw size={16} /> Re-learn
                </button>
              </div>
              <div className="sync-row">
                <CloudUpload size={16} />
                <span><b>{state.synced}</b> uploaded</span>
                <span><b>{state.queued}</b> waiting{!state.online && " (offline)"}</span>
                <span title="Every reading is saved on this device before upload and kept for 30 days"><b>{state.stored}</b> on this device</span>
                {state.duplicates > 0 && <span><b>{state.duplicates}</b> already stored</span>}
              </div>
            </section>

            <section className="demo-section">
              <h3>Inject a fault</h3>
              <p className="muted small">{!canInject ? "Off while a real input is in use: faults come from the motor itself."
                : state.source === "bluetooth" ? "The sensor's signal changes, and the whole chain runs as with a real fault."
                : "Watch the monitor react: alert, diagnosis, then a repair plan for the owner."}</p>
              <div className="demo-faults">
                {DEMO_FAULTS.map((f) => (
                  <motion.button key={f.id} whileTap={{ scale: 0.97 }} disabled={learning || !canInject}
                    className={`fault-btn ${state.fault === f.id ? "active" : ""}`} onClick={() => gw.injectFault(f.id, state.progressive)}>
                    <span className="fault-emoji">{f.tag}</span>
                    <span className="demo-fault-text">
                      {f.id === "none" ? "Healthy / repaired" : FAULT_LABELS[f.id]}
                      <small>{f.hint}</small>
                    </span>
                  </motion.button>
                ))}
              </div>
              <label className="toggle">
                <input type="checkbox" checked={state.progressive} disabled={real} onChange={(e) => gw.injectFault(state.fault, e.target.checked)} />
                Wear gets worse over time
              </label>
              {state.fault !== "none" && (
                <div className="severity">
                  <span>Fault severity</span>
                  <div className="sev-track"><motion.div className="sev-fill" animate={{ width: `${state.severity * 100}%` }} /></div>
                  <span>{Math.round(state.severity * 100)}%</span>
                </div>
              )}
              {learning && <p className="hint">Faults unlock once the baseline is learned.</p>}
            </section>
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}
