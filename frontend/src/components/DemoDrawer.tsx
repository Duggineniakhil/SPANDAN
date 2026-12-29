/**
 * Demo controls for the simulated sensor (it stands in for the real motor): pause, go offline, re-learn and
 * inject a fault. Kept in a side drawer so the monitor shows only what the owner would see.
 */
import { AnimatePresence, motion } from "framer-motion";
import { Bluetooth, BluetoothOff, CloudUpload, Cpu, Mic, Pause, Play, Plug, RotateCcw, Unplug, Wifi, WifiOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { bluetoothSupported } from "../lib/ble";
import { micSupported } from "../lib/mic";
import { createPortal } from "react-dom";
import type { Gateway, GatewayState } from "../lib/gateway";
import { t as tr, useT } from "../lib/i18n";
import { type FaultType } from "../lib/signal";

export const DEMO_FAULTS: { id: FaultType; tag: string; hintKey: "demo.hintOk" | "demo.hintBrg" | "demo.hintMech" }[] = [
  { id: "none", tag: "OK", hintKey: "demo.hintOk" },
  { id: "bearing_outer", tag: "BRG", hintKey: "demo.hintBrg" },
  { id: "imbalance", tag: "IMB", hintKey: "demo.hintMech" },
  { id: "looseness", tag: "LSE", hintKey: "demo.hintMech" },
];

/** Short state for the button that opens the drawer, so the presenter sees what is injected. */
export function demoSummary(s: GatewayState): string {
  const parts = [];
  if (!s.running) parts.push(tr("demo.sumPaused"));
  if (!s.online) parts.push(tr("demo.sumOffline"));
  if (s.source === "bluetooth") parts.push(s.bleLinked ? tr("demo.sumConnected", { name: s.sensorName ?? "" }) : tr("demo.sumReconnecting"));
  if (s.source === "microphone") parts.push(tr("demo.sumMic"));
  if (!s.sensorConnected) parts.push(s.sensorSilent ? tr("demo.sumSilent") : tr("demo.sumUnplugged"));
  else if (s.sensorSilent) parts.push(tr("demo.sumSilent"));
  if (s.fault !== "none") parts.push(tr(`signals.fault_${s.fault}`).toLowerCase());
  return parts.join(" · ");
}

export default function DemoDrawer({ open, gw, state, onClose }: {
  open: boolean; gw: Gateway; state: GatewayState; onClose: () => void;
}) {
  const { t } = useT();
  const closeRef = useRef<HTMLButtonElement>(null);
  const learning = state.phase === "baseline";
  const real = state.source !== "simulated";
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  async function pair() {
    setPairing(true); setPairError(null);
    try {
      await gw.connectBluetooth();
    } catch (e) {
      const err = e as Error;
      if (err.name !== "NotFoundError") setPairError(err.message); // NotFoundError = picker closed without choosing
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
      setPairError(err.name === "NotAllowedError" ? t("demo.micRefused") : err.message);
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
                <span className="kicker">{state.source === "microphone" ? t("demo.srcMic") : real ? t("demo.srcBle") : t("demo.srcSim")}</span>
                <h2 id="demo-title">{t("nav.demoControls")}</h2>
              </div>
              <button ref={closeRef} className="btn btn-ghost icon-btn" onClick={onClose} aria-label={t("demo.close")}>
                <X size={18} />
              </button>
            </header>

            <section className="demo-section">
              <h3>{t("demo.sensorInput")}</h3>
              {real ? (
                <>
                  <p className="small">
                    {state.source === "microphone" ? <><Mic size={14} className="volt" /> {t("demo.listeningMic")}<b>{t("demo.listeningMicBold")}</b>{t("demo.listeningMicRest")}</>
                      : state.bleLinked ? <><Bluetooth size={14} className="volt" /> <b>{state.sensorName}</b>{t("demo.bleConnected")}</>
                      : <><BluetoothOff size={14} /> <b>{state.sensorName}</b>{t("demo.bleReconnecting")}</>}
                    {state.droppedWindows > 0 && <span className="muted">{t("demo.droppedWindows", { n: state.droppedWindows })}</span>}
                  </p>
                  <div className="demo-row">
                    <button className="btn btn-ghost" onClick={() => void gw.useSimulator()}><Cpu size={16} /> {t("demo.useSim")}</button>
                  </div>
                </>
              ) : (
                <>
                  <p className="muted small">{t("demo.simHint")}</p>
                  <div className="demo-row">
                    <button className="btn btn-ghost" disabled={pairing || !bluetoothSupported()} onClick={() => void pair()}
                      title={bluetoothSupported() ? t("demo.pairBleTitle") : t("demo.pairBleDisabled")}>
                      <Bluetooth size={16} /> {pairing ? t("demo.connecting") : t("demo.pairBle")}
                    </button>
                    <button className="btn btn-ghost" disabled={pairing || !micSupported()} onClick={() => void listen()}
                      title={t("demo.useMicTitle")}>
                      <Mic size={16} /> {t("demo.useMic")}
                    </button>
                  </div>
                  {!bluetoothSupported() && <p className="muted small">{t("demo.noBleBrowser")}</p>}
                </>
              )}
              {pairError && <p className="error small">{pairError}</p>}
            </section>

            <section className="demo-section">
              <h3>{t("demo.sensorSection")}</h3>
              <div className="demo-row">
                <button className="btn btn-ghost" onClick={() => (state.running ? gw.pause() : gw.start())}>
                  {state.running ? <><Pause size={16} /> {t("demo.pause")}</> : <><Play size={16} /> {t("demo.resume")}</>}
                </button>
                <button className={`btn ${state.online ? "btn-ghost" : "btn-warn"}`} onClick={() => gw.setOnline(!state.online)}>
                  {state.online ? <><Wifi size={16} /> {t("demo.online")}</> : <><WifiOff size={16} /> {t("demo.offline")}</>}
                </button>
                <button className={`btn ${state.sensorConnected ? "btn-ghost" : "btn-warn"}`} disabled={real} onClick={() => gw.setSensorConnected(!state.sensorConnected)}
                  title={t("demo.unplugTitle")}>
                  {state.sensorConnected ? <><Unplug size={16} /> {t("demo.unplug")}</> : <><Plug size={16} /> {t("demo.plugIn")}</>}
                </button>
                <button className="btn btn-ghost" onClick={() => void gw.startBaseline()} title={t("demo.relearnTitle")}>
                  <RotateCcw size={16} /> {t("demo.relearn")}
                </button>
              </div>
              <div className="sync-row">
                <CloudUpload size={16} />
                <span><b>{state.synced}</b> {t("demo.uploaded")}</span>
                <span><b>{state.queued}</b> {t("demo.waiting")}{!state.online && t("demo.offlineTag")}</span>
                <span title={t("demo.storedTitle")}><b>{state.stored}</b> {t("demo.onDevice")}</span>
                {state.duplicates > 0 && <span><b>{state.duplicates}</b> {t("demo.alreadyStored")}</span>}
              </div>
            </section>

            <section className="demo-section">
              <h3>{t("demo.injectFault")}</h3>
              <p className="muted small">{real ? t("demo.realInputHint") : t("demo.simFaultHint")}</p>
              <div className="demo-faults">
                {DEMO_FAULTS.map((f) => (
                  <motion.button key={f.id} whileTap={{ scale: 0.97 }} disabled={learning || real}
                    className={`fault-btn ${state.fault === f.id ? "active" : ""}`} onClick={() => gw.injectFault(f.id, state.progressive)}>
                    <span className="fault-emoji">{f.tag}</span>
                    <span className="demo-fault-text">
                      {f.id === "none" ? t("demo.healthyRepaired") : t(`signals.fault_${f.id}`)}
                      <small>{t(f.hintKey)}</small>
                    </span>
                  </motion.button>
                ))}
              </div>
              <label className="toggle">
                <input type="checkbox" checked={state.progressive} onChange={(e) => gw.injectFault(state.fault, e.target.checked)} />
                {t("demo.progressive")}
              </label>
              {state.fault !== "none" && (
                <div className="severity">
                  <span>{t("demo.severity")}</span>
                  <div className="sev-track"><motion.div className="sev-fill" animate={{ width: `${state.severity * 100}%` }} /></div>
                  <span>{Math.round(state.severity * 100)}%</span>
                </div>
              )}
              {learning && <p className="hint">{t("demo.unlockHint")}</p>}
            </section>
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}
