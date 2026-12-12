/** What the owner needs to hear first, in plain words (from main's owner view; tested in ownerStatus.test.ts). */
import type { EventDetail, Plan, PlanAction } from "./api";
import { FAULT_NAMES, OPEN_STATUSES as OPEN, span, when } from "./cloud";
import { BASELINE_WINDOWS, type GatewayState } from "./gateway";

export type Tone = "ok" | "learning" | "warn" | "bad" | "done";
export interface Status { tone: Tone; title: string; detail: string; label?: string }

/** What the owner needs to hear first, from the phone's state and the cloud's open alert. */
export function ownerStatus(state: GatewayState, event: EventDetail | null): Status {
  // No readings: we can't say the machine is fine. An open repair still comes first (below).
  const silent: Status = { tone: "warn", label: "No readings", title: "The sensor has stopped sending",
    detail: "No readings for 5 minutes, so we can't check your machine. Check that the sensor is clipped on and its cable or battery is fine." };
  if (state.sensorSilent && !(event && OPEN.includes(event.status))) return silent;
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
      const confirmed = job?.accepted_at ? `${who} has confirmed and comes` : `${who} comes`;
      return { tone: "done", title: "Repair booked", detail: `${confirmed} on ${when(job?.start ?? mechanic(plan)?.start ?? "")}. You pay at pickup; nothing else to do.` };
    }
    if (!d) return { tone: "warn", title: "Unusual vibration", detail: "Checking what it is. You'll get a message in your language." };
    if (!name) {
      return { tone: "warn", title: "Something sounds different",
        detail: "The cause is not clear. Ask a mechanic to inspect the machine when you can." };
    }
    const by = d.rul_days_low != null ? ` Repair within ${span(d.rul_days_low)}.` : "";
    return { tone: "bad", title: `Your machine needs a repair: ${name}`, detail: `It still runs, but it will get worse.${by}` };
  }
  if (state.alertActive) return { tone: "warn", title: "Unusual vibration", detail: "Checking what it is. You'll get a message in your language." };
  if (event?.status === "resolved" && job?.job_card) {
    return { tone: "ok", title: "Repaired and running", detail: "The sensor is learning how the repaired machine sounds." };
  }
  return { tone: "ok", title: "Your machine is running normally", detail: "Nothing to do. You'll get a message if anything changes." };
}

const mechanic = (p?: Plan) => p?.plan.actions.find((a): a is Extract<PlanAction, { type: "book_mechanic" }> => a.type === "book_mechanic");

