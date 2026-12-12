/**
 * The current alert as the owner's app shows it (M1-23 plan card, doc 06 §5):
 * what is wrong and how long it has → the agent's plan → Approve / Reject → booked → job card.
 * Decisions are sent with the owner's registered number (the server checks it).
 */
import { BellOff, CalendarClock, Check, ClipboardCheck, Loader2, Package, RefreshCw, Wrench, X } from "lucide-react";
import { useState } from "react";
import JobCardForm, { ACTUAL_FAULTS } from "./JobCardForm";
import VoicePanel from "./VoicePanel";
import { api, type EventDetail, type Job, type Owner, type Plan, type PlanAction } from "../lib/api";
import { FAULT_NAMES, OPEN_STATUSES, inr, maskPhone, span, when, type Cloud } from "../lib/cloud";

type Busy = "approve" | "reject" | "plan" | "false_alarm" | null;

export default function RepairPanel({ cloud, owner, onRepaired, onFalseAlarm }: {
  cloud: Cloud; owner: Owner; onRepaired: () => void; onFalseAlarm: (threshold: number, raisePct: number) => void;
}) {
  const { event, messages, refresh } = cloud;
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (!event) return null;

  const plan: Plan | undefined = event.plans[0];
  const couldNotPlan = messages.find((m) => m.event_id === event.id && (m.kind === "could_not_plan" || m.kind === "inspection"));
  const job = event.jobs[0];
  const isOpen = OPEN_STATUSES.includes(event.status);
  const canFalseAlarm = isOpen && !event.plans.some((p) => p.state === "approved" || p.state === "executed");
  const canReplan = event.status === "diagnosed" && (!plan || ["rejected", "expired", "cancelled"].includes(plan.state));

  async function act(kind: Exclude<Busy, null>, run: () => Promise<string | null>) {
    setBusy(kind);
    setNotice(null);
    try {
      setNotice(await run());
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  const decide = (decision: "approve" | "reject") => act(decision, async () => {
    const r = await api.decide(plan!.id, decision, owner.phone);
    return r.executed === false ? `Not booked: ${r.reason}.${r.replanning ? " A new plan is being prepared." : ""}` : null;
  });
  const falseAlarm = () => act("false_alarm", async () => {
    const r = await api.falseAlarm(event.id, owner.phone);
    if (r.anomaly_threshold != null) onFalseAlarm(r.anomaly_threshold, r.threshold_raise_pct);
    return `Marked as a false alarm. Alerts for this machine are now ${r.threshold_raise_pct}% less sensitive.`;
  });
  const replan = () => act("plan", async () => {
    const r = await api.planEvent(event.id);
    return r.status === "planned" ? null : `No plan: ${r.reason}`;
  });

  return (
    <section className="panel repair" aria-label="Current alert">
      <Diagnosis event={event} />
      <div style={{ display: "grid", gap: 14 }}>
        {plan ? (
          <PlanCard plan={plan} owner={owner} busy={busy} onDecide={decide} onVoice={() => void refresh()}
            failBy={event.diagnosis?.rul_status === "ok" && event.diagnosis.rul_days_low != null
              ? Date.now() + event.diagnosis.rul_days_low * 86_400_000 : null} />
        ) : couldNotPlan ? (
          <div className="note warn" lang={couldNotPlan.lang}>{couldNotPlan.text}</div>
        ) : isOpen ? (
          <div className="waiting">
            <Loader2 className="spin" size={22} />
            <p>Getting part prices from dealers and finding a mechanic before the deadline. This takes about a minute.</p>
          </div>
        ) : null}
        {job?.status === "scheduled" && (
          <p className={`small ${job.accepted_at ? "ok-text" : "muted"}`}>
            {job.accepted_at
              ? <><Check size={13} /> {job.mechanic} confirmed the job at {new Date(job.accepted_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false })}.</>
              : <>Waiting for {job.mechanic} to confirm on the mechanic screen.</>}
          </p>
        )}
        {job?.status === "scheduled" && (
          <JobCardForm job={job} predicted={event.diagnosis?.faults[0]?.fault} phone={owner.phone}
            defaultPart={plan?.plan.actions.find((a) => a.type === "buy_part")?.part_code}
            onDone={() => { onRepaired(); void refresh(); }} />
        )}
        {job?.job_card && <JobDone job={job} />}
        {event.status === "false_alarm" && (
          <p className="note"><BellOff size={15} /> You marked this as a false alarm. Nothing was booked.</p>
        )}
        {(canFalseAlarm || canReplan) && (
          <div className="btn-row">
            {canReplan && (
              <button className="btn" disabled={busy !== null} onClick={replan}>
                <RefreshCw size={16} className={busy === "plan" ? "spin" : ""} /> {plan ? "Ask for a new plan" : "Make a plan now"}
              </button>
            )}
            {canFalseAlarm && (
              <button className="btn btn-quiet" disabled={busy !== null} onClick={falseAlarm}
                title="The machine is fine: close this alert and make this machine's alerts a little less sensitive">
                <BellOff size={16} /> The machine is fine (false alarm)
              </button>
            )}
          </div>
        )}
        {notice && <p className="note" role="status">{notice}</p>}
      </div>
    </section>
  );
}

function Diagnosis({ event }: { event: EventDetail }) {
  const d = event.diagnosis;
  if (!d) {
    return <div className="diag"><span className="label">What's wrong</span><h3>Checking the vibration…</h3></div>;
  }
  const top = d.faults[0];
  const closed = event.status === "resolved" || event.status === "false_alarm";
  return (
    <div className="diag">
      <span className="label">What's wrong</span>
      <h3>{FAULT_NAMES[top.fault] ?? top.fault}</h3>
      <details className="why">
        <summary>Why SPANDAN thinks so</summary>
        <p className="muted small">{top.evidence}</p>
      </details>
      <ul className="bars" aria-label="How sure the diagnosis is">
        {d.faults.map((f) => (
          <li key={f.fault}>
            <span>{FAULT_NAMES[f.fault] ?? f.fault}</span>
            <div className="bar"><i style={{ width: `${f.confidence * 100}%` }} /></div>
            <b>{Math.round(f.confidence * 100)}%</b>
          </li>
        ))}
      </ul>
      {closed ? (
        <p className="muted small">This alert is closed{event.status === "resolved" ? ": repaired" : ": false alarm"}.</p>
      ) : d.rul_status === "ok" && d.rul_days_low != null && d.rul_days_high != null ? (
        <div className="days-left">
          <CalendarClock size={20} />
          <div><b>{span(d.rul_days_low, d.rul_days_high)}</b> before it is likely to fail.<br /><span className="small">Repair before the shorter time.</span></div>
        </div>
      ) : d.rul_status === "default_window" && d.rul_days_low != null ? (
        <div className="days-left">
          <CalendarClock size={20} />
          <div>No clear wear trend yet. <b>Repair within {span(d.rul_days_low)}</b> to be safe.</div>
        </div>
      ) : (
        <p className="note warn">The cause isn't clear, so there's no days-left estimate. Get the machine checked by a mechanic.</p>
      )}
    </div>
  );
}

const STATE_LABEL: Record<Plan["state"], [string, string]> = {
  draft: ["Draft", ""], pending: ["Waiting for your answer", "watch"], approved: ["Approved", "ok"],
  executed: ["Booked", "ok"], rejected: ["You rejected it", ""], expired: ["Expired: no reply in 48 h", ""],
  cancelled: ["Cancelled", ""],
};

function PlanCard({ plan, owner, busy, onDecide, onVoice, failBy }: {
  plan: Plan; owner: Owner; busy: Busy; onDecide: (d: "approve" | "reject") => void; onVoice: () => void;
  failBy: number | null;
}) {
  const p = plan.plan;
  const part = p.actions.find((a): a is Extract<PlanAction, { type: "buy_part" }> => a.type === "buy_part");
  const mech = p.actions.find((a): a is Extract<PlanAction, { type: "book_mechanic" }> => a.type === "book_mechanic");
  const pending = plan.state === "pending";
  const tooLate = pending && mech != null && failBy != null && new Date(mech.start).getTime() > failBy;
  const [label, tone] = STATE_LABEL[plan.state];
  const end = mech ? new Date(mech.end).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
  return (
    <article className={`plan ${plan.state === "executed" ? "done" : pending ? "" : "closed"}`}>
      <div className="plan-top">
        <h2>Repair plan</h2>
        <span className={`chip ${tone}`}>{label}</span>
      </div>
      <ul className="plan-lines">
        {part && (
          <li><Package size={18} /><div><b>{part.description}</b><span>{part.qty} × {part.part_code} from {part.dealer}. You pay at pickup.</span></div><em>{inr(part.price_inr)}</em></li>
        )}
        {mech && (
          <li><Wrench size={18} /><div><b>{mech.mechanic}</b><span>{when(mech.start)}–{end}, machine stopped{mech.outside_idle_hours ? ". This is during working hours: no idle-time slot was free before the deadline." : ""}</span></div><em>{inr(mech.rate_inr)}</em></li>
        )}
      </ul>
      <div className="plan-total"><span className="muted">Total (your limit {inr(owner.spending_limit_inr)})</span><b className="num">{inr(plan.total_cost_inr)}</b></div>
      {plan.voice_script && <p className="voice-script" lang={plan.voice_script.lang}>{plan.voice_script.text}</p>}
      {tooLate && <p className="note warn">The latest wear trend says it may fail before this slot. Ask for a new plan or call a mechanic sooner.</p>}
      {pending ? (
        <>
          <VoicePanel planId={plan.id} phone={owner.phone} lang={plan.voice_script?.lang ?? owner.language} onDone={onVoice} />
          <div className="decide">
            <button className="btn btn-primary btn-big" disabled={busy !== null} onClick={() => onDecide("approve")}>
              {busy === "approve" ? <Loader2 className="spin" size={18} /> : <Check size={18} />} Approve
            </button>
            <button className="btn btn-big" disabled={busy !== null} onClick={() => onDecide("reject")}>
              {busy === "reject" ? <Loader2 className="spin" size={18} /> : <X size={18} />} Reject
            </button>
          </div>
          <p className="faint small">Sent from your number {maskPhone(owner.phone)}. If you don't reply in 48 hours the plan expires; nothing is ever approved for you.</p>
        </>
      ) : plan.state === "executed" ? (
        <p className="small">Mechanic booked, part ordered, downtime scheduled. SPANDAN never pays: you pay the dealer at pickup.</p>
      ) : null}
    </article>
  );
}

function JobDone({ job }: { job: Job }) {
  const jc = job.job_card!;
  const name = (f: string | null) => ACTUAL_FAULTS.find((x) => x.id === f)?.label ?? FAULT_NAMES[f ?? ""] ?? f;
  return (
    <div className="job-card">
      <span className="label"><ClipboardCheck size={14} /> Repair recorded</span>
      <p><b>{name(jc.actual_fault)}</b>{jc.parts_replaced.length > 0 && <>, replaced {jc.parts_replaced.join(", ")}</>}</p>
      {jc.diagnosis_correct != null && (
        <p className="small">{jc.diagnosis_correct ? "The diagnosis was right." : `The diagnosis said ${name(jc.predicted_fault)}; this is kept to improve it.`}</p>
      )}
      {jc.notes && <p className="muted small">{jc.notes}</p>}
      <p className="muted small">The sensor is learning the repaired machine's normal vibration.</p>
    </div>
  );
}
