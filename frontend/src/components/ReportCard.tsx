/** The owner's report (run-hours, power cuts, health, alerts, repairs, money saved) and where it goes:
 *  always in the app; on Telegram (free) once connected; by email when an address is given. */
import { ChevronDown, Mail, Send } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type ReportPeriod, type ReportSettings, isMainPhone } from "../lib/api";

const PERIODS: { id: ReportPeriod; label: string }[] = [
  { id: "daily", label: "Daily" }, { id: "weekly", label: "Weekly" }, { id: "monthly", label: "Monthly" },
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ReportCard({ ownerId }: { ownerId: string }) {
  const [period, setPeriod] = useState<ReportPeriod>("weekly");
  // Folded by default (it is long); the choice is remembered on this browser.
  const [open, setOpen] = useState(() => localStorage.getItem("spandan.reportOpen") === "1");
  const toggle = () => setOpen((o) => { localStorage.setItem("spandan.reportOpen", o ? "0" : "1"); return !o; });
  const [text, setText] = useState<string | null>(null);
  const [settings, setSettings] = useState<ReportSettings | null>(null);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadSettings = useCallback(() => api.reportSettings(ownerId)
    .then((s) => { setSettings(s); setEmail(s.email ?? ""); })
    .catch(() => setError("Couldn't load report settings.")), [ownerId]);

  useEffect(() => { void loadSettings(); }, [loadSettings]);
  useEffect(() => {
    let alive = true;
    setText(null);
    api.ownerReport(ownerId, period, true)
      .then((r) => { if (alive) setText(r.text); })
      .catch(() => { if (alive) setText(""); });
    return () => { alive = false; };
  }, [ownerId, period]);

  async function run(work: () => Promise<string>) {
    setBusy(true); setError(null); setNote(null);
    try { setNote(await work()); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const sendNow = () => run(async () => {
    const r = await api.sendReport(ownerId, period);
    const sent = r.channels.map((c) => c === "app" ? "this app" : c === "email" ? `email (${settings?.email ?? ""})` : "Telegram");
    const why = Object.entries(r.skipped ?? {}).map(([c, reason]) => `${c === "email" ? "Email" : "Telegram"}: ${reason}`);
    return `Sent to ${sent.join(", ")}.${why.length ? ` Not sent — ${why.join("; ")}.` : ""}`;
  });
  // Where "Send it to me now" will go, so the owner knows before pressing it.
  const goesTo = ["this app",
    ...(settings?.telegram_linked && settings.telegram_enabled ? ["Telegram"] : []),
    ...(settings?.email && settings.email_enabled ? [`email (${settings.email})`] : [])];

  const saveSettings = (patch: Partial<Pick<ReportSettings, "email" | "report_frequency">>) => run(async () => {
    if (patch.email && !EMAIL.test(patch.email)) throw new Error("That email address doesn't look right.");
    setSettings(await api.saveReportSettings(ownerId, patch));
    return "Saved.";
  });

  const connectTelegram = () => run(async () => {
    const link = await api.telegramLink(ownerId);
    window.open(link.url, "_blank", "noopener");
    return "Telegram is open: press Start in the SPANDAN bot. Then reports and alerts come there too.";
  });

  const disconnectTelegram = () => run(async () => {
    await api.telegramUnlink(ownerId);
    await loadSettings();
    return "Telegram disconnected.";
  });

  return (
    <section className="card report-card" aria-label="Machine report">
      <div className="card-head">
        <h2>
          <button className="fold-btn" aria-expanded={open} aria-controls="report-body" onClick={toggle}>
            Report <ChevronDown size={18} className={open ? "fold-open" : ""} />
          </button>
        </h2>
        {open && <div className="view-switch" role="tablist" aria-label="Report period">
          {PERIODS.map((p) => (
            <button key={p.id} role="tab" aria-selected={period === p.id} className={period === p.id ? "active" : ""}
              onClick={() => setPeriod(p.id)}>{p.label}</button>
          ))}
        </div>}
      </div>
      {!open && <p className="muted small">Run-hours, power cuts, health, alerts, repairs and money saved. Send it now or set it to come by itself.</p>}
      {open && <div id="report-body">

      <p className="muted small">So far this {period === "daily" ? "day" : period === "weekly" ? "week" : "month"}, in your language:</p>
      <pre className="report-text">{text === null ? "Loading…" : text || "No data for this period yet."}</pre>

      {isMainPhone() && <div className="report-actions">
        <button className="btn" disabled={busy} onClick={sendNow}><Send size={15} /> Send it to me now</button>
        <span className="muted small">Goes to: {goesTo.join(" · ")}{settings && !settings.email ? ". Add an email below to get it by email too." : ""}</span>
      </div>}

      {settings && isMainPhone() && (
        <div className="report-settings">
          <label>
            <span>Send automatically</span>
            <select value={settings.report_frequency} disabled={busy}
              onChange={(e) => void saveSettings({ report_frequency: e.target.value as ReportSettings["report_frequency"] })}>
              <option value="off">Never</option>
              <option value="daily">Every morning</option>
              <option value="weekly">Every Monday</option>
              <option value="monthly">On the 1st of each month</option>
            </select>
          </label>

          <div className="report-channel">
            <span>Telegram (free)</span>
            {!settings.telegram_enabled ? <span className="muted small">Not set up on the server yet.</span>
              : settings.telegram_linked ? (
                <><b>Connected</b> <button className="btn btn-ghost" disabled={busy} onClick={disconnectTelegram}>Disconnect</button></>
              ) : <button className="btn btn-ghost" disabled={busy} onClick={connectTelegram}>Connect Telegram</button>}
          </div>

          <form className="report-channel" onSubmit={(e) => { e.preventDefault(); void saveSettings({ email: email.trim() || null }); }}>
            <label htmlFor="report-email"><Mail size={14} /> Email</label>
            <input id="report-email" type="email" value={email} placeholder="name@example.com" disabled={busy}
              onChange={(e) => setEmail(e.target.value)} />
            <button className="btn btn-ghost" disabled={busy || email.trim() === (settings.email ?? "")}>Save</button>
            {!settings.email_enabled && <span className="muted small">Email isn't set up on the server yet.</span>}
          </form>
        </div>
      )}
      </div>}

      {note && <p className="small notice">{note}</p>}
      {error && <p className="small error">{error}</p>}
    </section>
  );
}
