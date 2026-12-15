/** Daily run-hours and power cuts, from the minute log the sensor keeps on itself (also while the phone is away). */
import { useEffect, useState } from "react";
import { api, type PowerCut, type RunDay, type RunHours } from "../lib/api";

const POLL_MS = 60_000;
const IST = "Asia/Kolkata";

const hm = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} m`);
const clock = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: IST, hour: "2-digit", minute: "2-digit" }) : "?";
const dayName = (date: string, i: number) =>
  i === 0 ? "Today" : i === 1 ? "Yesterday"
    : new Date(`${date}T00:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: IST, weekday: "short", day: "numeric" });

function cutText(c: PowerCut) {
  const span = `${clock(c.from)}–${clock(c.to)}`;
  return c.minutes === null ? `${span} (time not fully known)` : `${span} · ${hm(c.minutes)}`;
}

export default function RunHoursCard({ machineId }: { machineId: string }) {
  const [data, setData] = useState<RunHours | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => api.runHours(machineId, 7)
      .then((d) => { if (alive) { setData(d); setError(false); } })
      .catch(() => { if (alive) setError(true); });
    void load();
    const t = setInterval(load, POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, [machineId]);

  const days = data?.days ?? [];
  const logged = days.some((d) => d.logged_minutes > 0);
  const today = days[0];
  const week = days.reduce((n, d) => n + d.run_minutes, 0);

  return (
    <section className="card run-card" aria-label="Run hours and power cuts">
      <div className="card-head">
        <h2>Run hours</h2>
        {logged && <span className="run-week"><b>{hm(week)}</b> this week</span>}
      </div>
      {error && !data ? <p className="muted">Couldn't load the run log. It will try again in a minute.</p>
        : !logged ? <p className="muted">No log yet. Pair the Bluetooth sensor: it records every minute, even when this phone is away, and sends the log when it reconnects.</p>
        : (
          <>
            <div className="run-today">
              <p><strong>{hm(today.run_minutes)}</strong> ran today
                {today.power_cuts.length > 0 && <span className="run-cut-count"> · {today.power_cuts.length} power cut{today.power_cuts.length > 1 ? "s" : ""}</span>}
              </p>
              <Strip day={today} big now={new Date()} />
              <div className="run-hours-axis" aria-hidden><span>12 am</span><span>6 am</span><span>12 pm</span><span>6 pm</span><span>12 am</span></div>
              {today.power_cuts.length > 0 && (
                <ul className="run-cuts">{today.power_cuts.map((c, i) => <li key={i}>Power off {cutText(c)}</li>)}</ul>
              )}
            </div>
            <ol className="run-days">
              {days.slice(1).map((d, i) => (
                <li key={d.date}>
                  <span className="run-day">{dayName(d.date, i + 1)}</span>
                  <Strip day={d} />
                  <span className="run-val">{d.logged_minutes ? (d.run_minutes ? hm(d.run_minutes) : "off") : "no log"}</span>
                </li>
              ))}
            </ol>
            <p className="run-legend small muted" aria-hidden>
              <i className="lg-run" /> running <i className="lg-stop" /> stopped <i className="lg-cut" /> power cut <i className="lg-none" /> no log
            </p>
            {data!.undated_power_cuts > 0 && (
              <p className="muted small">{data!.undated_power_cuts} more power cut{data!.undated_power_cuts > 1 ? "s" : ""} happened while the phone was away; their time isn't known.</p>
            )}
          </>
        )}
    </section>
  );
}

/** One day, midnight to midnight: when the motor ran (15-minute steps), and power cuts on top. */
function Strip({ day, big = false, now }: { day: RunDay; big?: boolean; now?: Date }) {
  const tl = day.timeline ?? "-".repeat(96);
  const pos = (iso: string | null) => {
    if (!iso) return null;
    const t = new Date(iso).toLocaleTimeString("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit" }).split(":");
    return ((Number(t[0]) * 60 + Number(t[1])) / 1440) * 100;
  };
  const nowPct = now ? pos(now.toISOString()) : null;
  return (
    <div className={`run-strip${big ? " big" : ""}`} role="img"
      aria-label={`${day.date}: ran ${hm(day.run_minutes)}, ${day.power_cuts.length} power cut(s)`}>
      {[...tl].map((c, i) => <span key={i} className={c === "R" ? "r" : c === "S" ? "s" : "n"} />)}
      {day.power_cuts.map((c, i) => {
        const a = pos(c.from), b = pos(c.to);
        if (a === null && b === null) return null;
        const left = a ?? b!, right = b !== null && b >= left ? b : left + 0.7;
        return <em key={i} className="cut" style={{ left: `${left}%`, width: `${Math.max(0.7, right - left)}%` }} />;
      })}
      {nowPct !== null && <b className="now" style={{ left: `${nowPct}%` }} />}
    </div>
  );
}
