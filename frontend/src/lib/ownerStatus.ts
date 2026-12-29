/** What the owner needs to hear first, in plain words (from main's owner view; tested in ownerStatus.test.ts). */
import type { EventDetail, Plan, PlanAction } from "./api";
import { faultName, OPEN_STATUSES as OPEN, span, when } from "./cloud";
import { BASELINE_WINDOWS, type GatewayState } from "./gateway";
import { t } from "./i18n";

export type Tone = "ok" | "learning" | "warn" | "bad" | "done";
export interface Status { tone: Tone; title: string; detail: string; label?: string }

/** What the owner needs to hear first, from the phone's state and the cloud's open alert. */
export function ownerStatus(state: GatewayState, event: EventDetail | null): Status {
  // No readings: we can't say the machine is fine. An open repair still comes first (below).
  const silent: Status = { tone: "warn", label: t("status.silentLabel"), title: t("status.silentTitle"), detail: t("status.silentDetail") };
  if (state.sensorSilent && !(event && OPEN.includes(event.status))) return silent;
  if (state.phase === "baseline") {
    const n = Math.round(state.baselineProgress * BASELINE_WINDOWS);
    return { tone: "learning", title: t("status.learningTitle"), detail: t("status.learningDetail", { n, total: BASELINE_WINDOWS }) };
  }
  const plan = event?.plans[0];
  const job = event?.jobs[0];
  if (event && OPEN.includes(event.status)) {
    const fault = event.diagnosis?.faults[0]?.fault;
    const name = fault && fault !== "unknown" ? faultName(fault).toLowerCase() : null;
    const d = event.diagnosis;
    if (job?.status === "scheduled" || plan?.state === "executed") {
      const who = job?.mechanic ?? t("status.theMechanic");
      const prefix = job?.accepted_at ? t("status.bookedConfirmed", { who }) : t("status.bookedComes", { who });
      return { tone: "done", title: t("status.bookedTitle"), detail: t("status.bookedDetail", { prefix, when: when(job?.start ?? mechanic(plan)?.start ?? "") }) };
    }
    if (!d) return { tone: "warn", title: t("status.unusualTitle"), detail: t("status.unusualDetail") };
    if (!name) {
      return { tone: "warn", title: t("status.unclearTitle"), detail: t("status.unclearDetail") };
    }
    const by = d.rul_days_low != null ? t("status.needRepairBy", { span: span(d.rul_days_low) }) : "";
    return { tone: "bad", title: t("status.needRepairTitle", { fault: name }), detail: t("status.needRepairDetail", { by }) };
  }
  if (state.alertActive) return { tone: "warn", title: t("status.unusualTitle"), detail: t("status.unusualDetail") };
  if (event?.status === "resolved" && job?.job_card) {
    return { tone: "ok", title: t("status.repairedTitle"), detail: t("status.repairedDetail") };
  }
  return { tone: "ok", title: t("status.okTitle"), detail: t("status.okDetail") };
}

const mechanic = (p?: Plan) => p?.plan.actions.find((a): a is Extract<PlanAction, { type: "book_mechanic" }> => a.type === "book_mechanic");

