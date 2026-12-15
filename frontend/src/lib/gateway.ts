/**
 * Phone-gateway engine running in the browser (Member 1's pipeline, doc 04):
 * sensor window → features → anomaly score → health index → alert → queue → sync.
 *
 * Demo speed: one window every `intervalMs` stands for one minute on a real mill.
 */
import { ApiError, api, type SavedBaseline, type BatchResult, type TelemetryRow } from "./api";
import { AlertRule, HotRule, MODEL_VERSION, ema, fitAutoencoder, healthIndex, medianTemp, score, topContributors, type Baseline } from "./detector";
import { extractFeatures, type Spectrum } from "./features";
import { BleSensor, versionAtLeast, type BoxInfo, type BoxState, type SensorEvents } from "./ble";
import type { RunLogRow } from "./runlog";
import { MicSensor } from "./mic";
import { FS, generateWindow, withFault, type FaultType, type Window } from "./signal";
import { RETENTION_DAYS, deviceStore, type ReadingStore } from "./store";

export const BASELINE_WINDOWS = 30;
/** The real sensor sends a reading every 15 s while learning (30 readings ≈ 7.5 min), then one a minute. */
export const LEARN_PERIOD_S = 15;
export const MONITOR_PERIOD_S = 60;
const REPORT_RETRY_MS = 30_000;

/** Demo controls fault on a real box: a learning spoiled by a jolt can leave the alert line far above the motor's
 *  normal score, so the fault would never show. While the fault is on, use a line 3x the normal score instead. */
export function demoLine(s: Pick<GatewayState, "source" | "testBoard" | "fault" | "baseline">): Baseline {
  const b = s.baseline!;
  if (s.source !== "bluetooth" || s.testBoard || s.fault === "none") return b;
  return { ...b, threshold: Math.min(b.threshold, Math.max(3 * b.p50, b.p50 + 1)) };
}

/** Where readings come from and how often, in words for the page headers. */
export function inputText(s: Pick<GatewayState, "source" | "phase" | "testBoard" | "fault">): { source: string; cadence: string } {
  if (s.source === "none") return { source: "no sensor yet", cadence: "waiting for a sensor" };
  if (s.source === "bluetooth") {
    return { source: s.testBoard ? "Bluetooth test board" : "Bluetooth sensor", cadence: s.phase === "baseline" ? `1 reading every ${LEARN_PERIOD_S} s while learning`
      : s.testBoard && s.fault !== "none" ? `1 reading every ${LEARN_PERIOD_S} s while a test fault is on`
      : s.fault !== "none" ? `1 reading every ${LEARN_PERIOD_S} s` : "1 reading/minute" };
  }
  if (s.source === "microphone") return { source: "phone microphone", cadence: "1 reading every 2 s" };
  return { source: "simulated sensor", cadence: "1 reading/second (stands for 1/minute)" };
}
const RESEND_EVERY = 5; // readings between fresh alert windows while an alert stays active
const SYNC_EVERY = 10;
const DEVICE_ID = "web-gateway-01";
const MAX_HISTORY = 120;
const MACHINE_CHECK_MS = 30_000; // how often a running phone asks whether the machine was removed or reset elsewhere
const LEARN_KEEP_MS = 60 * 60_000; // learning readings saved on the phone are used again for up to 1 hour
/** The box shows "Motor off" only from this firmware on. */
export const MOTOR_OFF_FW = "0.2.1";
export const OLD_FW_NOTICE = `Update the sensor box (firmware ${MOTOR_OFF_FW} or newer) to show Motor off.`;
export const SERVER_DOWN_NOTICE = "Server not reachable: readings are kept on this phone.";
const STATE_CHECK_MS = 10_000; // how often uploads also ask the server whether the machine was repaired
/** No reading for this many reading intervals = the sensor went silent (M1-18: 5 minutes on a mill). */
export const SILENT_AFTER_READINGS = 5;

/** Notices when the sensor stops sending (loose clip, cable, flat battery) and when it comes back.
 *  Only time spent waiting counts: a paused phone is not a silent sensor, so call restart() on resume. */
export class SilenceWatch {
  private last: number;
  silent = false;
  constructor(private limitMs: number, now: number) { this.last = now; }
  restart(now: number) { this.last = now; }
  /** A reading arrived. Returns "back" if the sensor had been silent. */
  seen(now: number): "back" | null {
    this.last = now;
    if (!this.silent) return null;
    this.silent = false;
    return "back";
  }
  /** No reading this tick. Returns "silent" the first time the gap reaches the limit. */
  check(now: number): "silent" | null {
    if (this.silent || now - this.last < this.limitMs) return null;
    this.silent = true;
    return "silent";
  }
  since(): number { return this.last; }
}

export type Phase = "idle" | "baseline" | "monitoring";
/** Where readings come from: the built-in simulator, or the real ESP32 node over Bluetooth (doc 03). */
export type Source = "none" | "simulated" | "bluetooth" | "microphone";
/** The real sensor sends one 10 s window a minute: silent after 5 minutes without one (doc 03 §4). */
export const BLE_SILENT_AFTER_MS = 5 * 60_000;
/** The microphone sends a window every 2 s; 10 s without one means it stopped (permission, another app). */
export const MIC_SILENT_AFTER_MS = 10_000;

export interface Point {
  t: number;
  score: number | null;
  health: number | null;
  threshold: number | null;
}

export interface LogEntry {
  id: number;
  at: Date;
  kind: "info" | "alert" | "ok" | "sync" | "error";
  text: string;
}

export interface GatewayState {
  phase: Phase;
  running: boolean;
  online: boolean;
  sensorConnected: boolean;      // demo control: the clip-on sensor is plugged in and sending
  source: Source;                // "none" until the user picks a sensor or the demo: nothing is simulated by itself
  main: boolean;                 // the owner's main phone: only it learns the baseline (member phones just watch)
  otherTab: boolean;             // this machine is already open in another tab of this browser
  needsReconnect: boolean;       // a sensor was paired before, it is not linked, and a tap is needed to connect it
  sensorName: string | null;     // the paired Bluetooth node, e.g. SPANDAN-1A2B
  bleLinked: boolean;            // Bluetooth link up right now (it reconnects by itself)
  testBoard: boolean;            // the paired node has no accelerometer: it makes its own signal and takes faults
  chipFault: boolean;            // the box is up but cannot find its ADXL345 (wiring): it retries by itself
  sensorFw: string | null;       // firmware version the box reports (null before it is read)
  sensorCanUpdate: boolean;      // the box takes a firmware update over Bluetooth (older firmware cannot)
  droppedWindows: number;        // windows with a missing chunk or bad checksum, discarded
  sensorSilent: boolean;         // no reading for SILENT_AFTER_READINGS intervals (M1-18)
  silentSince: number | null;    // time of the last reading before the silence
  fault: FaultType;
  severity: number;
  progressive: boolean;
  windowCount: number;
  lastReadingAt: number | null;  // when the last reading arrived (ms), for the "next reading in …" countdown
  baselineProgress: number;
  baseline: Baseline | null;
  lastWave: Float64Array | null;
  spectrum: Spectrum | null;
  envSpectrum: Spectrum | null;
  rpm: number;
  health: number | null;
  scoreValue: number | null;
  alertActive: boolean;
  motorOff: boolean;             // the last reading had the motor stopped: nothing is compared, health holds
  offSince: number | null;       // when the motor stopped (ms), for "Motor off since 6:40 pm"
  temperatureC: number | null;   // motor body, from the sensor box's DS18B20 (or the simulator); null = no probe
  hot: boolean;                  // "motor running hot" warning (detector.ts HotRule), separate from health
  contributors: { name: string; z: number }[];
  history: Point[];
  queued: number;
  stored: number;                // readings kept on this device (last RETENTION_DAYS days)
  synced: number;
  duplicates: number;
  log: LogEntry[];
  notice: string | null;         // one plain sentence for the owner (shown on the setup card), e.g. a refused re-learn
  removed: boolean;              // the machine was removed on another phone: this gateway has stopped
}

type Listener = (s: GatewayState) => void;

export class Gateway {
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<Listener>();
  private baselineSamples: Record<string, number>[] = [];
  private queue: TelemetryRow[] = [];
  private alertRule = new AlertRule(3);
  private hotRule = new HotRule(3);
  private learnTemps: number[] = [];
  private smoothHealth: number | null = null;
  // The server has this device's baseline (completeBaseline went through). Only then does the server going back
  // to "baseline" mean a repair elsewhere (mechanic's job card), not our own unfinished upload.
  private baselineOnServer = true;
  private lastStateCheck = 0;
  private lastMachineCheck = Date.now();
  private logId = 0;
  private syncing = false;
  private sinceResend = 0;
  private pendingReport: { startedAt: string; peak: number; windows: number[][] } | null = null;
  private reporting = false;                       // one anomaly report in flight at a time
  private reportTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingComplete: Pending | null; // baseline not yet accepted by the server
  private completing = false;
  private completeTries = 0;
  private completeTimer: ReturnType<typeof setTimeout> | null = null;
  private serverState = ""; // the machine's state on the server, as last seen
  private wake: { release(): Promise<void>; addEventListener(t: string, f: () => void): void } | null = null;
  private releaseLock: (() => void) | null = null;
  private waking = false;
  private disposed = false;
  private recent: Float64Array[] = []; // last raw windows (radial axis): sent with an alert for diagnosis
  private silence: SilenceWatch;
  private ble: BleSensor | null = null;
  private updatingFw = false; // a firmware update is being sent: keep the screen on
  private paused = false; // set only by pause(): readings arriving then are not learned or scored
  private mic: MicSensor | null = null;
  /** The device's real network (browser online/offline events) and the demo switch that can force offline. */
  private netUp = typeof navigator === "undefined" || navigator.onLine !== false;
  private forcedOffline = false;
  private onNetwork = () => {
    this.netUp = navigator.onLine; this.applyOnline();
    if (this.netUp) void this.completeOnServer();
  };
  private onVisible = () => { if (document.visibilityState === "visible") void this.syncWake(); };
  private writes: Promise<void> = Promise.resolve(); // store writes, in order
  /** Resolves once readings left unsent by an earlier session are back in the queue. */
  readonly ready: Promise<void>;

  state: GatewayState;

  constructor(private machineId: string, private rpm: number, private intervalMs = 1000,
              private store: ReadingStore = deviceStore(), private main = true) {
    this.pendingComplete = loadPending(machineId);
    if (this.pendingComplete) this.baselineOnServer = false;
    this.silence = new SilenceWatch(SILENT_AFTER_READINGS * intervalMs, Date.now());
    this.state = {
      phase: "idle", running: false, online: this.netUp, sensorConnected: true, source: "none", main, otherTab: false, needsReconnect: false, sensorName: null, bleLinked: false, testBoard: false, chipFault: false, sensorFw: null, sensorCanUpdate: false, droppedWindows: 0, sensorSilent: false, silentSince: null, fault: "none", severity: 0, progressive: true,
      windowCount: 0, lastReadingAt: null, baselineProgress: 0, baseline: null, lastWave: null, spectrum: null,
      envSpectrum: null, rpm, health: null, scoreValue: null, alertActive: false, motorOff: false, offSince: null, temperatureC: null, hot: false, contributors: [],
      history: [], queued: 0, stored: 0, synced: 0, duplicates: 0, log: [], notice: null, removed: false,
    };
    this.ready = this.restore();
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onNetwork);
      window.addEventListener("offline", this.onNetwork);
    }
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.onVisible);
  }

  /** Called once by the page after the machine is loaded: takes this tab's lock, then goes back to the sensor
   *  the user chose last time (demo, or the remembered Bluetooth box). With no choice yet it waits for one. */
  async init(serverState: string): Promise<void> {
    this.serverState = serverState;
    // one more try after a moment: a tab or gateway closed a second ago may not have let go of the lock yet
    if (!(await this.acquireLock()) && !(await new Promise((r) => setTimeout(r, 250)).then(() => this.acquireLock()))) {
      this.set({ otherTab: true });
      return;
    }
    void this.ready.then(() => this.completeOnServer());
    const src = loadSource(this.machineId);
    const known = loadSensor(this.machineId);
    if (src === "simulated") {
      this.useSource("simulated", SILENT_AFTER_READINGS * this.intervalMs);
      await this.settle(false);
    } else if (src === "bluetooth" && known) {
      this.useSource("bluetooth", BLE_SILENT_AFTER_MS);
      this.set({ sensorName: known.name });
      await this.settle(false);
      await this.restoreBluetooth(known.id);
    }
  }

  /** Only one tab per browser runs a machine's gateway (two would upload the same sensor twice). */
  private acquireLock(): Promise<boolean> {
    const locks = typeof navigator === "undefined" ? undefined : (navigator as { locks?: LockManager }).locks;
    if (!locks) return Promise.resolve(true);
    return new Promise((resolve) => {
      void locks.request(`spandan-gateway-${this.machineId}`, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? new Promise<void>((release) => { this.releaseLock = release; }) : undefined;
      });
    });
  }

  /** Switch to `source`: its own saved baseline, a fresh silence watch. Nothing is learned or started here. */
  private useSource(source: Exclude<Source, "none">, silentAfterMs: number) {
    this.silence = new SilenceWatch(silentAfterMs, Date.now());
    this.set({ source, baseline: loadBaseline(this.machineId, source), windowCount: 0, sensorSilent: false, silentSince: null, needsReconnect: false });
  }

  /** After a source is picked. A real sensor learns only when the owner taps "Start learning" (setup card), or carries on
   *  when the server is in the middle of one (a reload while learning, or relearning after a repair). With a learned
   *  normal (this phone's or the server's), it just watches. */
  private async settle(userAction: boolean) {
    await this.pullServerBaseline();
    const serverLearning = this.serverState === "baseline" && !this.pendingComplete;
    // the demo is a show: picking it learns to 100% by itself; a real sensor waits for "Start learning"
    const demoStart = userAction && this.state.source === "simulated" && !this.state.baseline;
    if (this.main && (serverLearning || demoStart)) { await this.startBaseline(true, serverLearning); return; }
    if (this.state.baseline && !serverLearning) { this.resume(); return; }
    this.set({ phase: "idle" });
    this.start();
    if (!this.main) this.log("info", "Learning is done on the main phone. This phone only watches.");
  }

  /** The server keeps the learned normal (any phone, a cleared browser or a new phone gets it back without learning).
   *  The server's copy wins unless this phone has one it has not uploaded yet. Offline: this phone's copy is used. */
  private async pullServerBaseline() {
    const source = this.state.source;
    if ((source !== "bluetooth" && source !== "microphone") || this.pendingComplete) return;
    try {
      const r = await api.machineBaseline(this.machineId);
      const saved = r.baseline_model;
      if (!saved || saved.source !== source || this.state.source !== source) return;
      const baseline = saved.baseline as Baseline;
      if (!baseline || !Array.isArray(baseline.names) || typeof baseline.threshold !== "number") return;
      saveBaseline(this.machineId, source, baseline);
      this.baselineOnServer = true;
      this.set({ baseline });
    } catch {
      // offline or an older server: keep this phone's copy
    }
  }

  /** Readings saved on this device but never uploaded (tab closed, reload, phone died while offline)
   *  go back in the queue and are sent when online. Rows past the retention window are dropped. */
  private async restore() {
    try {
      await this.store.prune();
      const saved = await this.store.unsent(this.machineId);
      const inQueue = new Set(this.queue.map((r) => r.row_id));
      const back = saved.filter((r) => !inQueue.has(r.row_id));
      this.queue = [...back, ...this.queue];
      this.set({ queued: this.queue.length, stored: await this.store.count(this.machineId) });
      if (back.length) {
        this.log("info", `${back.length} readings saved on this device were not uploaded yet; sending them now.`);
        void this.sync();
      }
    } catch (e) {
      this.log("error", `Device storage unavailable: ${(e as Error).message}`);
    }
  }

  /** Continue monitoring with the baseline saved on this device, if any. */
  resume(): boolean {
    if (!this.state.baseline) return false;
    this.set({ phase: "monitoring" });
    this.log("info", "Resumed monitoring with the baseline saved on this device.");
    this.start();
    return true;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<GatewayState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  private log(kind: LogEntry["kind"], text: string) {
    const entry = { id: ++this.logId, at: new Date(), kind, text };
    this.set({ log: [entry, ...this.state.log].slice(0, 40) });
  }

  /** The mechanic's job card is in: the motor is repaired and the server has already started a new
   *  baseline (M1-27), so clear the simulated fault and learn normal vibration again. */
  async afterRepair() {
    if (!this.main) return; // the main phone relearns; this one only watches
    this.injectFault("none", this.state.progressive); // the test board, if paired, sends a healthy signal again
    this.log("ok", "Job card received: repaired. Learning the machine's new normal vibration.");
    await this.startBaseline(false);
  }

  /** A mechanic's job card (filed on another page or phone) puts the machine back to "baseline" on the server:
   *  the motor is repaired, so stop the fault and learn the repaired machine's normal vibration here too. */
  private async checkRepaired() {
    const now = Date.now();
    if (this.state.phase !== "monitoring" || !this.baselineOnServer || now - this.lastStateCheck < STATE_CHECK_MS) return;
    this.lastStateCheck = now;
    try {
      const h = await api.machineHealth(this.machineId);
      this.serverState = h.state;
      if (h.state === "baseline" && this.state.phase === "monitoring" && this.baselineOnServer) {
        if (this.main) await this.afterRepair();
        else { // repaired: the old normal no longer fits. The main phone learns the new one.
          this.set({ phase: "idle", baseline: null, alertActive: false, hot: false });
          this.log("info", "Machine repaired. The main phone is learning its new normal; this phone only watches.");
        }
      }
    } catch {
      // offline or server down: check again after the next upload
    }
  }

  /** Owner marked a false alarm: use the server's raised threshold (+5 % each, max +30 %), as M1-26 does. */
  applyThreshold(threshold: number, raisePct: number) {
    const b = this.state.baseline;
    if (!b) return;
    const baseline = { ...b, threshold };
    saveBaseline(this.machineId, this.state.source, baseline);
    this.alertRule = new AlertRule(3);
    this.set({ baseline, alertActive: false });
    this.log("info", `False alarm noted. Alert threshold raised ${raisePct}% to ${threshold.toFixed(2)}.`);
  }

  /** `resume`: the server is already learning (a reload): carry on with the readings saved on this phone, if recent. */
  async startBaseline(tellServer = true, resume = false) {
    if (!this.main || this.state.otherTab) { // a member phone never starts or finishes learning: it would reset the machine
      this.log("info", "Learning is done on the main phone.");
      return;
    }
    // The server decides first: if it refuses, nothing on this phone is wiped.
    if (tellServer) {
      try {
        await api.startBaseline(this.machineId);
        this.serverState = "baseline";
      } catch (e) {
        // 409 while the server is already learning (reload, pairing or re-learn mid-way): it is where we want it
        if (e instanceof ApiError && e.status === 409) {
          const st = await this.serverStateNow();
          if (st !== "baseline") {
            this.refuse(st === "alert"
              ? "Close the alert first (repair it or mark it a false alarm), then learn again."
              : `Cannot learn now: ${e.message}`);
            return;
          }
        } else this.log("error", `Baseline start not recorded on server: ${(e as Error).message}`);
      }
    }
    if (this.paused) this.ble?.setSending(true).catch(() => {});
    this.paused = false;
    this.baselineOnServer = false;
    this.setPending(null); // learning that never reached the server is replaced by this new one
    this.pendingReport = null; // an alert from before a repair must not be reported against the repaired machine
    if (this.reportTimer) { clearTimeout(this.reportTimer); this.reportTimer = null; }
    clearBaseline(this.machineId, this.state.source);
    const kept = resume ? loadLearn(this.machineId, this.state.source) : null;
    if (!kept) saveLearn(this.machineId, null);
    this.baselineSamples = kept?.samples ?? [];
    this.learnTemps = kept?.temps ?? [];
    this.alertRule = new AlertRule(3);
    this.hotRule = new HotRule(3);
    this.smoothHealth = null;
    this.set({ phase: "baseline", baseline: null, baselineProgress: this.baselineSamples.length / BASELINE_WINDOWS, fault: "none", severity: 0, history: [],
      alertActive: false, hot: false, scoreValue: null, health: null, contributors: [], notice: null });
    this.log("info", kept ? `Learning carries on: ${kept.samples.length} of ${BASELINE_WINDOWS} readings were kept on this phone.`
      : `Learning this machine's normal vibration (${BASELINE_WINDOWS} readings)…`);
    this.sensorPeriod(LEARN_PERIOD_S);
    this.start();
  }

  /** The owner is told in plain words why nothing changed (log and the notice shown on the setup card). */
  private refuse(text: string) {
    this.log("error", text);
    this.set({ notice: text });
  }

  private async serverStateNow(): Promise<string | null> {
    try {
      return (await api.getMachine(this.machineId)).state;
    } catch {
      return null;
    }
  }

  /** Asks the Bluetooth sensor for a reading every `seconds` (no-op for the simulator and the microphone). */
  private sensorPeriod(seconds: number) {
    this.ble?.setPeriod(seconds).catch((e: Error) => this.log("error", `Couldn't set the sensor's reading interval: ${e.message}`));
  }

  start() {
    if (this.timer) return;
    this.silence.restart(Date.now()); // time spent paused is not sensor silence
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.set({ running: true });
    void this.syncWake();
  }

  /** The user's Pause: stops every input — the simulator's timer and the Bluetooth sensor (STOP) — and ignores
   *  readings still on their way, so learning and monitoring really stand still. */
  stopReadings() {
    this.pause();
    this.paused = true;
    this.ble?.setSending(false).catch(() => {});
  }

  resumeReadings() {
    this.paused = false;
    this.ble?.setSending(true).catch(() => {});
    this.start();
  }

  pause() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.set({ running: false });
    void this.syncWake();
  }

  /** Resolves when every reading so far is saved on the device. */
  flush(): Promise<void> { return this.writes; }

  /** Pair the real sensor (opens the browser's Bluetooth picker; call from a tap). Its vibration differs from
   *  the simulator's, so the machine's normal is learned again from real readings. */
  async connectBluetooth() {
    if (this.state.otherTab) throw new Error("This machine is open in another tab.");
    const known = loadSensor(this.machineId);
    const ble = await BleSensor.pair(this.rpm, this.bleEvents(), known?.name);
    if (known && known.name !== ble.name) clearBaseline(this.machineId, "bluetooth"); // a different box: its normal is its own
    this.stopInputs();
    this.ble = ble;
    this.useSource("bluetooth", BLE_SILENT_AFTER_MS);
    this.set({ sensorName: ble.name, testBoard: ble.testBoard, sensorConnected: true, fault: "none", severity: 0, ...boxFields(ble.boxInfo) });
    saveSensor(this.machineId, { id: ble.id ?? "", name: ble.name });
    saveSource(this.machineId, "bluetooth");
    this.log("info", `Paired ${ble.name}.`);
    await this.settle(true); // the same box with a saved normal carries on; a new one learns
  }

  private bleEvents(): SensorEvents {
    return {
      // Demo controls on a real box: the chosen fault is mixed into the real reading (the test board makes its own)
      onWindow: (w) => void this.ingest(this.state.testBoard ? w : withFault(w, this.state.fault, this.state.severity, this.rpm),
        { temperatureC: this.ble?.temperatureC ?? null }),
      onDropped: (id, reason) => {
        this.set({ droppedWindows: this.state.droppedWindows + 1 });
        this.log("error", `Sensor window ${id} discarded (${reason}).`);
      },
      onConnection: (up) => {
        if (up === this.state.bleLinked) return;
        this.set({ bleLinked: up });
        this.log(up ? "ok" : "error", up ? "Sensor connected over Bluetooth." : "Bluetooth link lost; reconnecting…");
      },
      onRunLog: (rows) => this.uploadRunLog(this.ble?.name ?? this.state.sensorName ?? "SPANDAN", rows),
      getKey: async () => {
        try { return (await api.sensorKey(this.machineId)).key; } catch (e) {
          if (e instanceof ApiError && e.status === 404) return null; // no key yet: the box is not locked to anyone
          throw e;
        }
      },
      saveKey: async (key) => {
        try { await api.setSensorKey(this.machineId, key); } catch {
          this.log("info", "Couldn't lock the sensor to this owner yet (offline, or not the main phone). It will be tried on the next connection.");
          return false;
        }
        this.log("ok", "Sensor locked to this owner: only this owner's phones can use it.");
        return true;
      },
      onStatus: (i) => {
        if (i.chipFault !== this.state.chipFault)
          this.log(i.chipFault ? "error" : "ok", i.chipFault ? "Sensor chip not found: check the wiring. The box keeps trying." : "Sensor chip found.");
        this.set(boxFields(i));
      },
      onProblem: (text) => { this.log("error", text); this.set({ bleLinked: false, needsReconnect: true }); },
    };
  }

  /** Puts a new firmware (.bin) on the sensor box over Bluetooth. Main phone only; keeps the screen on meanwhile.
   *  Throws with a plain message if the box refuses; its old firmware keeps running then. */
  async updateSensorFirmware(image: Uint8Array<ArrayBuffer>, onProgress: (sent: number, total: number) => void) {
    if (!this.main) throw new Error("Only the main phone can update the sensor.");
    if (!this.ble || !this.state.bleLinked) throw new Error("The sensor is not connected.");
    this.updatingFw = true;
    void this.syncWake();
    this.log("info", "Updating the sensor firmware. Keep this screen on and stay close to the sensor.");
    try {
      await this.ble.updateFirmware(image, onProgress);
      this.log("ok", "Sensor firmware sent. The sensor is restarting.");
    } catch (e) {
      this.log("error", `Sensor update failed: ${(e as Error).message}`);
      throw e;
    } finally {
      this.updatingFw = false;
      void this.syncWake();
    }
  }

  /** After a reload: connect the remembered box again without a tap, if the browser allows it. Otherwise the page
   *  shows a "Reconnect sensor" button (Web Bluetooth needs a tap to open its picker). */
  private async restoreBluetooth(id: string) {
    try {
      const ble = await BleSensor.restore(this.rpm, this.bleEvents(), id);
      if (!ble) { this.set({ needsReconnect: true }); return; }
      if (this.disposed || this.state.source !== "bluetooth") { ble.disconnect(); return; }
      this.ble = ble;
      this.set({ testBoard: ble.testBoard, sensorName: ble.name, ...boxFields(ble.boxInfo) });
      this.sensorPeriod(this.state.phase === "baseline" ? LEARN_PERIOD_S : MONITOR_PERIOD_S);
      this.tellBox();
    } catch (e) {
      this.set({ needsReconnect: true });
      this.log("error", bleErrorText(e) ?? "Could not reach the sensor.");
    }
  }

  /** Minute records the sensor kept while the phone was away (run-hours, power cuts). Returns the highest seq the
   *  server stored, or null to ask again on the next connect. */
  private async uploadRunLog(sensor: string, rows: RunLogRow[]): Promise<number | null> {
    let kept: number | null = null;
    try {
      for (let i = 0; i < rows.length; i += 5000) {
        const part = rows.slice(i, i + 5000);
        await api.uploadRunLog(this.machineId, sensor, part);
        kept = part[part.length - 1].seq;
      }
      const cuts = rows.filter((r) => r.boot_start).length;
      this.log("info", `Sensor log: ${rows.length} minute${rows.length === 1 ? "" : "s"} uploaded` +
        (cuts ? `, ${cuts} power-on${cuts === 1 ? "" : "s"} since last time.` : "."));
    } catch {
      this.log("error", "Couldn't upload the sensor's log; it stays on the sensor and goes next time.");
    }
    return kept;
  }

  /** Listen with this phone's microphone, lying on or next to the motor (asks permission; call from a tap).
   *  Only features leave the phone: raw windows are never uploaded in this mode, so the cloud can raise and
   *  plan on alerts but may not name the fault without the vibration sensor's raw data. */
  async connectMicrophone() {
    const mic = await MicSensor.open(this.rpm, {
      onWindow: (w) => void this.ingest(w),
      onEnded: () => this.log("error", "The microphone stopped (permission or another app took it)."),
    });
    this.stopInputs();
    this.mic = mic;
    this.recent = [];
    this.useSource("microphone", MIC_SILENT_AFTER_MS);
    this.set({ sensorName: "Phone microphone", bleLinked: false, testBoard: false, chipFault: false, sensorFw: null, sensorCanUpdate: false, sensorConnected: true, fault: "none", severity: 0 });
    saveSource(this.machineId, null); // the microphone needs a tap every time, so it is not remembered
    this.log("info", "Listening with the phone's microphone. No audio leaves the phone.");
    await this.settle(true);
  }

  private stopInputs() {
    this.ble?.disconnect();
    this.ble = null;
    this.mic?.stop();
    this.mic = null;
  }

  private resetting = false;
  private resetGen = 0;

  /** This phone resets the machine: server first, then local. The 30 s check is held off meanwhile, so it never
   *  mistakes our own reset for one done on another phone. */
  async resetMachineData() {
    this.resetting = true;
    try {
      await api.resetMachine(this.machineId);
      await this.resetLocal();
    } finally {
      this.resetGen++;
      this.resetting = false;
    }
  }

  /** The machine's data was reset on the server: forget everything learned or waiting here too (readings not yet
   *  uploaded are dropped: they belong to the old data). The sensor stays connected; learning waits for a tap. */
  async resetLocal() {
    try {
      const unsent = await this.store.unsent(this.machineId);
      await this.store.markSent(unsent.map((r) => r.row_id));
    } catch { /* storage unavailable: nothing kept to drop */ }
    this.queue = [];
    for (const src of ["bluetooth", "microphone", "simulated"] as const) clearBaseline(this.machineId, src);
    this.setPending(null);
    saveLearn(this.machineId, null);
    this.baselineOnServer = false;
    this.serverState = "setup";
    this.baselineSamples = [];
    this.alertRule = new AlertRule(3);
    this.set({ phase: "idle", baseline: null, baselineProgress: 0, health: null, scoreValue: null, alertActive: false, hot: false,
      history: [], windowCount: 0, queued: 0, fault: "none", severity: 0, motorOff: false, offSince: null, contributors: [] });
    if (this.state.source === "bluetooth") this.sensorPeriod(MONITOR_PERIOD_S);
    this.log("info", "Machine data reset. Tap Start learning when the motor runs at its normal load.");
  }

  /** The user tapped Disconnect: the only way (besides going out of range) the sensor link is let go. The learned
   *  normal is kept, so connecting the same box again carries on watching without learning. */
  disconnectSensor() {
    if (this.state.source !== "bluetooth") return;
    this.stopInputs();
    this.pause();
    saveSource(this.machineId, null);
    this.set({ source: "none", phase: "idle", baseline: null, health: null, alertActive: false, sensorName: null, bleLinked: false,
      needsReconnect: false, testBoard: false, chipFault: false, fault: "none", severity: 0, motorOff: false, offSince: null });
    this.log("info", "Sensor disconnected. Tap Connect sensor box to use it again.");
  }

  /** The demo (no hardware). Only runs when the user picks it, and is remembered for this machine. */
  async useSimulator() {
    if (this.state.otherTab) return;
    this.stopInputs();
    this.useSource("simulated", SILENT_AFTER_READINGS * this.intervalMs);
    this.set({ sensorName: null, bleLinked: false, testBoard: false, chipFault: false, sensorFw: null, sensorCanUpdate: false, fault: "none", severity: 0 });
    saveSource(this.machineId, "simulated");
    this.log("info", "Using demo data. Nothing here comes from a real machine.");
    void this.syncWake();
    await this.settle(true);
  }

  /** Keeps the screen on while a real sensor is being watched (a locked phone stops the page). */
  private async syncWake() {
    const wl = typeof navigator === "undefined" ? undefined : (navigator as { wakeLock?: { request(t: "screen"): Promise<NonNullable<Gateway["wake"]>> } }).wakeLock;
    if (!wl) return;
    const want = !this.disposed && (this.timer !== null || this.updatingFw) && (this.state.source === "bluetooth" || this.state.source === "microphone");
    if (!want) {
      const w = this.wake;
      this.wake = null;
      await w?.release().catch(() => undefined);
      return;
    }
    if (this.wake || this.waking) return;
    this.waking = true;
    try {
      const w = await wl.request("screen");
      w.addEventListener("release", () => { if (this.wake === w) this.wake = null; });
      if (this.disposed) await w.release().catch(() => undefined);
      else this.wake = w;
    } catch { /* refused (low battery, hidden page): monitoring still works */ } finally { this.waking = false; }
  }

  dispose() {
    this.disposed = true;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.onVisible);
    for (const t of [this.completeTimer, this.reportTimer]) if (t) clearTimeout(t);
    this.releaseLock?.();
    void this.syncWake();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onNetwork);
      window.removeEventListener("offline", this.onNetwork);
    }
    this.stopInputs();
    this.pause();
    this.listeners.clear();
  }

  setSpeed(ms: number) {
    this.intervalMs = ms;
    if (this.state.source === "simulated") this.silence = new SilenceWatch(SILENT_AFTER_READINGS * ms, Date.now());
    if (this.timer) {
      this.pause();
      this.start();
    }
  }

  injectFault(fault: FaultType, progressive: boolean) {
    if (this.state.source === "bluetooth") {
      // Only the test board takes faults (a real motor makes its own). It has no slow wear: the fault is on at once,
      // and readings come every 15 s while it is on, so the alert (3 readings in a row) fires in under a minute.
      if (!this.ble) return;
      const severity = fault === "none" ? 0 : 0.7;
      this.set({ fault, progressive: false, severity });
      if (this.state.phase === "monitoring") this.sensorPeriod(fault === "none" ? MONITOR_PERIOD_S : LEARN_PERIOD_S);
      if (!this.state.testBoard) return; // real box: mixed into its readings in bleEvents, nothing written to the log
      this.ble.sendFault(fault, severity).catch((e: Error) => this.log("error", `Couldn't send the fault to the board: ${e.message}`));
      this.log("info", fault === "none" ? "Test board repaired: healthy signal." : `Test board now sends ${fault.replace("_", " ")}.`);
      return;
    }
    this.set({ fault, progressive, severity: fault === "none" ? 0 : progressive ? 0.05 : 0.7 });
    this.log("info", fault === "none" ? "Machine repaired — running healthy." : `Fault injected on the motor: ${fault.replace("_", " ")}.`);
  }

  /** Demo control: unplug the clip-on sensor (the phone keeps running but gets no readings) or plug it back. */
  setSensorConnected(connected: boolean) {
    this.set({ sensorConnected: connected });
    this.log("info", connected ? "Sensor plugged back in." : "Sensor unplugged: the phone gets no readings.");
  }

  /** Demo switch: force offline, or stop forcing it (then the real network decides). */
  setOnline(online: boolean) {
    this.forcedOffline = !online;
    if (online && !this.netUp) this.log("info", "This device has no network right now; readings stay stored until it does.");
    this.applyOnline();
  }

  private applyOnline() {
    const online = this.netUp && !this.forcedOffline;
    if (online === this.state.online) return;
    this.set({ online });
    this.log("info", online ? "Network back — syncing queued readings." : `Network off — readings are stored on the device (kept ${RETENTION_DAYS} days).`);
    if (online) {
      void this.completeOnServer();
      void this.sync().then(() => this.reportAlert());
    }
  }

  /** Tell the cloud about a confirmed alert (doc 07: POST /events/anomaly). Readings go first, so the
   *  diagnosis sees them. Offline: kept and sent when the network is back. */
  private async reportAlert() {
    const r = this.pendingReport;
    if (!r || !this.state.online || this.reporting) return; // one report in flight at a time
    this.reporting = true;
    try {
      await this.sendReport(r);
    } finally {
      this.reporting = false;
    }
    if (this.pendingReport && this.pendingReport !== r) void this.reportAlert(); // a newer alert came in meanwhile
  }

  private async sendReport(r: NonNullable<Gateway["pendingReport"]>) {
    try {
      // Raw windows first: the cloud diagnoses from them, even if its own backup rule opens the event
      // as soon as the readings arrive.
      if (r.windows.length) {
        await api.uploadWindows(this.machineId, "alert", FS, this.rpm, r.windows);
        r.windows = [];
      }
    } catch (e) {
      this.log("error", `Raw windows not sent: ${(e as Error).message}`);
    }
    await this.sync();
    try {
      const ev = await api.reportAnomaly(this.machineId, r.startedAt, r.peak);
      if (this.pendingReport === r) this.pendingReport = null;
      this.log("sync", ev.status === "diagnosed" || ev.status === "open"
        ? "Alert sent to the cloud: diagnosing and preparing a repair plan…"
        : `Alert sent to the cloud (already ${ev.status}).`);
    } catch (e) {
      this.log("error", `Alert not delivered, will retry: ${(e as Error).message}`);
      this.reportTimer ??= setTimeout(() => { this.reportTimer = null; void this.reportAlert(); }, REPORT_RETRY_MS);
    }
  }

  private async tick() {
    const s = this.state;
    if (Date.now() - this.lastMachineCheck >= MACHINE_CHECK_MS) void this.checkMachine();
    if (s.source === "none") return; // no sensor chosen yet: nothing is made up
    if (s.source !== "simulated" || !s.sensorConnected) { // real sensor or microphone: readings arrive by themselves
      if (this.silence.check(Date.now()) === "silent") {
        this.set({ sensorSilent: true, silentSince: this.silence.since() });
        this.log("alert", s.source === "microphone" ? "No sound windows from the microphone. Check the microphone permission."
          : `No readings from the sensor for ${s.source === "bluetooth" ? BLE_SILENT_AFTER_MS / 60_000 : SILENT_AFTER_READINGS} minutes. Check the sensor clip, cable and power.`);
        if (!s.online) this.log("alert", "No network: SMS sent to the owner about the silent sensor (simulated).");
      }
      return;
    }
    let severity = s.severity;
    if (s.fault !== "none" && s.progressive) severity = Math.min(1, severity + 0.015);
    // no temperature in the demo: the box has no probe for now, so the app shows no temperature at all
    await this.ingest(generateWindow(s.fault, severity, this.rpm), { severity });
  }

  /** Every 30 s while running: was this machine removed, or reset on another phone? Network trouble is ignored. */
  async checkMachine() {
    if (this.resetting) return;
    this.lastMachineCheck = Date.now();
    const gen = this.resetGen;
    let m;
    try { m = await api.getMachine(this.machineId); } catch { return; }
    if (this.disposed || this.state.removed) return;
    if (this.resetting || gen !== this.resetGen) return; // started before this phone's own reset finished: stale
    if (this.state.notice === SERVER_DOWN_NOTICE) this.set({ notice: null });
    if (m.removed_at) {
      this.stopInputs();
      this.pause();
      this.set({ removed: true });
      this.log("error", "This machine was removed. The phone stopped watching it.");
      return;
    }
    const doneAt = (m as { baseline_done_at?: string | null }).baseline_done_at;
    // reset elsewhere: the server has no learned normal, yet this phone holds one it already uploaded
    if (m.state === "setup" && !doneAt && this.state.baseline && !this.pendingComplete && this.baselineOnServer) {
      await this.resetLocal();
      this.set({ notice: "This machine was reset on another phone. Tap Start learning." });
    }
  }

  /** One sensor window (simulated or from the real node) → features → score → alert → queue. */
  async ingest(w: Window, extra: Partial<GatewayState> = {}) {
    if (this.paused) return; // paused by the user: a reading already on its way is dropped
    if (this.silence.seen(Date.now()) === "back") {
      this.set({ sensorSilent: false, silentSince: null });
      this.log("ok", "Sensor is sending readings again.");
    }
    const s = this.state;
    const audio = s.source === "microphone"; // sound never leaves the phone: no raw windows kept for upload
    if (!audio) this.recent = [...this.recent, w.y].slice(-3);
    const { features, spectrum, envSpectrum, rpmEstimate } = extractFeatures(w);
    const windowCount = s.windowCount + 1;
    const t = Date.now();
    const patch: Partial<GatewayState> = {
      ...extra, windowCount, lastReadingAt: Date.now(), lastWave: w.y.subarray(0, 640), spectrum, envSpectrum, rpm: rpmEstimate,
    };
    const temp = extra.temperatureC ?? null;
    const tempRow = temp === null ? {} : { temperature_c: Math.round(temp * 10) / 10 };
    patch.temperatureC = temp;
    // Motor switched off (no shaft peak and little vibration): a stopped motor is not compared with the running
    // normal, never raises an alert and is not learned from; health keeps its last value. The demo always runs.
    const off = s.source === "bluetooth" && rpmEstimate === 0;
    if (off !== s.motorOff) this.log("info", off ? "Motor is off: readings are not compared until it runs again." : "Motor is running again.");
    patch.motorOff = off;
    patch.offSince = off ? s.offSince ?? t : null;
    if (off && (s.phase === "baseline" || s.phase === "monitoring")) {
      this.queueRow({ row_id: crypto.randomUUID(), ts: new Date(t).toISOString(), features, rpm_estimate: 0, ...tempRow });
      this.set(patch);
      this.tellBox();
      return;
    }

    if (s.phase === "baseline") {
      this.baselineSamples.push(features);
      if (temp !== null) this.learnTemps.push(temp);
      saveLearn(this.machineId, { at: t, source: s.source, samples: this.baselineSamples, temps: this.learnTemps });
      patch.baselineProgress = this.baselineSamples.length / BASELINE_WINDOWS;
      this.queueRow({ row_id: crypto.randomUUID(), ts: new Date(t).toISOString(), features, rpm_estimate: rpmEstimate, ...tempRow });
      if (this.baselineSamples.length >= BASELINE_WINDOWS) {
        const baseline: Baseline = { ...fitAutoencoder(this.baselineSamples), tempC: medianTemp(this.learnTemps) };
        saveBaseline(this.machineId, s.source, baseline);
        saveLearn(this.machineId, null);
        patch.baseline = baseline;
        patch.phase = "monitoring";
        this.set(patch);
        this.log("ok", `Baseline learned. Alert threshold ${baseline.threshold.toFixed(2)}.${baseline.tempC !== undefined ? ` Normal motor temperature ${baseline.tempC.toFixed(1)} °C.` : ""}`);
        this.sensorPeriod(MONITOR_PERIOD_S);
        this.tellBox();
        // the learned normal goes to the server too (not the demo's): every phone of this owner keeps it
        const saved = s.source === "simulated" ? undefined : { source: s.source, baseline };
        this.setPending({ threshold: baseline.threshold, model_version: MODEL_VERSION, saved });
        await this.completeOnServer();
        return;
      }
    } else if (s.phase === "monitoring" && s.baseline) {
      const b = demoLine(s);
      const sc = score(b, features);
      this.smoothHealth = ema(this.smoothHealth, healthIndex(b, sc));
      const health = Math.round(this.smoothHealth);
      const change = this.alertRule.update(sc, b.threshold);
      const contributors = topContributors(b, features);
      patch.scoreValue = sc;
      patch.health = health;
      patch.contributors = contributors;
      patch.alertActive = this.alertRule.active;
      patch.history = [...s.history, { t, score: sc, health, threshold: b.threshold }].slice(-MAX_HISTORY);
      this.queueRow({
        row_id: crypto.randomUUID(), ts: new Date(t).toISOString(), features,
        anomaly_score: sc, health_index: health, rpm_estimate: rpmEstimate, model_version: MODEL_VERSION, ...tempRow,
      });
      if (temp !== null) {
        const hot = this.hotRule.update(temp, s.baseline.tempC);
        patch.hot = this.hotRule.active;
        const over = s.baseline.tempC !== undefined ? `, ${(temp - s.baseline.tempC).toFixed(0)} °C above normal` : "";
        if (hot === "raised") this.log("alert", `Motor running hot: ${temp.toFixed(1)} °C${over}. Check the load and the cooling.`);
        else if (hot === "cleared") this.log("ok", `Motor temperature back to normal (${temp.toFixed(1)} °C).`);
      }
      if (change === "raised") {
        const why = contributors.map((c) => c.name).join(", ");
        this.log("alert", `Unusual vibration for 3 readings in a row (score ${sc.toFixed(1)}). Biggest changes: ${why}.`);
        if (!s.online) this.log("alert", "No network: SMS alert sent to the owner (simulated).");
        this.sinceResend = 0;
        this.pendingReport = { startedAt: new Date(t).toISOString(), peak: sc, windows: audio ? [] : this.recent.map(toList) };
        void this.reportAlert();
      } else if (change === "cleared") {
        this.log("ok", "Vibration back to normal.");
      } else if (!audio && this.alertRule.active && s.online && ++this.sinceResend >= RESEND_EVERY) {
        // Alert still active: fresh raw windows, so the cloud can name a fault that was unclear at first.
        this.sinceResend = 0;
        void this.sync()
          .then(() => api.uploadWindows(this.machineId, "alert", FS, this.rpm, this.recent.map(toList)))
          .then((r) => r.rediagnosed && this.log("info", "Cloud now recognises the fault; planning the repair."))
          .catch(() => undefined);
      }
    }

    this.set(patch);
    this.tellBox();
    if (this.queue.length >= SYNC_EVERY && this.state.online) void this.sync();
  }

  private setPending(p: Pending | null) {
    this.pendingComplete = p;
    this.completeTries = 0;
    if (this.completeTimer) { clearTimeout(this.completeTimer); this.completeTimer = null; }
    savePending(this.machineId, p);
  }

  /** Tells the server the baseline is learned. If the network or server is down it is kept (also across a reload)
   *  and retried with growing waits and when the network is back, until the server accepts it. */
  private async completeOnServer() {
    const p = this.pendingComplete;
    if (!p || this.completing || !this.main || !this.state.online) return;
    if (this.completeTimer) { clearTimeout(this.completeTimer); this.completeTimer = null; }
    this.completing = true;
    try {
      await api.completeBaseline(this.machineId, p.threshold, p.model_version, p.saved);
      if (this.pendingComplete !== p) return; // learning was started again meanwhile
      this.setPending(null);
      this.baselineOnServer = true;
      this.serverState = "monitoring";
      // A few raw healthy windows: the cloud's reference for imbalance and diagnosis (never audio).
      if (this.state.source !== "microphone" && this.recent.length)
        await api.uploadWindows(this.machineId, "baseline", FS, this.rpm, this.recent.map(toList)).catch((e: Error) => this.log("error", `Baseline windows not sent: ${e.message}`));
    } catch (e) {
      if (this.pendingComplete !== p) return;
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 0 || status >= 500) {
        this.log("error", `Baseline not saved on the server yet, will retry: ${(e as Error).message}`);
        this.completeTimer = setTimeout(() => void this.completeOnServer(), Math.min(300_000, 5_000 * 2 ** this.completeTries++));
      } else {
        this.setPending(null); // the server refused (not a network problem): asking again will not help
        if (status === 409) this.baselineOnServer = true; // already learned there
        this.log("error", `Baseline not saved on server: ${(e as Error).message}`);
      }
    } finally {
      this.completing = false;
    }
  }

  /** The sensor box's LEDs, buzzer and screen follow what the app shows (firmware panel.h). */
  private tellBox() {
    const s = this.state;
    if (s.source !== "bluetooth" || !this.ble) return;
    const state: BoxState = s.motorOff ? "off" : s.phase === "baseline" ? "learning" : s.alertActive ? "alert" : s.hot ? "hot" : "ok";
    // while learning the number is how much is learned (0-100), so the box's screen fills up with the app's ring
    const value = state === "learning" || (state === "off" && s.phase === "baseline") ? Math.round((s.baselineProgress ?? 0) * 100) : s.health;
    // firmware before 0.2.1 ignores "off" and keeps its last state, which would be wrong: send "ok" and say so
    const oldBox = state === "off" && !versionAtLeast(s.sensorFw, MOTOR_OFF_FW);
    if (oldBox && s.notice !== OLD_FW_NOTICE) { this.set({ notice: OLD_FW_NOTICE }); this.log("info", OLD_FW_NOTICE); }
    else if (!oldBox && state !== "off" && s.notice === OLD_FW_NOTICE) this.set({ notice: null });
    this.ble.sendState(oldBox ? "ok" : state, value).catch(() => undefined); // older firmware: ignored
  }

  private queueRow(row: TelemetryRow) {
    this.queue.push(row);
    this.set({ queued: this.queue.length, stored: this.state.stored + 1 });
    this.writes = this.writes.then(() => this.store.add(this.machineId, row)).catch(() => undefined);
  }

  async sync(): Promise<BatchResult | null> {
    if (this.syncing || this.queue.length === 0 || !this.state.online) return null;
    this.syncing = true;
    const batch = this.queue.slice(0, 500);
    const done = async () => {
      const sent = new Set(batch.map((r) => r.row_id));
      this.queue = this.queue.filter((r) => !sent.has(r.row_id)); // by id: restored rows may have been added meanwhile
      await this.writes; // the rows are on the device before they are marked sent
      await this.store.markSent(batch.map((r) => r.row_id)).catch(() => undefined);
    };
    try {
      const res = await api.uploadBatch(this.machineId, DEVICE_ID, batch);
      await done();
      this.set({
        queued: this.queue.length,
        synced: this.state.synced + res.accepted,
        duplicates: this.state.duplicates + res.duplicates,
      });
      this.log("sync", `Uploaded ${res.accepted} readings${res.duplicates ? ` (${res.duplicates} already stored)` : ""}.`);
      void this.checkRepaired();
      return res;
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
        // the server will never take this batch (machine removed, reset, bad rows): drop it, retrying would loop forever
        await done();
        this.set({ queued: this.queue.length });
        this.log("error", `Server refused ${batch.length} readings (${(e as Error).message}); dropped them.`);
      } else this.log("error", `Upload failed, will retry: ${(e as Error).message}`);
      return null;
    } finally {
      this.syncing = false;
    }
  }

  /** Shown to the owner when the server could not be reached at start (readings are kept and queued). */
  setNotice(notice: string | null) { this.set({ notice }); }
}

/** Raw window → plain numbers, rounded to 0.1 mg (keeps the upload small). */
function toList(y: Float64Array): number[] {
  return Array.from(y, (v) => Math.round(v * 1e4) / 1e4);
}

// The phone keeps its baseline locally (doc 04 §6); here that's localStorage. One per input: a normal learned from
// the Bluetooth sensor says nothing about the simulator's or the microphone's readings (comparing them is a false
// alarm), so after a reload the simulator never inherits the sensor's baseline.
type Pending = { threshold: number; model_version: string; saved?: SavedBaseline };
const baselineKey = (machineId: string, source: Source) => `spandan.baseline.${source}.${machineId}`;

const store = {
  get: (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string | null) => {
    try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage unavailable (e.g. tests) */ }
  },
};
/** The chosen input and the paired box are remembered per machine, so a reload goes back to them. */
const sourceKey = (m: string) => `spandan.source.${m}`;
const sensorKey = (m: string) => `spandan.sensor.${m}`;
const pendingKey = (m: string) => `spandan.pendingBaseline.${m}`;
function loadSource(m: string): Source | null {
  const v = store.get(sourceKey(m));
  return v === "simulated" || v === "bluetooth" ? v : null;
}
const saveSource = (m: string, s: Source | null) => store.set(sourceKey(m), s);
function loadSensor(m: string): { id: string; name: string } | null {
  try { const v = JSON.parse(store.get(sensorKey(m)) ?? "null"); return v && typeof v.name === "string" ? v : null; } catch { return null; }
}
const saveSensor = (m: string, s: { id: string; name: string }) => store.set(sensorKey(m), JSON.stringify(s));
function loadPending(m: string): Pending | null {
  try { const v = JSON.parse(store.get(pendingKey(m)) ?? "null"); return v && typeof v.threshold === "number" ? v : null; } catch { return null; }
}
/** Learning readings kept on the phone, so a reload during learning does not start again from 0. */
type Learn = { at: number; source: Source; samples: Record<string, number>[]; temps: number[] };
const learnKey = (m: string) => `spandan.learn.${m}`;
const saveLearn = (m: string, l: Learn | null) => store.set(learnKey(m), l && JSON.stringify(l));
function loadLearn(m: string, source: Source): Learn | null {
  try {
    const v = JSON.parse(store.get(learnKey(m)) ?? "null");
    return v && v.source === source && Array.isArray(v.samples) && v.samples.length < BASELINE_WINDOWS && Date.now() - v.at < LEARN_KEEP_MS ? v : null;
  } catch { return null; }
}
const savePending = (m: string, p: Pending | null) => store.set(pendingKey(m), p && JSON.stringify(p));
const clearBaseline = (m: string, source: Source) => store.set(baselineKey(m, source), null);

const boxFields = (i?: BoxInfo) => ({ chipFault: i?.chipFault ?? false, sensorFw: i?.fw ?? null, sensorCanUpdate: i?.canUpdate ?? false });

/** Plain words for a Bluetooth error, or null when the user just closed the picker. */
export function bleErrorText(e: unknown): string | null {
  const err = e as Error;
  if (err.name === "NotFoundError") return null;
  if (err.name === "NetworkError") return "Sensor is connected to another phone, or out of range. Disconnect it there and try again.";
  return err.message;
}

function saveBaseline(machineId: string, source: Source, b: Baseline) {
  if (source === "none") return;
  try {
    localStorage.setItem(baselineKey(machineId, source), JSON.stringify(b));
  } catch {
    /* storage unavailable (e.g. tests) */
  }
}

function loadBaseline(machineId: string, source: Source): Baseline | null {
  try {
    const raw = localStorage.getItem(baselineKey(machineId, source));
    return raw ? (JSON.parse(raw) as Baseline) : null;
  } catch {
    return null;
  }
}

/** Simulator: a motor at 38 °C that heats up with the fault (a failing bearing most), like the test board. */
export function simulatedTemp(fault: FaultType, severity: number): number {
  const heat = fault === "bearing_outer" ? 30 : fault === "none" ? 0 : 6;
  return Math.round((38 + heat * severity + (Math.random() - 0.5) * 0.6) * 10) / 10;
}
