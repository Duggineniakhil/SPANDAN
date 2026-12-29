/**
 * The current alert as the owner's app shows it (M1-23 plan card, doc 06 §5):
 * what is wrong and how long it has → the agent's plan → Approve / Reject → booked → job card.
 * Decisions are sent with the owner's registered number (the server checks it).
 */
import { BellOff, CalendarClock, Check, ClipboardCheck, Loader2, Package, RefreshCw, Wrench, X } from "lucide-react";
import { useState } from "react";
import JobCardForm from "./JobCardForm";
import VoicePanel from "./VoicePanel";
import { api, type EventDetail, type Job, type Owner, type Plan, type PlanAction } from "../lib/api";
import { faultName, OPEN_STATUSES, inr, maskPhone, span, when, type Cloud } from "../lib/cloud";
import { intlLocale, t as tr, useT, type MsgKey } from "../lib/i18n";

type Busy = "approve" | "reject" | "plan" | "false_alarm" | null;

export default function RepairPanel({ cloud, owner, onRepaired, onFalseAlarm }: {
  cloud: Cloud; owner: Owner; onRepaired: () => void; onFalseAlarm: (threshold: number, raisePct: number) => void;
}) {
  const { lang, t } = useT();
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
    return r.executed === false ? t("repair.notBooked", { reason: r.reason ?? "", replan: r.replanning ? t("repair.replanning") : "" }) : null;
  });
  const falseAlarm = () => act("false_alarm", async () => {
    const r = await api.falseAlarm(event.id, owner.phone);
    if (r.anomaly_threshold != null) onFalseAlarm(r.anomaly_threshold, r.threshold_raise_pct);
    return t("repair.falseAlarmDone", { pct: r.threshold_raise_pct });
  });
  const replan = () => act("plan", async () => {
    const r = await api.planEvent(event.id);
    return r.status === "planned" ? null : t("repair.noPlan", { reason: r.reason ?? "" });
  });

  return (
    <section className="panel repair" aria-label={t("repair.aria")}>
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
            <p>{t("repair.waitingPrices")}</p>
          </div>
        ) : null}
        {job?.status === "scheduled" && (
          <p className={`small ${job.accepted_at ? "ok-text" : "muted"}`}>
            {job.accepted_at
              ? <><Check size={13} /> {t("repair.mechConfirmed", { mechanic: job.mechanic, time: new Date(job.accepted_at).toLocaleTimeString(intlLocale(lang), { hour: "2-digit", minute: "2-digit", hour12: false }) })}</>
              : t("repair.mechWaiting", { mechanic: job.mechanic })}
          </p>
        )}
        {job?.status === "scheduled" && (
          <JobCardForm job={job} predicted={event.diagnosis?.faults[0]?.fault} phone={owner.phone}
            defaultPart={plan?.plan.actions.find((a) => a.type === "buy_part")?.part_code}
            onDone={() => { onRepaired(); void refresh(); }} />
        )}
        {job?.job_card && <JobDone job={job} />}
        {event.status === "false_alarm" && (
          <p className="note"><BellOff size={15} /> {t("repair.falseAlarmClosed")}</p>
        )}
        {(canFalseAlarm || canReplan) && (
          <div className="btn-row">
            {canReplan && (
              <button className="btn" disabled={busy !== null} onClick={replan}>
                <RefreshCw size={16} className={busy === "plan" ? "spin" : ""} /> {plan ? t("repair.askNewPlan") : t("repair.makePlanNow")}
              </button>
            )}
            {canFalseAlarm && (
              <button className="btn btn-quiet" disabled={busy !== null} onClick={falseAlarm}
                title={t("repair.falseAlarmTitle")}>
                <BellOff size={16} /> {t("repair.falseAlarmBtn")}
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
  const { t } = useT();
  const d = event.diagnosis;
  if (!d) {
    return <div className="diag"><span className="label">{t("repair.whatsWrong")}</span><h3>{t("repair.checkingVib")}</h3></div>;
  }
  const top = d.faults[0];
  const closed = event.status === "resolved" || event.status === "false_alarm";
  return (
    <div className="diag">
      <span className="label">{t("repair.whatsWrong")}</span>
      <h3>{faultName(top.fault)}</h3>
      <details className="why">
        <summary>{t("repair.whyThinks")}</summary>
        <p className="muted small">{top.evidence}</p>
      </details>
      <ul className="bars" aria-label={t("repair.barsAria")}>
        {d.faults.map((f) => (
          <li key={f.fault}>
            <span>{faultName(f.fault)}</span>
            <div className="bar"><i style={{ width: `${f.confidence * 100}%` }} /></div>
            <b>{Math.round(f.confidence * 100)}%</b>
          </li>
        ))}
      </ul>
      {closed ? (
        <p className="muted small">{t("repair.alertClosed", { why: event.status === "resolved" ? t("repair.closedRepaired") : t("repair.closedFalseAlarm") })}</p>
      ) : d.rul_status === "ok" && d.rul_days_low != null && d.rul_days_high != null ? (
        <div className="days-left">
          <CalendarClock size={20} />
          <div><b>{span(d.rul_days_low, d.rul_days_high)}</b>{t("repair.likelyToFail")}<br /><span className="small">{t("repair.repairShorter")}</span></div>
        </div>
      ) : d.rul_status === "default_window" && d.rul_days_low != null ? (
        <div className="days-left">
          <CalendarClock size={20} />
          <div>{t("repair.noTrendYet")}<b>{t("repair.repairWithin", { span: span(d.rul_days_low) })}</b>{t("repair.toBeSafe")}</div>
        </div>
      ) : (
        <p className="note warn">{t("repair.unclearNoRul")}</p>
      )}
    </div>
  );
}

const STATE_KEY: Record<Plan["state"], [MsgKey, string]> = {
  draft: ["repair.stateDraft", ""], pending: ["repair.statePending", "watch"], approved: ["repair.stateApproved", "ok"],
  executed: ["repair.stateExecuted", "ok"], rejected: ["repair.stateRejected", ""], expired: ["repair.stateExpired", ""],
  cancelled: ["repair.stateCancelled", ""],
};

function PlanCard({ plan, owner, busy, onDecide, onVoice, failBy }: {
  plan: Plan; owner: Owner; busy: Busy; onDecide: (d: "approve" | "reject") => void; onVoice: () => void;
  failBy: number | null;
}) {
  const { lang, t } = useT();
  const p = plan.plan;
  const part = p.actions.find((a): a is Extract<PlanAction, { type: "buy_part" }> => a.type === "buy_part");
  const mech = p.actions.find((a): a is Extract<PlanAction, { type: "book_mechanic" }> => a.type === "book_mechanic");
  const pending = plan.state === "pending";
  const tooLate = pending && mech != null && failBy != null && new Date(mech.start).getTime() > failBy;
  const [labelKey, tone] = STATE_KEY[plan.state];
  const end = mech ? new Date(mech.end).toLocaleTimeString(intlLocale(lang), { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
  return (
    <article className={`plan ${plan.state === "executed" ? "done" : pending ? "" : "closed"}`}>
      <div className="plan-top">
        <h2>{t("repair.planTitle")}</h2>
        <span className={`chip ${tone}`}>{t(labelKey)}</span>
      </div>
      <ul className="plan-lines">
        {part && (
          <li><Package size={18} /><div><b>{part.description}</b><span>{t("repair.payPickup", { qty: part.qty, code: part.part_code, dealer: part.dealer })}</span></div><em>{inr(part.price_inr)}</em></li>
        )}
        {mech && (
          <li><Wrench size={18} /><div><b>{mech.mechanic}</b><span>{t("repair.machineStopped", { start: when(mech.start), end })}{mech.outside_idle_hours ? t("repair.outsideIdle") : ""}</span></div><em>{inr(mech.rate_inr)}</em></li>
        )}
      </ul>
      <div className="plan-total"><span className="muted">{t("repair.totalLimit", { limit: inr(owner.spending_limit_inr) })}</span><b className="num">{inr(plan.total_cost_inr)}</b></div>
      {plan.voice_script && <p className="voice-script" lang={plan.voice_script.lang}>{plan.voice_script.text}</p>}
      {tooLate && <p className="note warn">{t("repair.tooLate")}</p>}
      {pending ? (
        <>
          <VoicePanel planId={plan.id} phone={owner.phone} lang={plan.voice_script?.lang ?? owner.language} onDone={onVoice} />
          <div className="decide">
            <button className="btn btn-primary btn-big" disabled={busy !== null} onClick={() => onDecide("approve")}>
              {busy === "approve" ? <Loader2 className="spin" size={18} /> : <Check size={18} />} {t("heroProd.approve")}
            </button>
            <button className="btn btn-big" disabled={busy !== null} onClick={() => onDecide("reject")}>
              {busy === "reject" ? <Loader2 className="spin" size={18} /> : <X size={18} />} {t("heroProd.reject")}
            </button>
          </div>
          <p className="faint small">{t("repair.approvalNote", { phone: maskPhone(owner.phone) })}</p>
        </>
      ) : plan.state === "executed" ? (
        <p className="small">{t("repair.executedNote")}</p>
      ) : null}
    </article>
  );
}

function JobDone({ job }: { job: Job }) {
  const { t } = useT();
  const jc = job.job_card!;
  const name = (f: string | null) => (f ? tr(`jobCard.fault_${f}` as MsgKey) : "") || faultName(f ?? "");
  return (
    <div className="job-card">
      <span className="label"><ClipboardCheck size={14} /> {t("repair.repairRecorded")}</span>
      <p><b>{name(jc.actual_fault)}</b>{jc.parts_replaced.length > 0 && t("repair.replaced", { parts: jc.parts_replaced.join(", ") })}</p>
      {jc.diagnosis_correct != null && (
        <p className="small">{jc.diagnosis_correct ? t("repair.diagRight") : t("repair.diagSaid", { fault: name(jc.predicted_fault) })}</p>
      )}
      {jc.notes && <p className="muted small">{jc.notes}</p>}
      <p className="muted small">{t("repair.sensorRelearning")}</p>
    </div>
  );
}
