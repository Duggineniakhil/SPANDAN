/**
 * Demo mechanic screen (support only, admin token; real mechanics use their own login): pick a mechanic, see the jobs SPANDAN booked for them, accept,
 * then file the job card after the repair. Uses the admin token like the dashboard; the job card is still
 * checked against the mechanic's number on the server.
 */
import { AnimatePresence, motion } from "framer-motion";
import { CalendarClock, Check, ClipboardCheck, IndianRupee, MapPin, Package, Search, UserPlus, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import JobCardForm, { ACTUAL_FAULTS } from "../components/JobCardForm";
import { FAULT_NAMES, when } from "../components/RepairPanel";
import { api, type ActualFault, type MechanicInfo, type MechanicJob, type Who } from "../lib/api";
import { Navigate } from "react-router-dom";
import { mechanicSession } from "../lib/api";
import { useRole } from "../lib/role";
import MechanicHome from "./MechanicHome";
import ServerNote from "../components/ServerNote";

const POLL_MS = 4000;
const PICK_KEY = "spandan.mechanic";
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
export const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });

/** A mechanic signed in here sees their own jobs; otherwise (support, demo) the sandbox picker below. */
/** `demo`: "Demo: skip login" from the mechanic welcome page opens the sandbox mechanics (no account needed). */
export default function MechanicPage({ demo = false }: { demo?: boolean }) {
  const role = useRole();
  if (demo) return <Sandbox />;
  if (role === "mechanic") return mechanicSession.get() ? <MechanicHome /> : <Navigate to="/mechanic/welcome" replace />;
  return <Sandbox />;
}

function Sandbox() {
  const [mechanics, setMechanics] = useState<MechanicInfo[]>([]);
  const [pick, setPick] = useState<string | null>(() => localStorage.getItem(PICK_KEY));
  const [jobs, setJobs] = useState<MechanicJob[] | null>(null);
  const [error, setError] = useState<string | null>(null); // the poll: server not reachable
  const [jobErr, setJobErr] = useState<Record<string, string>>({}); // per job, until the next action on it
  const [busy, setBusy] = useState<string | null>(null);

  const me = mechanics.find((m) => m.id === pick) ?? null;

  const refresh = useCallback(async () => {
    try {
      const ms = await api.mechanics();
      setMechanics(ms);
      // no choice yet (or it vanished after a sandbox reset): the mechanic with the most open jobs
      let id = pick && ms.some((m) => m.id === pick) ? pick : null;
      if (!id && ms.length) id = [...ms].sort((a, b) => b.open_jobs - a.open_jobs)[0].id;
      if (id !== pick) setPick(id);
      setJobs(id ? await api.mechanicJobs(id) : []);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [pick]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => { if (pick) localStorage.setItem(PICK_KEY, pick); }, [pick]);

  async function decline(job: MechanicJob) {
    if (!me || !window.confirm(`Decline this job for ${me.name}? The owner is told and gets a new plan with another mechanic.`)) return;
    setBusy(job.id);
    setJobErr(({ [job.id]: _gone, ...rest }) => rest);
    try {
      await api.declineJob(me.id, job.id, "Declined on the demo mechanic page", "admin");
      await refresh();
    } catch (e) {
      setJobErr((m) => ({ ...m, [job.id]: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  }

  async function accept(job: MechanicJob) {
    if (!me) return;
    setBusy(job.id);
    setJobErr(({ [job.id]: _gone, ...rest }) => rest);
    try {
      await api.acceptJob(me.id, job.id);
      await refresh();
    } catch (e) {
      setJobErr((m) => ({ ...m, [job.id]: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  }

  const open = (jobs ?? []).filter((j) => j.status === "scheduled");
  const done = (jobs ?? []).filter((j) => j.status !== "scheduled");

  return (
    <div className="page mechanic-page">
      <header className="monitor-head">
        <div>
          <span className="kicker">Demo mechanic · no login · pick a mechanic below</span>
          <h1>{me ? `Hello, ${me.name}` : "Mechanic jobs"}</h1>
          <p className="muted small">Jobs SPANDAN booked after the owner said yes. Accept, do the repair, then file the job card.</p>
          <Link to="/mechanic/join" className="join-link"><UserPlus size={17} strokeWidth={2.2} /> New mechanic? See how to join SPANDAN</Link>
        </div>
        <div className="mech-picker" role="tablist" aria-label="Mechanic">
          {mechanics.map((m) => (
            <button key={m.id} role="tab" aria-selected={m.id === pick} className={m.id === pick ? "active" : ""}
              onClick={() => { if (m.id !== pick) { setPick(m.id); setJobs(null); } }}>
              <b>{m.name}</b>
              <span>{m.skills.slice(0, 3).join(" · ")}</span>
              {m.open_jobs > 0 && <em>{m.open_jobs} open</em>}
            </button>
          ))}
        </div>
      </header>

      <ServerNote error={error} />
      {jobs === null ? (!error && <div className="loader" />) : (
        <>
          <section className="mech-section">
            <h2 className="messages-date">Open jobs</h2>
            {open.length === 0 ? (
              <div className="card messages-empty"><Wrench size={22} /><p>No open jobs. When an owner approves a repair plan with you in it, the job appears here.</p></div>
            ) : (
              <ul className="mech-jobs">
                <AnimatePresence initial={false}>
                  {open.map((j) => (
                    <motion.li key={j.id} className={`mech-job ${j.accepted_at ? "accepted" : ""}`} layout
                      initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
                      <JobBody job={j} />
                      {j.accepted_at ? (
                        <>
                          <p className="mech-accepted"><Check size={15} /> {acceptedText(j)}</p>
                          {me && j.part_status === "on_hold" && (
                            <FaultCheck job={j} mechanicId={me.id} onDone={() => void refresh()} />
                          )}
                          {me && j.part_status !== "on_hold" && (
                            <JobCardForm job={j} predicted={j.predicted_fault ?? undefined} defaultPart={j.part?.part_code}
                              phone={me.phone} as="admin" onDone={() => void refresh()} />
                          )}
                        </>
                      ) : (
                        <>
                          {j.reply_by && <p className="muted small">Answer by <b>{when(j.reply_by)}</b>. No answer means you can't come, and the job goes to another mechanic.</p>}
                          <div className="setup-actions">
                            <button className="btn btn-primary mech-accept" disabled={busy !== null} onClick={() => void accept(j)}>
                              <Check size={16} /> Accept job
                            </button>
                            <button className="btn btn-ghost" disabled={busy !== null} onClick={() => void decline(j)}>
                              <X size={16} /> Decline
                            </button>
                          </div>
                        </>
                      )}
                      {jobErr[j.id] && <p className="small notice" role="alert">{jobErr[j.id]}</p>}
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            )}
          </section>

          {done.length > 0 && (
            <section className="mech-section">
              <h2 className="messages-date">Finished</h2>
              <ul className="mech-jobs">
                {done.map((j) => (
                  <li key={j.id} className="mech-job done">
                    <JobBody job={j} />
                    <JobOutcome job={j} />
                    {j.job_card && (
                      <p className="mech-accepted"><ClipboardCheck size={15} /> Job card filed: {ACTUAL_FAULTS.find((f) => f.id === j.job_card!.actual_fault)?.label ?? j.job_card.actual_fault}
                        {j.job_card.parts_replaced.length > 0 && <> · replaced {j.job_card.parts_replaced.join(", ")}</>}</p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** Why a finished job ended, the same words on the demo page and the mechanic's own page. */
/** Who accepted a booked job: the mechanic on their own login, or support on the demo page. */
export const acceptedText = (job: MechanicJob) =>
  `${job.answered_by === "support" ? "Accepted from the demo page" : "Accepted by the mechanic"} at ${time(job.accepted_at!)}. The owner can see it.`;

export function JobOutcome({ job }: { job: MechanicJob }) {
  if (job.status === "declined") {
    const how = job.answered_by === "support" ? "Declined from the demo page" : job.answered_by === "no_reply" ? "No answer in time, so counted as declined" : "Declined by the mechanic";
    return <p className="mech-declined"><X size={15} /> {how}. The owner gets a new plan with another mechanic.</p>;
  }
  if (job.status === "no_show") return <p className="mech-declined"><X size={15} /> The owner says the mechanic did not come.</p>;
  if (job.status === "cancelled") return <p className="mech-declined"><X size={15} /> Cancelled by the owner.</p>;
  return null;
}

export function JobBody({ job }: { job: MechanicJob }) {
  const fault = job.fault_code ? FAULT_NAMES[job.fault_code] ?? job.fault_code : "Inspection";
  return (
    <>
      <div className="mech-job-head">
        <div>
          <span className="kicker">{fault}</span>
          <h3>{job.machine.name}</h3>
          <p className="muted small">{job.owner_name} · phone ••••{job.owner_phone_last4} · speaks {job.owner_language.toUpperCase()}</p>
        </div>
        {job.rate_inr != null && <div className="mech-pay"><IndianRupee size={14} />{job.rate_inr.toLocaleString("en-IN")}<span>your pay</span></div>}
      </div>
      <ul className="mech-facts">
        <li><CalendarClock size={15} /><span><b>{when(job.start)}</b> – {time(job.end)} · machine stopped</span></li>
        {job.part && job.status === "declined" ? (
          <li><Package size={15} /><span>Part {job.part.part_code} was not ordered</span></li>
        ) : job.part && job.part_status === "cancelled" ? (
          <li><Package size={15} /><span>Part {job.part.part_code} not ordered: you found {(FAULT_NAMES[job.checked_fault ?? ""] ?? job.checked_fault ?? "another problem").toLowerCase()}</span></li>
        ) : job.part && job.part_status === "on_hold" ? (
          <li><Package size={15} /><span>Part <b>{job.part.qty} × {job.part.part_code}</b> from <b>{job.part.dealer}</b> ({inr(job.part.price_inr)}) is ordered only after you check the machine and confirm the fault</span></li>
        ) : job.part ? (
          <li><Package size={15} /><span>Collect <b>{job.part.qty} × {job.part.part_code}</b>{job.part.description ? ` (${job.part.description})` : ""} from <b>{job.part.dealer}</b>; the owner pays {inr(job.part.price_inr)} at pickup</span></li>
        ) : (
          <li><Package size={15} /><span>No part needed: adjustment only</span></li>
        )}
        <li><MapPin size={15} /><span>Motor {job.machine.motor_rpm ?? "?"} RPM · bearing {job.machine.bearing_model ?? "?"}</span></li>
        {job.evidence && <li><Wrench size={15} /><span className="muted">Why: {job.evidence}</span></li>}
      </ul>
    </>
  );
}


/** Before any part is bought: the mechanic checks the machine and confirms the sensor's guess, or says what it is. */
export function FaultCheck({ job, mechanicId, as, onDone }: { job: MechanicJob; mechanicId: string; as?: Who; onDone: () => void }) {
  const [other, setOther] = useState(false);
  const [found, setFound] = useState<ActualFault | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guess = job.fault_code ? FAULT_NAMES[job.fault_code] ?? job.fault_code : "the predicted fault";

  async function send(confirmed: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api.inspectJob(mechanicId, job.id, confirmed ? { confirmed } : { confirmed, actual_fault: found as ActualFault }, as);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fault-check">
      <p><Search size={15} /> Check the machine first. Is it <b>{guess.toLowerCase()}</b>?</p>
      {!other ? (
        <div className="plan-buttons">
          <button className="btn btn-primary" disabled={busy} onClick={() => void send(true)}>
            <Check size={15} /> Fault confirmed: order {job.part?.part_code ?? "the part"}
          </button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => setOther(true)}><X size={15} /> Different problem</button>
        </div>
      ) : (
        <div className="plan-buttons">
          <select value={found} onChange={(e) => setFound(e.target.value as ActualFault)} aria-label="What you found">
            <option value="" disabled>What did you find?</option>
            {ACTUAL_FAULTS.filter((f) => f.id !== job.fault_code).map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
          <button className="btn btn-primary" disabled={busy || !found} onClick={() => void send(false)}>Save: don't order the part</button>
          <button className="btn btn-ghost" disabled={busy} onClick={() => setOther(false)}>Back</button>
        </div>
      )}
      {error && <p className="small notice">{error}</p>}
    </div>
  );
}
