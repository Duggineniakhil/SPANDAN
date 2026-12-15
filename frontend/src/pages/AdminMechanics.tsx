/** Support: every mechanic account. Suspend, restore, remove, and make a one-time password reset code. Admin token. */
import { ArrowLeft, KeyRound, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import ServerNote from "../components/ServerNote";
import { Stars } from "../components/Stars";
import { api, type MechanicInfo } from "../lib/api";

const BADGE = { active: "Active", new: "New", suspended: "Suspended" } as const;

/** Case-insensitive match on name, email or phone. */
export const matchMechanic = (m: MechanicInfo, q: string) => {
  const s = q.trim().toLowerCase();
  return !s || [m.name, m.email ?? "", m.phone].some((v) => v.toLowerCase().includes(s));
};

export default function AdminMechanics() {
  const [list, setList] = useState<MechanicInfo[] | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [code, setCode] = useState<{ id: string; code: string; expires_at: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => api.mechanics().then((l) => { setList(l); setError(null); }).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    try { await fn(); setConfirm(null); await load(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }
  const shown = useMemo(() => (list ?? []).filter((m) => matchMechanic(m, q)), [list, q]);

  return (
    <main className="page">
      <header className="monitor-head">
        <div><span className="kicker">Support</span><h1>Mechanics</h1></div>
        <Link to="/fleet" className="btn btn-ghost"><ArrowLeft size={16} /> Fleet</Link>
      </header>
      <label className="admin-search"><Search size={16} />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email or phone" aria-label="Search mechanics" />
      </label>
      <ServerNote error={error} />
      {list === null ? (!error && <div className="loader" />) : shown.length === 0 ? <p className="muted">No mechanics found.</p> : (
        <ul className="admin-mechs">
          {shown.map((m) => {
            const status = m.status ?? "active";
            return (
              <li key={m.id} className="card">
                <div className="admin-mech-head">
                  <div>
                    <b>{m.name}</b> {m.sandbox && <span className="muted small">(demo)</span>}
                    <p className="muted small">{m.email ?? "no email"} · {m.phone}</p>
                  </div>
                  <span className={`badge status-${status}`}>{BADGE[status]}</span>
                </div>
                <p className="small"><Stars value={m.rating_avg ?? null} count={m.rating_count} /> · {m.jobs_done ?? 0} jobs done · {m.skills.join(", ")}</p>
                {code?.id === m.id && (
                  <div className="pair-code">
                    <span className="muted small">Reset code (shown once, valid until {new Date(code.expires_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}). Read it to the mechanic.</span>
                    <strong>{code.code}</strong>
                  </div>
                )}
                {confirm === m.id ? (
                  <div className="plan-buttons">
                    <span className="small">Remove {m.name} for good?</span>
                    <button className="btn btn-primary" disabled={busy !== null} onClick={() => void act(m.id, () => api.removeMechanic(m.id))}>Yes, remove</button>
                    <button className="btn btn-ghost" onClick={() => setConfirm(null)}>Cancel</button>
                  </div>
                ) : (
                  <div className="plan-buttons">
                    {status === "suspended"
                      ? <button className="btn btn-ghost" disabled={busy !== null} onClick={() => void act(m.id, () => api.restoreMechanic(m.id))}>Restore</button>
                      : <button className="btn btn-ghost" disabled={busy !== null} onClick={() => void act(m.id, () => api.suspendMechanic(m.id))}>Suspend</button>}
                    <button className="btn btn-ghost" disabled={busy !== null} onClick={() => void act(m.id, async () => setCode({ id: m.id, ...(await api.mechanicResetCode(m.id)) }))}><KeyRound size={15} /> Make reset code</button>
                    <button className="btn btn-ghost" onClick={() => setConfirm(m.id)}>Remove</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
