/** Past repair plans for this owner (server: GET /owners/{id}/plans), newest first. */
import { useEffect, useState } from "react";
import { api, type Plan } from "../lib/api";
import { FAULT_NAMES } from "./RepairPanel";

const STATE: Record<Plan["state"], string> = {
  draft: "Being made", pending: "Waiting for your yes", approved: "Approved", executed: "Booked",
  rejected: "You said no", expired: "No answer in 48 h", cancelled: "Cancelled",
};
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

export default function PlanHistory({ ownerId }: { ownerId: string }) {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  useEffect(() => { api.ownerPlans(ownerId).then(setPlans).catch(() => setPlans([])); }, [ownerId]);
  if (!plans?.length) return null; // no plan yet: nothing to show
  return (
    <section className="card plan-history" aria-label="Past repair plans">
      <div className="card-head"><h2>Past repair plans</h2><span className="muted small">last {plans.length}</span></div>
      <ul className="maint-list">
        {plans.slice(0, 8).map((p) => (
          <li key={p.id}>
            <span className="maint-date">{day(p.created_at)}</span>
            <span className={`plan-state ${p.state}`}>{STATE[p.state] ?? p.state}</span>
            <span className="maint-what"><b>{FAULT_NAMES[p.plan.fault.fault] ?? p.plan.fault.fault}</b> (likely)</span>
            <span className="maint-cost">₹{p.total_cost_inr.toLocaleString("en-IN")}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
