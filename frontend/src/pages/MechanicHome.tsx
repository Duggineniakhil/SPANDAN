/** A signed-in mechanic's home: availability, month stats and their jobs (new, confirmed, finished). */
import { Check, ClipboardCheck, IndianRupee, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import JobCardForm, { ACTUAL_FAULTS } from "../components/JobCardForm";
import ServerNote from "../components/ServerNote";
import { Stars } from "../components/Stars";
import { api, ApiError, mechanicSession, type MechanicJob, type MechanicMe } from "../lib/api";
import { setRole, TAG_LABEL } from "../lib/role";
import { acceptedText, FaultCheck, JobBody, JobOutcome } from "./MechanicPage";

const POLL_MS = 5000;

export default function MechanicHome() {
  const nav = useNavigate();
  const [me, setMe] = useState<MechanicMe | null>(mechanicSession.get()?.mechanic ?? null);
  const [jobs, setJobs] = useState<MechanicJob[] | null>(null);
  const [error, setError] = useState<string | null>(null); // the poll: server not reachable
  const [jobErr, setJobErr] = useState<Record<string, string>>({}); // per job: shown under its buttons until the next action on it
  const [busy, setBusy] = useState<string | null>(null);
  const [declining, setDeclining] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const refresh = useCallback(async () => {
    try {
      const m = await api.mechanicMe();
      setMe(m);
      setJobs(await api.mechanicJobs(m.id, "mech"));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { // signed out or suspended: back to log in
        const suspended = e.status === 403 && String(e.detail ?? "").includes("suspended");
        mechanicSession.clear(); setRole(null);
        nav("/mechanic/login", { state: suspended ? { notice: "Your account is suspended. Call SPANDAN support." } : null }); return;
      }
      setError((e as Error).message);
    }
  }, [nav]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setJobErr(({ [id]: _gone, ...rest }) => rest);
    try { await fn(); setDeclining(null); setReason(""); await refresh(); }
    catch (e) { setJobErr((m) => ({ ...m, [id]: (e as Error).message })); }
    finally { setBusy(null); }
  }
  async function toggle() {
    if (!me) return;
    setMe({ ...me, available: !me.available });
    try { setMe(await api.updateMechanic(me.id, { available: !me.available })); }
    catch (e) { setMe(me); setJobErr((m) => ({ ...m, available: (e as Error).message })); }
  }

  if (!me) return <div className="page"><ServerNote error={error} />{!error && <div className="loader" />}</div>;
  const all = jobs ?? [];
  const fresh = all.filter((j) => j.status === "scheduled" && !j.accepted_at);
  const confirmed = all.filter((j) => j.status === "scheduled" && j.accepted_at);
  const finished = all.filter((j) => j.status !== "scheduled");

  return (
    <div className="page mechanic-page">
      <header className="monitor-head">
        <div>
          <span className="kicker">Mechanic</span>
          <h1>Hello, {me.name}</h1>
          <Stars value={me.rating_avg} count={me.rating_count} />
        </div>
        <button className={`avail ${me.available ? "on" : ""}`} role="switch" aria-checked={me.available} onClick={() => void toggle()}>
          <i /> {me.available ? "Available for jobs" : "Not available"}
        </button>
      </header>

      <dl className="mech-stats">
        <div><dt>Jobs done</dt><dd>{me.jobs_done}</dd></div>
        <div><dt>Earned this month</dt><dd><IndianRupee size={16} />{me.earned_inr_month.toLocaleString("en-IN")}</dd></div>
      </dl>

      {jobErr.available && <p className="small notice" role="alert">{jobErr.available}</p>}
      <ServerNote error={error} />
      {jobs === null ? (!error && <div className="loader" />) : (
        <>
          <section className="mech-section">
            <h2 className="messages-date">New jobs</h2>
            {fresh.length === 0 ? (
              <div className="card messages-empty"><Wrench size={22} /><p>No new jobs. When an owner approves a repair with you in it, it shows here.</p></div>
            ) : (
              <ul className="mech-jobs">
                {fresh.map((j) => (
                  <li key={j.id} className="mech-job">
                    <JobBody job={j} />
                    {declining === j.id ? (
                      <div className="decline-box">
                        <label className="muted small">Why? (optional)
                          <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. out of town that day" />
                        </label>
                        <div className="plan-buttons">
                          <button className="btn btn-primary" disabled={busy !== null} onClick={() => void run(j.id, () => api.declineJob(me.id, j.id, reason.trim() || undefined))}>
                            <X size={16} /> Yes, decline this job
                          </button>
                          <button className="btn btn-ghost" onClick={() => setDeclining(null)}>Keep it</button>
                        </div>
                      </div>
                    ) : (
                      <div className="plan-buttons mech-actions">
                        <button className="btn btn-primary" disabled={busy !== null} onClick={() => void run(j.id, () => api.acceptJob(me.id, j.id, "mech"))}><Check size={16} /> Accept</button>
                        <button className="btn btn-ghost" disabled={busy !== null} onClick={() => setDeclining(j.id)}><X size={16} /> Decline</button>
                      </div>
                    )}
                    {jobErr[j.id] && <p className="small notice" role="alert">{jobErr[j.id]}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {confirmed.length > 0 && (
            <section className="mech-section">
              <h2 className="messages-date">Confirmed</h2>
              <ul className="mech-jobs">
                {confirmed.map((j) => (
                  <li key={j.id} className="mech-job accepted">
                    <JobBody job={j} />
                    <p className="mech-accepted"><Check size={15} /> {acceptedText(j)}</p>
                    {j.part_status === "on_hold"
                      ? <FaultCheck job={j} mechanicId={me.id} as="mech" onDone={() => void refresh()} />
                      : <JobCardForm job={j} predicted={j.predicted_fault ?? undefined} defaultPart={j.part?.part_code} phone={me.phone} as="mech" onDone={() => void refresh()} />}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {finished.length > 0 && (
            <section className="mech-section">
              <h2 className="messages-date">Finished</h2>
              <ul className="mech-jobs">
                {finished.map((j) => (
                  <li key={j.id} className="mech-job done">
                    <JobBody job={j} />
                    <JobOutcome job={j} />
                    {j.job_card && (
                      <p className="mech-accepted"><ClipboardCheck size={15} /> Job card filed: {ACTUAL_FAULTS.find((f) => f.id === j.job_card!.actual_fault)?.label ?? j.job_card.actual_fault}</p>
                    )}
                    {j.rating ? (
                      <div className="mech-rating">
                        <Stars value={j.rating.stars} />
                        {j.rating.tags.length > 0 && <ul className="rating-tags">{j.rating.tags.map((t) => <li key={t}>{TAG_LABEL[t] ?? t}</li>)}</ul>}
                        {j.rating.note && <p className="small">“{j.rating.note}”</p>}
                      </div>
                    ) : j.status === "done" && <p className="muted small">The owner has not rated this job yet.</p>}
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
