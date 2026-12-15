/**
 * The owner's screen: is my machine okay, and if not, what do I need to do? Plain words, one answer at a time;
 * the charts and model details stay in the technical view. Same cloud data and decision rules as RepairPanel.
 */
import { motion } from "framer-motion";
import { BellOff, Bot, CalendarCheck, CircleAlert, Hourglass, PhoneCall, ShieldCheck, Unplug, WifiOff, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { HealthRing } from "./Charts";
import { FixForm } from "./MaintenanceCard";
import NextSteps from "./NextSteps";
import RatingForm from "./RatingForm";
import { FAULT_NAMES, Inbox, OPEN, PlanCard, span, useCloud, when } from "./RepairPanel";
import { api, isMainPhone, type EventDetail, type Machine, type MechanicContact, type Owner, type Plan, type PlanAction } from "../lib/api";
import { BASELINE_WINDOWS, type GatewayState } from "../lib/gateway";
import ServerNote from "./ServerNote";

type Tone = "ok" | "learning" | "warn" | "bad" | "done";

interface Status { tone: Tone; title: string; detail: string; label?: string }

/** What the owner needs to hear first, from the phone's state and the cloud's open alert. */
export function ownerStatus(state: GatewayState, event: EventDetail | null): Status {
  // No readings: we can't say the machine is fine. An open repair still comes first (below).
  const silent: Status = { tone: "warn", label: "No readings", title: "The sensor has stopped sending",
    detail: "No readings for 5 minutes, so we can't check your machine. Check that the sensor is clipped on and its cable or battery is fine." };
  if (state.sensorSilent && !(event && OPEN.includes(event.status))) return silent;
  const offAt = state.offSince ? new Date(state.offSince).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "";
  if (state.phase === "baseline" && state.motorOff) {
    return { tone: "learning", label: "Motor off", title: "Motor is off",
      detail: `Learning waits until the motor runs again (off since ${offAt}). Switch it on at its normal load.` };
  }
  if (state.phase === "baseline") {
    const n = Math.round(state.baselineProgress * BASELINE_WINDOWS);
    return { tone: "learning", title: "Getting to know your machine",
      detail: `The sensor is learning how your machine sounds when it is healthy (${n} of ${BASELINE_WINDOWS}). Keep it running normally.` };
  }
  const plan = event?.plans[0];
  const job = event?.jobs[0];
  if (event && OPEN.includes(event.status)) {
    const fault = event.diagnosis?.faults[0]?.fault;
    const name = fault && fault !== "unknown" ? FAULT_NAMES[fault]?.toLowerCase() ?? fault : null;
    const d = event.diagnosis;
    if (job?.status === "scheduled" || plan?.state === "executed") {
      const who = job?.mechanic ?? "The mechanic";
      const confirmed = job?.accepted_at ? `${who} has confirmed and comes`
        : `Waiting for ${who} to confirm${job?.reply_by ? ` (by ${new Date(job.reply_by).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}; if not, we find another mechanic)` : ""}. Booked to come`;
      return { tone: "done", title: "Mechanic visit booked", detail: `${confirmed} on ${when(job?.start ?? mechanic(plan)?.start ?? "")} to check the machine. A part is bought only if they confirm the problem.` };
    }
    if (!d) return { tone: "warn", title: "Unusual vibration", detail: "Checking what it is. You'll get a message in your language." };
    if (!name) {
      return { tone: "warn", title: "Something sounds different",
        detail: "The cause is not clear. Ask a mechanic to inspect the machine when you can." };
    }
    const by = d.rul_days_low != null ? ` Repair within ${span(d.rul_days_low)}.` : "";
    // The sensor's guess, not a verdict: a mechanic confirms it on the machine before anything is bought.
    return { tone: "bad", label: "Check needed", title: `Likely problem: ${name}`,
      detail: `It still runs, but it may get worse. Get a mechanic to check it.${by}` };
  }
  if (state.motorOff && state.phase === "monitoring") {
    return { tone: "learning", label: "Motor off", title: `Motor off since ${offAt}`,
      detail: "Nothing is checked while it is off. The last health is kept and checking starts again when it runs." };
  }
  if (state.alertActive) return { tone: "warn", title: "Unusual vibration", detail: "Checking what it is. You'll get a message in your language." };
  if (state.hot) {
    return { tone: "warn", label: "Running hot", title: "Your motor is running hot",
      detail: `It is at ${state.temperatureC?.toFixed(0)} °C. Check that it is not overloaded and that its cooling vents are not blocked by flour dust.` };
  }
  if (event?.status === "resolved" && job?.job_card) {
    return { tone: "ok", title: "Repaired and running", detail: "The sensor is learning how the repaired machine sounds." };
  }
  if (state.phase !== "monitoring") {  // no sensor or nothing learned yet: we can't say it is fine
    return { tone: "learning", label: "Not watching yet", title: "Not watching this machine yet",
      detail: "Connect the sensor box and let it learn the normal sound. Health shows here after that." };
  }
  return { tone: "ok", title: "Your machine is running normally", detail: "Nothing to do. You'll get a message if anything changes." };
}

const mechanic = (p?: Plan) => p?.plan.actions.find((a): a is Extract<PlanAction, { type: "book_mechanic" }> => a.type === "book_mechanic");

const LABEL: Record<Tone, string> = { ok: "All good", learning: "Learning", warn: "Checking", bad: "Check needed", done: "Visit booked" };
const ICON: Record<Tone, typeof ShieldCheck> = { ok: ShieldCheck, learning: Hourglass, warn: CircleAlert, bad: Wrench, done: CalendarCheck };

export default function OwnerView({ machine, owner, state, onFalseAlarm, onRepaired }: {
  machine: Machine; owner: Owner; state: GatewayState; onFalseAlarm: (threshold: number, raisePct: number) => void; onRepaired: () => void;
}) {
  const { event, messages, error, refresh } = useCloud(machine.id, owner.id);
  const [busy, setBusy] = useState<"approve" | "reject" | "replan" | "false_alarm" | null>(null);
  const [contact, setContact] = useState<MechanicContact | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  const status = ownerStatus(state, event);
  const Icon = ICON[status.tone];
  const plan = event && OPEN.includes(event.status) ? event.plans[0] : undefined;
  const couldNotPlan = messages.find((m) => m.event_id === event?.id && (m.kind === "could_not_plan" || m.kind === "inspection"));
  // The newest plan was rejected, expired or cancelled while the alert is still open: the owner can ask again.
  const ended = plan != null && ["rejected", "expired", "cancelled"].includes(plan.state);
  const learning = state.phase === "baseline";
  const mechId = mechanic(plan)?.mechanic_id;

  // The plan's mechanic: phone, skills and distance, so the owner knows who is coming.
  useEffect(() => {
    if (!event || !mechId) { setContact(undefined); return; }
    let alive = true;
    api.mechanicsToCall(event.id, 10)
      .then((list) => { if (alive) setContact(list.find((m) => m.id === mechId)); })
      .catch(() => { if (alive) setContact(undefined); });
    return () => { alive = false; };
  }, [event?.id, mechId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function replan() {
    if (!plan) return;
    setBusy("replan");
    setNotice(null);
    try {
      await api.replan(plan.id, owner.phone);
      setNotice("Okay, this plan is withdrawn. A new plan is being made; it comes here with the price.");
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  async function decide(decision: "approve" | "reject") {
    if (!plan) return;
    setBusy(decision);
    setNotice(null);
    try {
      const r = await api.decide(plan.id, decision, owner.phone);
      setNotice(r.executed === false ? `Not booked: ${r.reason}.${r.replanning ? " A new plan is being prepared." : ""}` : null);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  // Nobody booked yet: the owner can still say the machine is fine (M1-26), as in the technical view.
  const main = isMainPhone(); // joined phones watch; the main phone approves and changes things
  const canFalseAlarm = main && event != null && OPEN.includes(event.status)
    && !event.plans.some((p) => p.state === "approved" || p.state === "executed");

  async function falseAlarm() {
    if (!event) return;
    setBusy("false_alarm");
    setNotice(null);
    try {
      const r = await api.falseAlarm(event.id, owner.phone);
      if (r.anomaly_threshold != null) onFalseAlarm(r.anomaly_threshold, r.threshold_raise_pct);
      setNotice("Thanks. The alert is closed and this machine's alerts are now a little less sensitive.");
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  // The step the owner has to take now, if any.
  let step: React.ReactNode = null;
  if (plan?.state === "pending") {
    step = (
      <>
        <h2 className="owner-step-title">Say yes or no to this repair</h2>
        <PlanCard plan={plan} owner={owner} busy={busy} onDecide={main ? decide : undefined}
          onVoice={main ? () => void refresh() : undefined} onReplan={main ? replan : undefined} failBy={null} contact={contact} />
        {!main && <p className="muted small">This phone can watch. The owner's main phone says yes or no.</p>}
      </>
    );
  } else if (plan?.state === "executed" && event?.jobs[0]?.status === "scheduled") {
    step = (
      <>
        <h2 className="owner-step-title">Your booking</h2>
        <PlanCard plan={plan} owner={owner} failBy={null} contact={contact} job={event.jobs[0]} />
      </>
    );
  } else if (event && OPEN.includes(event.status) && (couldNotPlan || ended)) {
    // No plan to say yes to: ask the agent again (not for an unclear cause: it plans only known faults),
    // or call a nearby mechanic directly.
    const unclear = couldNotPlan?.kind === "inspection";
    step = (
      <>
        <div className="owner-note"><PhoneCall size={20} />
          <p lang={couldNotPlan?.lang}>{ended && !couldNotPlan ? "The last plan was not used. You can ask for a new one." : couldNotPlan!.text}</p>
        </div>
        <NextSteps eventId={event.id} phone={owner.phone} canRetry={main && !unclear && event.status === "diagnosed"}
          canBook={main && event.status === "diagnosed"} retryLabel={ended ? "Ask for a new plan" : "Find a plan again"}
          onPlanned={() => void refresh()} />
      </>
    );
  } else if (event && OPEN.includes(event.status) && event.diagnosis && !plan) {
    step = (
      <div className="owner-note"><Bot className="spin-slow" size={20} /><p>Finding the part and a mechanic for you. The plan comes with the price, so you can decide.</p></div>
    );
  }

  return (
    <div className="owner-view">
      <motion.section className={`owner-status tone-${status.tone}`} key={status.title}
        initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}>
        <HealthRing health={learning ? null : state.health} size={180} label={learning ? "learned" : "health"}
          learning={learning ? state.baselineProgress : undefined} />
        <div className="owner-status-text">
          <span className="kicker"><Icon size={14} /> {status.label ?? LABEL[status.tone]}</span>
          <h2>{status.title}</h2>
          <p>{status.detail}</p>
          {state.sensorSilent && status.title !== "The sensor has stopped sending" && (
            <p className="owner-offline"><Unplug size={15} /> The sensor has stopped sending readings. Check its clip, cable and battery.</p>
          )}
          {!state.online && (
            <p className="owner-offline"><WifiOff size={15} /> No internet on the phone. Readings are saved and will be sent when it is back.</p>
          )}
        </div>
      </motion.section>

      <ServerNote error={error} />
      {(step || canFalseAlarm || notice) && (
        <section className="owner-step">
          {step}
          {canFalseAlarm && (
            <button className="btn btn-ghost owner-fine" disabled={busy !== null} onClick={falseAlarm}
              title="Close this alert and make this machine's alerts a little less sensitive">
              <BellOff size={15} /> My machine is fine (false alarm)
            </button>
          )}
          {canFalseAlarm && !fixing && (
            <button className="btn btn-ghost owner-fine" disabled={busy !== null} onClick={() => setFixing(true)}
              title="You repaired it yourself: close this alert and write down what was done">
              <Wrench size={15} /> I fixed it myself
            </button>
          )}
          {canFalseAlarm && fixing && event && (
            <FixForm phone={owner.phone} label="Save: I fixed it" onCancel={() => setFixing(false)}
              submit={(b) => api.ownerFixed(event.id, b)}
              onDone={() => { setFixing(false); setNotice("Saved. The alert is closed and the sensor is learning your machine again."); onRepaired(); void refresh(); }} />
          )}
          {notice && <p className="small notice">{notice}</p>}
        </section>
      )}

      {event?.jobs[0]?.job_card && (
        <RatingForm jobId={event.jobs[0].id} mechanic={event.jobs[0].mechanic} rating={event.jobs[0].rating} onRated={() => void refresh()} />
      )}

      <section className="owner-messages">
        <Inbox messages={messages} limit={5} />
      </section>
      <p className="owner-promise muted small">
        <ShieldCheck size={14} /> Nothing is bought or booked without your yes, from your own number. No reply in 48 hours and the plan simply expires.
      </p>
    </div>
  );
}
