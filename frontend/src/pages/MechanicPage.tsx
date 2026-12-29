/**
 * Mechanic screen (sandbox, no sign-up yet): pick a mechanic, see the jobs SPANDAN booked for them, accept,
 * then file the job card after the repair. Uses the admin token like the dashboard; the job card is still
 * checked against the mechanic's number on the server.
 */
import { AnimatePresence, motion } from "framer-motion";
import { CalendarClock, Check, ClipboardCheck, IndianRupee, MapPin, Package, Wrench } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import JobCardForm from "../components/JobCardForm";
import { faultName, when } from "../lib/cloud";
import { api, type MechanicInfo, type MechanicJob } from "../lib/api";
import { intlLocale, t as tr, useT, type MsgKey } from "../lib/i18n";
import ServerNote from "../components/ServerNote";

const POLL_MS = 4000;
const PICK_KEY = "spandan.mechanic";
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const time = (iso: string) => new Date(iso).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit", hour12: false });

export default function MechanicPage() {
  const { t } = useT();
  const [mechanics, setMechanics] = useState<MechanicInfo[]>([]);
  const [pick, setPick] = useState<string | null>(() => localStorage.getItem(PICK_KEY));
  const [jobs, setJobs] = useState<MechanicJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  async function accept(job: MechanicJob) {
    if (!me) return;
    setBusy(job.id);
    try {
      await api.acceptJob(me.id, job.id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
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
          <span className="kicker">{t("mech.kicker")}</span>
          <h1>{me ? t("mech.hello", { name: me.name }) : t("mech.title")}</h1>
          <p className="muted small">{t("mech.subtitle")}</p>
        </div>
        <div className="mech-picker" role="tablist" aria-label={t("mech.pickerAria")}>
          {mechanics.map((m) => (
            <button key={m.id} role="tab" aria-selected={m.id === pick} className={m.id === pick ? "active" : ""}
              onClick={() => { if (m.id !== pick) { setPick(m.id); setJobs(null); } }}>
              <b>{m.name}</b>
              <span>{m.skills.slice(0, 3).join(" · ")}</span>
              {m.open_jobs > 0 && <em>{t("mech.openCount", { n: m.open_jobs })}</em>}
            </button>
          ))}
        </div>
      </header>

      <ServerNote error={error} />
      {jobs === null ? (!error && <div className="loader" />) : (
        <>
          <section className="mech-section">
            <h2 className="messages-date">{t("mech.openJobs")}</h2>
            {open.length === 0 ? (
              <div className="card messages-empty"><Wrench size={22} /><p>{t("mech.noOpenJobs")}</p></div>
            ) : (
              <ul className="mech-jobs">
                <AnimatePresence initial={false}>
                  {open.map((j) => (
                    <motion.li key={j.id} className={`mech-job ${j.accepted_at ? "accepted" : ""}`} layout
                      initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
                      <JobBody job={j} />
                      {j.accepted_at ? (
                        <>
                          <p className="mech-accepted"><Check size={15} /> {t("mech.acceptedAt", { time: time(j.accepted_at) })}</p>
                          {me && (
                            <JobCardForm job={j} predicted={j.predicted_fault ?? undefined} defaultPart={j.part?.part_code}
                              phone={me.phone} admin onDone={() => void refresh()} />
                          )}
                        </>
                      ) : (
                        <button className="btn btn-primary mech-accept" disabled={busy !== null} onClick={() => void accept(j)}>
                          <Check size={16} /> {t("mech.acceptJob")}
                        </button>
                      )}
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ul>
            )}
          </section>

          {done.length > 0 && (
            <section className="mech-section">
              <h2 className="messages-date">{t("mech.finished")}</h2>
              <ul className="mech-jobs">
                {done.map((j) => (
                  <li key={j.id} className="mech-job done">
                    <JobBody job={j} />
                    {j.job_card && (
                      <p className="mech-accepted"><ClipboardCheck size={15} /> {t("mech.jobCardFiled", { fault: tr(`jobCard.fault_${j.job_card.actual_fault}` as MsgKey) })}
                        {j.job_card.parts_replaced.length > 0 && t("mech.replaced", { parts: j.job_card.parts_replaced.join(", ") })}</p>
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

function JobBody({ job }: { job: MechanicJob }) {
  const { t } = useT();
  const fault = job.fault_code ? faultName(job.fault_code) : t("mech.inspection");
  return (
    <>
      <div className="mech-job-head">
        <div>
          <span className="kicker">{fault}</span>
          <h3>{job.machine.name}</h3>
          <p className="muted small">{t("mech.speaks", { owner: job.owner_name, last4: job.owner_phone_last4, lang: job.owner_language.toUpperCase() })}</p>
        </div>
        {job.rate_inr != null && <div className="mech-pay"><IndianRupee size={14} />{job.rate_inr.toLocaleString("en-IN")}<span>{t("mech.yourPay")}</span></div>}
      </div>
      <ul className="mech-facts">
        <li><CalendarClock size={15} /><span><b>{when(job.start)}</b>{t("mech.machineStopped", { end: time(job.end) })}</span></li>
        {job.part ? (
          <li><Package size={15} /><span>{t("mech.collectPart")}<b>{job.part.qty} × {job.part.part_code}</b>{job.part.description ? ` (${job.part.description})` : ""}{t("mech.fromDealer")}<b>{job.part.dealer}</b>{t("mech.ownerPays", { price: inr(job.part.price_inr) })}</span></li>
        ) : (
          <li><Package size={15} /><span>{t("mech.noPartNeeded")}</span></li>
        )}
        <li><MapPin size={15} /><span>{t("mech.motorSpec", { rpm: job.machine.motor_rpm ?? "?", bearing: job.machine.bearing_model ?? "?" })}</span></li>
        {job.evidence && <li><Wrench size={15} /><span className="muted">{t("mech.why", { evidence: job.evidence })}</span></li>}
      </ul>
    </>
  );
}
