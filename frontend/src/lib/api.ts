import type { RunLogRow } from "./runlog";

// Owner languages (backend/app/locales/*.json): English and 10 Indian languages, in the app's order
export const LANGUAGES = [
  { code: "en", native: "English", name: "English" },
  { code: "hi", native: "हिन्दी", name: "Hindi" },
  { code: "kn", native: "ಕನ್ನಡ", name: "Kannada" },
  { code: "ta", native: "தமிழ்", name: "Tamil" },
  { code: "te", native: "తెలుగు", name: "Telugu" },
  { code: "ml", native: "മലയാളം", name: "Malayalam" },
  { code: "mr", native: "मराठी", name: "Marathi" },
  { code: "bn", native: "বাংলা", name: "Bengali" },
  { code: "gu", native: "ગુજરાતી", name: "Gujarati" },
  { code: "pa", native: "ਪੰਜਾਬੀ", name: "Punjabi" },
  { code: "or", native: "ଓଡ଼ିଆ", name: "Odia" },
] as const;
export type Language = (typeof LANGUAGES)[number]["code"];

/** Thin client for the SPANDAN backend. The Vite proxy adds the bearer token. */

export interface Owner {
  id: string;
  name: string;
  phone: string;
  language: Language;
  spending_limit_inr: number;
}

export interface Machine {
  id: string;
  removed_at?: string | null; // removed by the owner (hidden; support can restore)
  owner_id: string;
  name: string;
  motor_rpm: number | null;
  bearing_model: string | null;
  state: string;
  anomaly_threshold: number | null;
  model_version: string | null;
}

export interface TelemetryRow {
  row_id: string;
  ts: string;
  features: Record<string, number>;
  anomaly_score?: number;
  health_index?: number;
  rpm_estimate?: number;
  model_version?: string;
  temperature_c?: number;
}

export interface BatchResult {
  accepted: number;
  duplicates: number;
  rejected: { row_id: string; reason: string }[];
}

export interface AnomalyEvent {
  id: string;
  machine_id: string;
  started_at: string;
  peak_score: number | null;
  status: "open" | "diagnosed" | "planned" | "resolved" | "false_alarm";
  source: string;
  created_at: string;
}

export interface Fault {
  fault: string;
  confidence: number;
  evidence: string;
}

export interface Diagnosis {
  id: string;
  faults: Fault[];
  rul_days_low: number | null;
  rul_days_high: number | null;
  rul_status: string;
  model_versions: Record<string, string>;
  created_at: string;
}

export type PlanAction =
  | { type: "buy_part"; dealer: string; dealer_id: string; quote_id: string; part_code: string; description: string; qty: number; unit_price_inr: number; price_inr: number; lead_time_days: number | null; payment: string }
  | { type: "book_mechanic"; mechanic: string; mechanic_id: string; slot_id: string; start: string; end: string; rate_inr: number; outside_idle_hours?: boolean;
      match?: { score: number; reasons: string[] } }
  | { type: "schedule_downtime"; start: string; end: string };

export interface Plan {
  id: string;
  event_id: string;
  owner_id: string;
  plan: {
    fault: Fault & { code: string };
    rul_days: { low: number | null; high: number | null; status: string };
    actions: PlanAction[];
    total_cost_inr: number;
    summary_en: string;
    voice_script?: { lang: string; text: string }; // absent when the owner chose the mechanic themself
    source?: "owner_choice";
  };
  total_cost_inr: number;
  state: "draft" | "pending" | "approved" | "rejected" | "expired" | "executed" | "cancelled";
  voice_script: { lang: string; text: string } | null;
  created_at: string;
  expires_at: string | null;
  decided_at: string | null;
  decided_via: string | null;
}

export type ActualFault =
  | "bearing_outer" | "bearing_inner" | "bearing_ball" | "imbalance" | "misalignment" | "looseness"
  | "no_fault_found" | "other";

export interface OwnerFixBody {
  from_phone: string; problem: ActualFault; description: string; parts: string[]; cost_inr: number | null;
}
export interface MaintenanceRecord {
  id: string; machine_id: string; event_id: string | null; done_by: "owner" | "mechanic"; problem: string;
  description: string; parts: string[]; cost_inr: number | null; done_at: string; created_at: string;
}

export interface JobCard {
  actual_fault: ActualFault;
  parts_replaced: string[];
  notes: string;
  submitted_by: "mechanic" | "owner";
  predicted_fault: string | null;
  diagnosis_correct: boolean | null;
}

export interface Job {
  id: string;
  plan_id: string;
  status: "scheduled" | "done" | "no_show" | "declined" | "cancelled";
  mechanic: string;
  start: string;
  end: string;
  job_card: JobCard | null;
  accepted_at?: string | null; // the mechanic confirmed the job (mechanic screen)
  answered_by?: "mechanic" | "support" | "no_reply" | "owner" | null; // support = the demo mechanic page; owner = cancelled by the owner
  reply_by?: string | null; // no Accept or Decline by then = the mechanic can't come, and a new plan is made
  // The plan's part: on_hold until the mechanic checks the machine, then ordered or cancelled (null: no part)
  part_status?: "on_hold" | "ordered" | "cancelled" | null;
  checked_fault?: string | null; // what the mechanic found
  rating?: Rating | null;         // the owner's rating (null: not rated yet)
}

/** Sandbox mechanics (fictional) and their jobs, for the mechanic screen. Admin token, like the dashboard. */
export interface MechanicInfo {
  id: string;
  name: string;
  phone: string;
  skills: string[];
  rate_inr: number;
  sandbox: boolean;
  open_jobs: number;
  // support list (admin) only
  status?: MechanicStatus; email?: string | null; rating_avg?: number | null; rating_count?: number; jobs_done?: number; created_at?: string;
}

export type MechanicStatus = "active" | "new" | "suspended";
export interface MechanicHours { days: number[]; start: string; end: string } // days: 0 = Mon … 6 = Sun
/** A signed-in mechanic (server: GET /mechanics/me). */
export interface MechanicMe {
  id: string; name: string; phone: string; email: string; area: string; lat: number; lng: number;
  radius_km: number; skills: string[]; rate_inr: number; hours: MechanicHours; available: boolean; status: MechanicStatus;
  rating_avg: number | null; rating_count: number; jobs_done: number; earned_inr_month: number; created_at: string;
}
export interface MechanicSignup {
  name: string; phone: string; email: string; password: string; area: string; lat: number; lng: number;
  radius_km: number; skills: string[]; rate_inr: number; hours: MechanicHours;
}

export const RATING_TAGS = ["on_time", "fair_price", "explained_well", "clean_work", "late", "overcharged"] as const;
export type RatingTag = (typeof RATING_TAGS)[number];
export interface Rating { stars: number; tags: RatingTag[]; note: string | null }
export interface MechanicMatch {
  mechanic_id: string; name: string; score: number; rating_avg: number | null; rating_count: number; distance_km: number | null;
  slot_id: string; slot_start: string; rate_inr: number; reasons: string[];
}

export interface MechanicJob extends Job {
  event_id: string;
  machine: { name: string; motor_rpm: number | null; bearing_model: string | null };
  owner_name: string;
  owner_phone_last4: string;
  owner_language: string;
  fault_code: string | null;
  evidence: string | null;
  predicted_fault: string | null;
  summary_en: string;
  rate_inr: number | null;
  rating?: Rating | null; // the owner's rating of this job
  part: { part_code: string; description: string | null; qty: number; dealer: string; price_inr: number; payment: string | null } | null;
}

export interface FalseAlarmResult {
  event: AnomalyEvent;
  machine_state: string;
  anomaly_threshold: number | null;
  threshold_base: number | null;
  threshold_raise_pct: number;
  cancelled_plan_id: string | null;
}

export interface EventDetail extends AnomalyEvent {
  jobs: Job[];
  diagnosis: Diagnosis | null;
  plans: Plan[];
}

export interface Health {
  machine_id: string;
  state: string;
  open_event: AnomalyEvent | null;
  pending_plan_id: string | null;
  minutes_since_last_reading: number | null;
  readings_24h: number;
}

export interface Message {
  id: string;
  kind: string;
  lang: string;
  text: string;
  plan_id: string | null;
  event_id: string | null;
  created_at: string;
}

export interface Decision {
  plan: Plan;
  executed: boolean | null;
  reason: string | null;
  job_id: string | null;
  replanning: boolean;
}

export interface VoiceReply {
  transcript: string;
  intent: "approve" | "reject" | "question" | "unclear";
  intent_source: string;
  action: "approved" | "rejected" | "replanning" | "reask" | "use_buttons";
  attempt: number;
  question: string | null;
  decision: Decision | null;
  say: { lang: string; text: string; audio_url: string | null };
}

// ---------- judge dashboard ----------
export interface FleetMachine {
  machine_id: string;
  name: string;
  owner_id: string;
  owner_name: string;
  owner_language: string;
  state: string;
  anomaly_threshold: number | null;
  last_ts: string | null;
  health_index: number | null;
  anomaly_score: number | null;
  open_event_id: string | null;
  open_event_status: string | null;
  top_fault: string | null;
  top_confidence: number | null;
  rul_days_low: number | null;
  pending_plan_id: string | null;
}

export interface Stats {
  machines: number;
  monitoring: number;
  open_alerts: number;
  alerts_total: number;
  false_alarms: number;
  plans_pending: number;
  repairs_booked: number;
  repairs_done: number;
  diagnosis_checked: number;
  diagnosis_correct: number;
  alert_to_plan_median_s: number | null;
  voice_decisions: number;
  tap_decisions: number;
  undelivered_messages: number;
}

export interface TelemetryPoint {
  ts: string;
  anomaly_score: number | null;
  health_index: number | null;
  rpm_estimate: number | null;
}

export interface AuditEntry {
  id: number;
  ts: string;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  details: Record<string, unknown>;
}

export interface PlannerResult {
  status: "planned" | "failed" | "skipped";
  plan_id: string | null;
  provider: string | null;
  reason: string | null;
}

export class ApiError extends Error {
  /** message: plain words for the user. detail: what the server said (for code, never shown). */
  constructor(public status: number, message: string, public detail?: unknown) {
    super(message);
  }
}

export const SERVER_DOWN = "Can't reach the SPANDAN server right now. This page keeps trying.";
export const NO_ACCESS = "This phone has no access to this. Join again with a code or ask the main phone.";
/** A support page or Setup was refused: the support key is missing or wrong (the sign-in box opens). */
export const NEED_SUPPORT_KEY = "Sign in with the support key to continue.";

const rawDetail = (detail: unknown): string =>
  typeof detail === "string" ? detail
    : Array.isArray(detail) && typeof detail[0]?.msg === "string" ? detail[0].msg : ""; // FastAPI validation list
// A plain sentence, not a code word: no quotes or underscores
const isHuman = (s: string) => s !== "" && !/["'_`]|Cannot start baseline/.test(s);

/** What the user reads for a failed call. Server wording (ids, code names, "Internal Server Error") never reaches
 * the screen: each status gets one plain sentence. 400 and 409 keep the server's own sentence when it is plain.
 * keepDetail: sign-in calls, where the server's reason ("Wrong email or password", locked for 15 min) is the answer. */
export function errorText(status: number, detail?: unknown, keepDetail = false): string {
  if (status === 0 || status >= 500) return SERVER_DOWN;
  const raw = rawDetail(detail);
  if (keepDetail && raw) return raw;
  if (status === 401 || status === 403) return NO_ACCESS;
  if (status === 404) return "Not found. It may have been removed.";
  if (status === 409) return isHuman(raw) ? raw : "That cannot be done right now.";
  if (status === 422) return "Please check what you typed.";
  if (isHuman(raw)) return raw;
  return `Request failed (${status}).`;
}

/** The ApiError for a failed response; the raw server text goes to the console only. */
function failure(status: number, detail: unknown, keepDetail = false): ApiError {
  if (detail !== undefined) console.warn(`SPANDAN API ${status}:`, detail);
  return new ApiError(status, errorText(status, detail, keepDetail), detail);
}

/** Daily run-hours and power cuts from the sensor's minute log (server: GET /machines/{id}/run-hours). */
export interface PowerCut { from: string | null; to: string | null; minutes: number | null }
/** timeline: 96 characters, one per 15 min of the IST day: R ran, S stopped, - no log. */
export interface RunDay { date: string; run_minutes: number; logged_minutes: number; power_cuts: PowerCut[]; timeline?: string }
export interface RunHours { days: RunDay[]; undated_power_cuts: number; last_record_at: string | null }

/** A mechanic the owner can call when no plan could be made (server: GET /events/{id}/mechanics). */
export interface MechanicContact { id: string; name: string; phone: string; skills: string[]; rate_inr: number; distance_km: number | null }

/** Owner report (server: /owners/{id}/report…). The text is already in the owner's language. */
export type ReportPeriod = "daily" | "weekly" | "monthly";
export interface OwnerReport { text: string; period: ReportPeriod; start_date: string; end_date: string; [k: string]: unknown }
export interface ReportSettings {
  email: string | null; report_frequency: "off" | ReportPeriod; telegram_linked: boolean; telegram_bot: string | null;
  email_enabled: boolean; telegram_enabled: boolean;
}

/** A phone or browser with access to the owner (server: /owners/{id}/devices). */
export interface DeviceInfo { id: string; name: string; role: "main" | "member"; created_at: string; revoked_at: string | null; current: boolean }

export const REQUEST_TIMEOUT_MS = 20_000;

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init });
  } catch {
    throw new ApiError(0, errorText(0)); // offline, server stopped, DNS, or no answer in 20 s
  }
}

// This browser's device token (doc 07).
const auth = (): Record<string, string> => {
  const token = session.get()?.token;
  return token ? { Authorization: `Bearer ${token}` } : {};
};

/** Admin (support) key typed into this tab. Hosted builds have no proxy that adds the admin token, so support
 *  signs in once; the dev server's proxy still adds it locally, so nothing is asked there. sessionStorage: the key
 *  is forgotten when the tab closes. */
export const SUPPORT_KEY_EVENT = "spandan:support-key";
export const supportSession = {
  get(): string | null {
    try { return sessionStorage.getItem("spandan.supportKey"); } catch { return null; }
  },
  set(key: string) { sessionStorage.setItem("spandan.supportKey", key); },
  clear() { try { sessionStorage.removeItem("spandan.supportKey"); } catch { /* no storage */ } },
};
const adminAuth = (): Record<string, string> => {
  const key = supportSession.get();
  return key ? { Authorization: `Bearer ${key}` } : {};
};

/** Headers for one request: the mechanic's token, none (open routes), the admin key (support routes), or this
 *  device's token, falling back to the admin key when the browser has none yet (Setup). `admin` tells the caller
 *  whether a 401 means support must sign in. */
export function authFor(kind: { mech?: boolean; open?: boolean; admin?: boolean }): { headers: Record<string, string>; admin: boolean } {
  if (kind.mech) return { headers: mechAuth(), admin: false };
  if (kind.open) return { headers: {}, admin: false };
  if (kind.admin) return { headers: adminAuth(), admin: true };
  const device = auth();
  return Object.keys(device).length ? { headers: device, admin: false } : { headers: adminAuth(), admin: true };
}

/** A 401 on an admin request: forget a wrong key and ask support to sign in (App shows the dialog). */
function needSupport() {
  supportSession.clear();
  globalThis.dispatchEvent?.(new Event(SUPPORT_KEY_EVENT));
}

// A signed-in mechanic has their own token, kept apart from the owner's device token.
const mechAuth = (): Record<string, string> => {
  const token = mechanicSession.get()?.token;
  return token ? { Authorization: `Bearer ${token}` } : {};
};

// admin: judge dashboard routes span every owner, so they skip the device token and use the admin one.
// mech: the signed-in mechanic's token. open: no token at all (mechanic sign-in).
async function request<T>(path: string, init?: RequestInit & { admin?: boolean; mech?: boolean; open?: boolean }): Promise<T> {
  const { admin, mech, open, ...rest } = init ?? {};
  // a caller that passes its own Authorization (Setup, right after sign-up) is not a support request
  const own = !!(rest.headers as Record<string, string> | undefined)?.Authorization;
  const a = own ? { headers: {}, admin: false } : authFor({ admin, mech, open });
  const res = await send(path, {
    ...rest,
    headers: { "Content-Type": "application/json", ...a.headers, ...(rest.headers ?? {}) },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && a.admin) { needSupport(); throw new ApiError(401, NEED_SUPPORT_KEY, body?.detail); }
    throw failure(res.status, body?.detail, path.includes("/mechanic-auth/") && !path.endsWith("/logout"));
  }
  return res.json() as Promise<T>;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
// no token of any kind: the mechanic sign-in calls
const postOpen = <T>(path: string, body: unknown) =>
  request<T>(path, { method: "POST", body: JSON.stringify(body), open: true });
export type Who = "admin" | "mech";
const who = (as?: Who) => (as === "admin" ? { admin: true } : as === "mech" ? { mech: true } : {});
export interface MechanicAuth { token: string; mechanic: MechanicMe }
const patch = <T>(path: string, body: unknown) => request<T>(path, { method: "PATCH", body: JSON.stringify(body) });

/** A learned normal as stored on the server (opaque to it): which input learned it, and the model. */
export interface SavedBaseline { source: string; baseline: unknown }

export const api = {
  health: () => request<{ status: string }>("/health"),
  /** A new owner registers themself (no token); this browser becomes their main phone. */
  signup: (body: { name: string; phone: string; language: string; spending_limit_inr: number; device_name: string }) =>
    postOpen<{ owner_id: string; device_id: string; role: "main"; token: string }>("/api/v1/signup", body),
  getOwner: (id: string) => request<Owner>(`/api/v1/owners/${id}`),
  updateOwner: (id: string, body: Partial<Pick<Owner, "name" | "language" | "spending_limit_inr">>) =>
    patch<Owner>(`/api/v1/owners/${id}`, body),
  updateMachine: (id: string, body: Partial<Pick<Machine, "name" | "motor_rpm" | "bearing_model">>) =>
    patch<Machine>(`/api/v1/machines/${id}`, body),
  listDevices: (ownerId: string) => request<DeviceInfo[]>(`/api/v1/owners/${ownerId}/devices`),
  removeDevice: (ownerId: string, deviceId: string) =>
    request<DeviceInfo>(`/api/v1/owners/${ownerId}/devices/${deviceId}`, { method: "DELETE" }),
  signOutThisPhone: (ownerId: string) => post<{ ok: boolean }>(`/api/v1/owners/${ownerId}/devices/current/sign-out`),
  pairingCode: (ownerId: string) => post<{ code: string; expires_at: string }>(`/api/v1/owners/${ownerId}/pairing-code`),
  /** Support (admin token): a code that makes the joining phone the owner's main phone; the lost one is removed. */
  mainPhoneCode: (ownerId: string) => request<{ code: string; expires_at: string }>(
    `/api/v1/owners/${ownerId}/pairing-code?role=main`, { method: "POST", admin: true }),
  /** New phone: no token yet; the code and the owner's phone number are the proof. */
  pair: (code: string, phone: string, name: string) =>
    postOpen<{ owner_id: string; device_id: string; role: "main" | "member"; token: string; machine_ids: string[] }>("/api/v1/pair", { code, phone, name }), // no token: the code is the proof
  ownerPlans: (ownerId: string) => request<Plan[]>(`/api/v1/owners/${ownerId}/plans`),
  /** token: a device token not yet saved in the session (Setup, right after sign-up). */
  createMachine: (body: { owner_id: string; name: string; motor_rpm: number; bearing_model: string; sensor_id: string }, token?: string) =>
    request<Machine>("/api/v1/machines", { method: "POST", body: JSON.stringify(body),
      headers: token ? { Authorization: `Bearer ${token}` } : undefined }),
  getMachine: (id: string) => request<Machine>(`/api/v1/machines/${id}`),
  listMachines: (ownerId: string) => request<Machine[]>(`/api/v1/machines?owner_id=${ownerId}`),
  /** The key that locks the sensor box's Bluetooth to this owner's phones (404 = none yet). Never shown or logged. */
  sensorKey: (machineId: string) => request<{ key: string }>(`/api/v1/machines/${machineId}/sensor-key`),
  setSensorKey: (machineId: string, key: string) =>
    request<{ ok: boolean }>(`/api/v1/machines/${machineId}/sensor-key`, { method: "PUT", body: JSON.stringify({ key }) }),
  startBaseline: (id: string) => post<Machine>(`/api/v1/machines/${id}/baseline/start`),
  /** Main phone: hide this machine (its records are kept; support can restore it). 409 while a repair is live. */
  removeMachine: (id: string) => post<Machine>(`/api/v1/machines/${id}/remove`),
  /** Main phone: wipe readings, run hours and the learned normal (repair history kept). 409 while a repair is live. */
  resetMachine: (id: string) => post<Machine>(`/api/v1/machines/${id}/reset`),
  completeBaseline: (id: string, anomaly_threshold: number, model_version: string, baseline?: SavedBaseline) =>
    post<Machine>(`/api/v1/machines/${id}/baseline/complete`, { anomaly_threshold, model_version, ...(baseline ? { baseline } : {}) }),
  /** The learned normal kept on the server: any of the owner's phones uses it instead of learning again. */
  machineBaseline: (id: string) =>
    request<{ baseline_model: SavedBaseline | null; anomaly_threshold: number | null; baseline_done_at: string | null }>(`/api/v1/machines/${id}/baseline`),
  uploadBatch: (machine_id: string, device_id: string, rows: TelemetryRow[]) =>
    post<BatchResult>("/api/v1/telemetry/batch", { machine_id, device_id, rows }),
  uploadRunLog: (machineId: string, sensor_id: string, records: RunLogRow[]) =>
    post<{ accepted: number; duplicates: number }>(`/api/v1/machines/${machineId}/run-log`, { sensor_id, records }),
  runHours: (machineId: string, days = 7) => request<RunHours>(`/api/v1/machines/${machineId}/run-hours?days=${days}`),
  mechanicsToCall: (eventId: string, limit = 3) => request<MechanicContact[]>(`/api/v1/events/${eventId}/mechanics?limit=${limit}`),
  // No plan: the owner picked a mechanic; the server books their earliest free slot for a visit (from the owner's number)
  bookMechanic: (eventId: string, mechanic_id: string, from_phone: string) =>
    post<Decision>(`/api/v1/events/${eventId}/book-mechanic`, { mechanic_id, from_phone }),
  // "Ask for a different plan": this plan is withdrawn and the agent plans again
  replan: (planId: string, from_phone: string) => post<Plan>(`/api/v1/plans/${planId}/replan`, { from_phone }),
  ownerReport: (ownerId: string, period: ReportPeriod, current = false) =>
    request<OwnerReport>(`/api/v1/owners/${ownerId}/report?period=${period}&current=${current}`),
  sendReport: (ownerId: string, period: ReportPeriod) =>
    post<{ report: OwnerReport; message_id: string; channels: string[]; skipped: Record<string, string> }>(`/api/v1/owners/${ownerId}/report/send?period=${period}`),
  reportSettings: (ownerId: string) => request<ReportSettings>(`/api/v1/owners/${ownerId}/report-settings`),
  saveReportSettings: (ownerId: string, body: Partial<Pick<ReportSettings, "email" | "report_frequency">>) =>
    request<ReportSettings>(`/api/v1/owners/${ownerId}/report-settings`, { method: "PATCH", body: JSON.stringify(body) }),
  telegramLink: (ownerId: string) =>
    post<{ code: string; url: string; expires_at: string }>(`/api/v1/owners/${ownerId}/telegram/link`),
  telegramUnlink: (ownerId: string) => request<unknown>(`/api/v1/owners/${ownerId}/telegram`, { method: "DELETE" }),
  uploadWindows: (machineId: string, kind: "baseline" | "alert", fs: number, rpm: number, windows: number[][]) =>
    post<{ stored: number; rediagnosed: boolean }>(`/api/v1/machines/${machineId}/windows`, { kind, ts: new Date().toISOString(), fs, rpm, windows }),
  // Cloud side: events, diagnosis, plans, approval (Member 2 backend)
  reportAnomaly: (machine_id: string, started_at: string, peak_score: number) =>
    post<AnomalyEvent>("/api/v1/events/anomaly", { machine_id, started_at, peak_score }),
  getEvent: (id: string) => request<EventDetail>(`/api/v1/events/${id}`),
  planEvent: (id: string) => post<PlannerResult>(`/api/v1/events/${id}/plan`),
  machineHealth: (id: string) => request<Health>(`/api/v1/machines/${id}/health`),
  decide: (planId: string, decision: "approve" | "reject", from_phone: string) =>
    post<Decision>(`/api/v1/plans/${planId}/decision`, { decision, channel: "tap", from_phone }),
  ownerMessages: (ownerId: string) => request<Message[]>(`/api/v1/owners/${ownerId}/messages`),
  // Judge dashboard
  fleet: () => request<FleetMachine[]>("/api/v1/fleet", { admin: true }),
  stats: () => request<Stats>("/api/v1/stats", { admin: true }),
  telemetry: (machineId: string, hours = 24) =>
    request<{ points: TelemetryPoint[]; downsampled: boolean; total_rows: number }>(
      `/api/v1/machines/${machineId}/telemetry?from=${encodeURIComponent(new Date(Date.now() - hours * 3_600_000).toISOString())}&max_points=400`,
      { admin: true }),
  events: (machineId: string) => request<AnomalyEvent[]>(`/api/v1/events?machine_id=${machineId}`, { admin: true }),
  // the same event as getEvent, read as admin: the dashboard shows every owner's machines, not just this device's
  fleetEvent: (id: string) => request<EventDetail>(`/api/v1/events/${id}`, { admin: true }),
  audit: (machineId: string, limit = 400) => request<AuditEntry[]>(`/api/v1/audit?machine_id=${machineId}&limit=${limit}`, { admin: true }),
  // Feedback: the mechanic's job card, the owner's false alarm
  // admin: sent from the mechanic screen, which may show any owner's job (the server still checks from_phone)
  // as: "admin" (sandbox screen, any owner's job) or "mech" (the signed-in mechanic); default the owner's device token
  jobCard: (jobId: string, body: { actual_fault: ActualFault; parts_replaced: string[]; notes: string; from_phone: string }, as?: Who) =>
    request<{ job: Job; event_status: string; machine_state: string; diagnosis_correct: boolean | null }>(
      `/api/v1/jobs/${jobId}/job-card`, { method: "POST", body: JSON.stringify(body), ...who(as) }),
  // Mechanic screen: sandbox mechanics with the admin token, or the signed-in mechanic with their own (as = "mech")
  mechanics: () => request<MechanicInfo[]>("/api/v1/mechanics", { admin: true }),
  mechanicJobs: (mechanicId: string, as: Who = "admin") => request<MechanicJob[]>(`/api/v1/mechanics/${mechanicId}/jobs`, who(as)),
  acceptJob: (mechanicId: string, jobId: string, as: Who = "admin") =>
    request<MechanicJob>(`/api/v1/mechanics/${mechanicId}/jobs/${jobId}/accept`, { method: "POST", ...who(as) }),
  declineJob: (mechanicId: string, jobId: string, reason?: string, as: Who = "mech") =>
    request<unknown>(`/api/v1/mechanics/${mechanicId}/jobs/${jobId}/decline`,
      { method: "POST", body: JSON.stringify(reason ? { reason } : {}), ...who(as) }),
  // After checking the machine: confirmed → the held part is ordered; otherwise say what it is (part cancelled)
  inspectJob: (mechanicId: string, jobId: string, body: { confirmed: boolean; actual_fault?: ActualFault }, as: Who = "admin") =>
    request<MechanicJob>(`/api/v1/mechanics/${mechanicId}/jobs/${jobId}/inspection`,
      { method: "POST", body: JSON.stringify(body), ...who(as) }),
  // Mechanic accounts (own token)
  mechanicRegister: (body: MechanicSignup) => postOpen<MechanicAuth>("/api/v1/mechanic-auth/register", body),
  mechanicLogin: (email: string, password: string) => postOpen<MechanicAuth>("/api/v1/mechanic-auth/login", { email, password }),
  mechanicForgot: (email: string) => postOpen<{ sent: boolean }>("/api/v1/mechanic-auth/forgot", { email }),
  mechanicReset: (email: string, code: string, new_password: string) =>
    postOpen<MechanicAuth>("/api/v1/mechanic-auth/reset", { email, code, new_password }),
  mechanicLogout: () => request<unknown>("/api/v1/mechanic-auth/logout", { method: "POST", mech: true }),
  mechanicMe: () => request<MechanicMe>("/api/v1/mechanics/me", { mech: true }),
  updateMechanic: (id: string, body: Partial<Pick<MechanicMe, "available" | "rate_inr" | "skills" | "radius_km" | "email" | "area" | "hours">>) =>
    request<MechanicMe>(`/api/v1/mechanics/${id}`, { method: "PATCH", body: JSON.stringify(body), mech: true }),
  // Support (admin token)
  suspendMechanic: (id: string) => request<unknown>(`/api/v1/mechanics/${id}/suspend`, { method: "POST", admin: true }),
  restoreMechanic: (id: string) => request<unknown>(`/api/v1/mechanics/${id}/restore`, { method: "POST", admin: true }),
  removeMechanic: (id: string) => request<unknown>(`/api/v1/mechanics/${id}`, { method: "DELETE", admin: true }),
  mechanicResetCode: (id: string) =>
    request<{ code: string; expires_at: string }>(`/api/v1/mechanics/${id}/reset-code`, { method: "POST", admin: true }),
  // Owner's rating of a finished repair (main phone); 409 = already rated
  rateJob: (jobId: string, body: { stars: number; tags: RatingTag[]; note?: string }) =>
    post<Rating>(`/api/v1/jobs/${jobId}/rating`, body),
  /** Main phone: the mechanic did not come (only after the visit time; 409 before). A new plan is made. */
  jobNoShow: (jobId: string) => post<Job>(`/api/v1/jobs/${jobId}/no-show`),
  /** Main phone: cancel a booked visit (only before the visit time). A new plan is made. */
  cancelJob: (jobId: string) => post<Job>(`/api/v1/jobs/${jobId}/cancel`),
  mechanicMatches: (eventId: string) => request<MechanicMatch[]>(`/api/v1/events/${eventId}/mechanic-matches`),
  falseAlarm: (eventId: string, from_phone: string, note = "") =>
    post<FalseAlarmResult>(`/api/v1/alerts/${eventId}/false-alarm`, { from_phone, note }),
  ownerFixed: (eventId: string, body: OwnerFixBody) =>
    post<{ event: { status: string }; machine_state: string; record: MaintenanceRecord }>(`/api/v1/alerts/${eventId}/owner-fixed`, body),
  logMaintenance: (machineId: string, body: OwnerFixBody & { relearn?: boolean }) =>
    post<MaintenanceRecord>(`/api/v1/machines/${machineId}/maintenance`, body),
  maintenance: (machineId: string, limit = 20) => request<MaintenanceRecord[]>(`/api/v1/machines/${machineId}/maintenance?limit=${limit}`),
  // Voice (Gnani on the server): the note is an OGG/Opus file; the reply is the owner's recording.
  voiceNoteUrl: (planId: string) => `/api/v1/plans/${planId}/voice-note`,
  /** Audio needs a token, which <audio src> can't send: fetch it with one and return a local blob: URL
   *  (the caller revokes it). */
  audioUrl: async (path: string): Promise<string> => {
    const a = authFor({});
    const res = await send(path, { headers: a.headers });
    if (!res.ok) {
      if (res.status === 401 && a.admin) { needSupport(); throw new ApiError(401, NEED_SUPPORT_KEY); }
      throw new ApiError(res.status, errorText(res.status));
    }
    return URL.createObjectURL(await res.blob());
  },
  /** Support sign-in: is this the admin key? (an admin-only route answers 200 only for it) */
  checkSupportKey: async (key: string): Promise<boolean> => {
    const res = await send("/api/v1/stats", { headers: { Authorization: `Bearer ${key}` } });
    if (res.ok) return true;
    if (res.status === 401 || res.status === 403) return false;
    throw new ApiError(res.status, errorText(res.status));
  },
  voiceReply: async (planId: string, audio: Blob, from_phone: string): Promise<VoiceReply> => {
    const form = new FormData();
    form.append("audio", audio, audio.type.includes("ogg") ? "reply.ogg" : "reply.webm");
    form.append("from_phone", from_phone);
    const res = await send(`/api/v1/plans/${planId}/voice-reply`, { method: "POST", body: form, headers: auth() });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw failure(res.status, body?.detail);
    return body as VoiceReply;
  },
};

/** IDs of the machine set up in this browser. */
/** This browser is the owner's main phone (may approve, edit, manage phones). */
export const isMainPhone = () => session.get()?.role !== "member";

export const session = {
  // phone: the owner's full number, kept on this device only (the API returns it masked)
  // token: this device's API token, shown once by the server
  // role: "main" (the Setup phone: approves, edits, manages phones) or "member" (joined with a code: watches and
  // runs the sensor). Older sessions have none: they were all made by Setup, so main. The server enforces it.
  get(): { ownerId: string; machineId: string; phone?: string; token?: string; role?: "main" | "member" } | null {
    const raw = localStorage.getItem("spandan.session");
    return raw ? JSON.parse(raw) : null;
  },
  set(v: { ownerId: string; machineId: string; phone: string; token: string; role?: "main" | "member" }) {
    localStorage.setItem("spandan.session", JSON.stringify(v));
  },
  clear() {
    localStorage.removeItem("spandan.session");
  },
  /** Open another of this owner's machines (same owner, phone and device token). */
  selectMachine(machineId: string) {
    const cur = this.get();
    if (cur) localStorage.setItem("spandan.session", JSON.stringify({ ...cur, machineId }));
  },
};

/** The signed-in mechanic, kept apart from the owner's session (a phone may be both, one role at a time). */
export const mechanicSession = {
  get(): { token: string; mechanic: MechanicMe } | null {
    const raw = localStorage.getItem("spandan.mechanicSession");
    try { return raw ? JSON.parse(raw) : null; } catch { return null; }
  },
  set(v: { token: string; mechanic: MechanicMe }) { localStorage.setItem("spandan.mechanicSession", JSON.stringify(v)); },
  clear() { localStorage.removeItem("spandan.mechanicSession"); },
};
