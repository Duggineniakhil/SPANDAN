/** Daily run-hours and power-offs, from the minute log the sensor keeps on itself (also while the phone is away). */
import { useEffect, useState } from "react";
import { api, type RunDay, type RunHours } from "../lib/api";

const POLL_MS = 60_000;
const IST = "Asia/Kolkata";

const hm = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} m`);
const spoken = (min: number) => { const h = Math.floor(min / 60), m = min % 60; return [h && `${h} hour${h > 1 ? "s" : ""}`, m && `${m} minute${m > 1 ? "s" : ""}`].filter(Boolean).join(" ") || "0 minutes"; };
const weekday = (date: string, style: "long" | "short") =>
  new Date(`${date}T00:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: IST, weekday: style });
const times = (n: number) => `${n} time${n > 1 ? "s" : ""}`;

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
  const longest = Math.max(1, ...days.map((d) => d.run_minutes));
  const cutMin = today ? today.power_cuts.reduce((n, c) => n + (c.minutes ?? 0), 0) : 0;

  return (
    <section className="card run-card" aria-label="Run hours">
      <div className="card-head"><h2>Run hours</h2></div>
      {error && !data ? <p className="muted">Couldn't load the run log. It will try again in a minute.</p>
        : !logged ? <p className="muted">No log yet. Pair the Bluetooth sensor: it records every minute, even when this phone is away, and sends the log when it reconnects.</p>
        : (
          <>
            <p className="run-big"><small>Today</small>{today.run_minutes ? hm(today.run_minutes) : today.logged_minutes ? "Off" : "No log"}</p>
            {today.power_cuts.length > 0 && (
              <p className="run-facts">Powered off {times(today.power_cuts.length)}{cutMin > 0 && ` (${hm(cutMin)})`}</p>
            )}
            <div className="run-week-head"><span>This week</span><b>{hm(week)}</b></div>
            <ol className="run-days">
              {[...days].reverse().map((d) => <Row key={d.date} d={d} today={d === today} longest={longest} />)}
            </ol>
            <p className="run-scale small muted">Longest bar = {hm(longest)}, the busiest day this week.</p>
            {data!.undated_power_cuts > 0 && (
              <p className="muted small">The mill was also powered off {times(data!.undated_power_cuts)} while the phone was away; the time is not known.</p>
            )}
          </>
        )}
    </section>
  );
}

function Row({ d, today, longest }: { d: RunDay; today: boolean; longest: number }) {
  const name = weekday(d.date, "long");
  const val = d.logged_minutes ? (d.run_minutes ? hm(d.run_minutes) : "off") : "no log";
  const cuts = d.power_cuts.length;
  return (
    <li className={today ? "today" : undefined}>
      <span className="run-day">{today ? "Today" : weekday(d.date, "short")}</span>
      <div className="run-bar" role="img" aria-label={`${name} ${d.logged_minutes ? spoken(d.run_minutes) : "no log"}`}>
        <i style={{ width: `${(d.run_minutes / longest) * 100}%` }} />
      </div>
      <span className="run-val">{val}</span>
      {cuts > 0 && <span className="run-note">powered off {times(cuts)}</span>}
    </li>
  );
}
