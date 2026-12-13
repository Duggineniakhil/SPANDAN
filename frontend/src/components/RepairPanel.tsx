/**
 * Cloud side of an alert, as the owner's app shows it (M1-23 plan card, doc 06 §5):
 * diagnosis + days left → the agent's plan → Approve / Reject → booking, plus the owner's messages.
 * Polls the backend; decisions are sent with the owner's registered number (the server checks it).
 */
import { AnimatePresence, motion } from "framer-motion";
import { BellOff, Bot, CalendarClock, Check, ClipboardCheck, MessageSquare, Package, ShieldCheck, Stethoscope, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ACTUAL_FAULTS } from "./JobCardForm";
import { Tilt } from "./Tilt";
import VoicePanel from "./VoicePanel";
import { api, type EventDetail, type Health, type Job, type Message, type Owner, type Plan, type PlanAction } from "../lib/api";
import ServerNote from "./ServerNote";

const POLL_MS = 3000;

export const FAULT_NAMES: Record<string, string> = {
  bearing_outer: "Bearing outer-race wear",
  bearing_inner: "Bearing inner-race wear",
  bearing_ball: "Bearing ball damage",
  imbalance: "Imbalance",
  looseness: "Mechanical looseness",
  misalignment: "Misalignment",
  unknown: "Unclear cause",
};

export const MESSAGE_LABEL: Record<string, string> = {
  plan_ready: "Repair plan", reminder: "Reminder", booking_confirmed: "Booked", rejected: "Plan cancelled",
  expired: "Plan expired", slot_lost: "Slot lost", could_not_plan: "Couldn't plan", inspection: "Inspection",
  job_done: "Repair done", false_alarm: "False alarm", owner_fixed: "Fixed by you",
};

export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
/** Days → "2–5 days", or hours when it is short (the web demo runs ~60× faster than a mill). */
export function span(low: number, high?: number): string {
  const top = high ?? low;
  if (top < 2) {
    const h = (d: number) => Math.max(0, Math.round(d * 24 * 10) / 10);
    return high == null ? `${h(low)} hours` : `${h(low)}–${h(high)} hours`;
  }
  const r = (d: number) => Math.round(d * 10) / 10;
  return high == null ? `${r(low)} days` : `${r(low)}–${r(high)} days`;
}
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const maskPhone = (p: string) => p.replace(/\d(?=\d{4})/g, "•");

export function useCloud(machineId: string, ownerId: string) {
  const [health, setHealth] = useState<Health | null>(null);
  const [event, setEvent] = useState<EventDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [error, setError] = useState<string | null>(null);
  const lastEventId = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [h, msgs] = await Promise.all([api.machineHealth(machineId), api.ownerMessages(ownerId)]);
      setHealth(h);
      setMessages(msgs);
      // Keep showing the last event after it is planned/booked, until a new one opens.
      const id = h.open_event?.id ?? lastEventId.current;
      lastEventId.current = id;
      setEvent(id ? await api.getEvent(id) : null);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [machineId, ownerId]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  return { health, event, messages, error, refresh };
}

export const OPEN = ["open", "diagnosed", "planned"];

/** Technical view of the open alert: diagnosis, days left, the agent's plan and the job, as data. Read-only:
 *  every owner action (approve, reject, false alarm, I fixed it, ask again, call a mechanic) is on the Owner tab,
 *  and the mechanic files the job card on the Mechanic page. */
export default function RepairPanel({ machineId, owner }: { machineId: string; owner: Owner }) {
  const { event, messages, error } = useCloud(machineId, owner.id);

  const plan: Plan | undefined = event?.plans[0];
  const eventMessages = messages.filter((m) => m.event_id === event?.id);
  const couldNotPlan = eventMessages.find((m) => m.kind === "could_not_plan" || m.kind === "inspection");
  const job = event?.jobs[0];
  const isOpen = event != null && OPEN.includes(event.status);

  return (
    <section className="card repair-card wide">
      <div className="card-head">
        <h2><Stethoscope size={18} /> Cloud diagnosis &amp; repair plan</h2>
        <span className="muted small">read-only · owner decides on the Owner tab</span>
      </div>
      <ServerNote error={error} />

      {!event ? (
        <div className="repair-empty">
          <ShieldCheck size={22} />
          <p>No open alerts. Inject a fault from Demo controls: when the alert fires, the cloud diagnoses it, the agent plans the repair, and the owner decides on the Owner tab.</p>
        </div>
      ) : (
        <div className="repair-grid">
          <Diagnosis event={event} />
          <div className="plan-col">
            <AnimatePresence mode="wait">
              {plan ? (
                <PlanCard key={plan.id + plan.state} plan={plan} owner={owner}
                  failBy={event.diagnosis?.rul_status === "ok" && event.diagnosis.rul_days_low != null
                    ? Date.now() + event.diagnosis.rul_days_low * 86_400_000 : null} />
              ) : couldNotPlan ? (
                <motion.div key="noplan" className="plan-waiting" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                  <p><b>No plan.</b> {couldNotPlan.text}</p>
                  <p className="muted small">The owner can ask the agent again or call a nearby mechanic from the Owner tab.</p>
                </motion.div>
              ) : isOpen ? (
                <motion.div key="wait" className="plan-waiting" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                  <Bot className="spin-slow" size={22} />
                  <p>The coordinator agent is asking dealers for quotes and finding a mechanic slot…</p>
                </motion.div>
              ) : null}
            </AnimatePresence>
            {job?.status === "scheduled" && (
              <p className={`small ${job.accepted_at ? "ok-text" : "muted"}`}>
                {job.accepted_at
                  ? <><Check size={13} /> {job.mechanic} confirmed the job at {new Date(job.accepted_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false })}. The job card is filed on the Mechanic page.</>
                  : <>Waiting for {job.mechanic} to confirm on the Mechanic page.</>}
              </p>
            )}
            {job?.job_card && <JobDone job={job} />}
            {event.status === "false_alarm" && (
              <p className="small muted"><BellOff size={14} /> Marked as a false alarm by the owner. Nothing was booked.</p>
            )}
          </div>
          <Inbox messages={messages} limit={6} />
        </div>
      )}
    </section>
  );
}

function Diagnosis({ event }: { event: EventDetail }) {
  const d = event.diagnosis;
  if (!d) return <div className="diag-col"><p className="muted">Diagnosing…</p></div>;
  const top = d.faults[0];
  return (
    <div className="diag-col">
      <span className="kicker">Likely fault</span>
      <h3 className="diag-fault">{FAULT_NAMES[top.fault] ?? top.fault}</h3>
      <p className="muted small">{top.evidence}</p>
      <ul className="fault-bars">
        {d.faults.map((f) => (
          <li key={f.fault}>
            <span>{FAULT_NAMES[f.fault] ?? f.fault}</span>
            <div className="bar"><motion.i initial={{ width: 0 }} animate={{ width: `${f.confidence * 100}%` }} /></div>
            <b>{Math.round(f.confidence * 100)}%</b>
          </li>
        ))}
      </ul>
      {event.status === "resolved" || event.status === "false_alarm" ? (
        <p className="muted small">Alert closed{event.status === "resolved" ? ": repaired" : ": false alarm"}. No days-left estimate needed.</p>
      ) : d.rul_status === "ok" && d.rul_days_low != null && d.rul_days_high != null ? (
        <div className="rul">
          <CalendarClock size={16} />
          <span><b>{span(d.rul_days_low, d.rul_days_high)}</b> before it is likely to fail</span>
          <em className="muted small">from the wear trend · repair before the low end</em>
        </div>
      ) : d.rul_status === "default_window" && d.rul_days_low != null ? (
        <div className="rul">
          <CalendarClock size={16} />
          <span>No clear wear trend yet: <b>repair within {span(d.rul_days_low)}</b></span>
          <em className="muted small">safety window; updates as readings arrive</em>
        </div>
      ) : (
        <p className="muted small">Cause unclear, so no days-left estimate: get the machine inspected.</p>
      )}
      <p className="mono dim model-tag">{d.model_versions.diagnosis}{d.model_versions.windows !== "0" ? ` · ${d.model_versions.windows} raw windows` : " · features only"}</p>
    </div>
  );
}

/** The agent's plan. With onDecide/onVoice (Owner tab) it has the owner's buttons; without them it is read-only. */
export function PlanCard({ plan, owner, busy = null, onDecide, onVoice, failBy }: {
  plan: Plan; owner: Owner; busy?: string | null; onDecide?: (d: "approve" | "reject") => void; onVoice?: () => void;
  failBy: number | null;
}) {
  const p = plan.plan;
  const part = p.actions.find((a): a is Extract<PlanAction, { type: "buy_part" }> => a.type === "buy_part");
  const mech = p.actions.find((a): a is Extract<PlanAction, { type: "book_mechanic" }> => a.type === "book_mechanic");
  const pending = plan.state === "pending";
  // Days-left is recomputed as readings arrive; warn if it now ends before the booked slot.
  const tooLate = pending && mech != null && failBy != null && new Date(mech.start).getTime() > failBy;
  const stateLabel: Record<Plan["state"], string> = {
    draft: "Draft", pending: "Waiting for the owner", approved: "Approved", executed: "Booked",
    rejected: "Rejected by the owner", expired: "Expired (no reply)", cancelled: "Cancelled",
  };
  return (
    <Tilt className="plan-tilt" max={4} lift={10}>
      <motion.div className={`plan-card state-${plan.state}`} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
      <div className="plan-head">
        <span className="kicker">Repair plan</span>
        <span className={`plan-state ${plan.state}`}>{plan.state === "executed" && <Check size={13} />} {stateLabel[plan.state]}</span>
      </div>
      <ul className="plan-actions">
        {part && (
          <li><Package size={16} /><div><b>{part.description}</b><span className="muted small">{part.qty} × {part.part_code} from {part.dealer} · pay at pickup</span></div><em>{inr(part.price_inr)}</em></li>
        )}
        {mech && (
          <li><Wrench size={16} /><div><b>{mech.mechanic}</b><span className="muted small">{when(mech.start)} – {new Date(mech.end).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false })} · machine stopped{mech.outside_idle_hours && <b> · during working hours (no idle-time slot before the deadline)</b>}</span></div><em>{inr(mech.rate_inr)}</em></li>
        )}
      </ul>
      <div className="plan-total"><span>Total</span><b>{inr(plan.total_cost_inr)}</b><span className="muted small">limit {inr(owner.spending_limit_inr)}</span></div>
      {plan.voice_script && (
        <blockquote className="voice" lang={plan.voice_script.lang}>
          <MessageSquare size={14} /> {plan.voice_script.text}
        </blockquote>
      )}
      {tooLate && (
        <p className="late-warn small">The latest wear trend says it may fail before this slot. Ask for a new plan or call a mechanic sooner.</p>
      )}
      {pending && !onDecide ? (
        <p className="muted small">Waiting for the owner's yes or no (Owner tab, voice, SMS or Telegram). No reply in 48 h → the plan expires.</p>
      ) : pending && onDecide && onVoice ? (
        <>
          <VoicePanel planId={plan.id} phone={owner.phone} lang={plan.voice_script?.lang ?? owner.language} onDone={onVoice} />
          <div className="plan-buttons">
            <button className="btn btn-primary" disabled={busy !== null} onClick={() => onDecide("approve")}><Check size={16} /> Approve</button>
            <button className="btn btn-ghost" disabled={busy !== null} onClick={() => onDecide("reject")}><X size={16} /> Reject</button>
          </div>
          <p className="muted small">Sent from the owner's number {maskPhone(owner.phone)}; any other number is refused. No reply in 48 h → the plan expires; nothing is ever approved automatically.</p>
        </>
      ) : plan.state === "executed" ? (
        <p className="small">Mechanic booked, dealer order confirmed, downtime scheduled. The system never pays: the owner pays at pickup.</p>
      ) : null}
      </motion.div>
    </Tilt>
  );
}

function JobDone({ job }: { job: Job }) {
  const jc = job.job_card!;
  const name = (f: string | null) => ACTUAL_FAULTS.find((x) => x.id === f)?.label ?? FAULT_NAMES[f ?? ""] ?? f;
  return (
    <div className="job-done">
      <span className="kicker"><ClipboardCheck size={13} /> Repair recorded</span>
      <p><b>{name(jc.actual_fault)}</b>{jc.parts_replaced.length > 0 && <> · replaced {jc.parts_replaced.join(", ")}</>}</p>
      {jc.diagnosis_correct != null && (
        <p className={`small ${jc.diagnosis_correct ? "ok-text" : "warn-text"}`}>
          {jc.diagnosis_correct ? "The cloud diagnosis was right." : `The cloud said ${name(jc.predicted_fault)}; kept as a training label.`}
        </p>
      )}
      {jc.notes && <p className="muted small">{jc.notes}</p>}
      <p className="muted small">The sensor is learning the repaired machine's normal vibration.</p>
    </div>
  );
}

/** '13 Dec, 17:52' (month name, not 13/12). */
const sentAt = (iso: string) => new Date(iso).toLocaleString("en-IN",
  { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

/** Owner's messages on the machine page. Reports are left out here: they have their own card (ReportCard),
 *  and they still reach the owner's phone and the Messages page. */
export function Inbox({ messages, limit }: { messages: Message[]; limit: number }) {
  const shown = messages.filter((m) => m.kind !== "report").slice(0, limit);
  return (
    <div className="inbox-col">
      <span className="kicker">Owner's messages</span>
      {shown.length === 0 ? <p className="muted small">Nothing yet.</p> : (
        <ul className="inbox">
          <AnimatePresence initial={false}>
            {shown.map((m) => (
              <motion.li key={m.id} layout initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }}>
                <span className="mono dim">{MESSAGE_LABEL[m.kind] ?? m.kind} · {sentAt(m.created_at)}</span>
                <p lang={m.lang}>{m.text}</p>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
    </div>
  );
}
