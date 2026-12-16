/** Support sign-in: opens when the server refuses an admin request (a hosted build has no proxy that adds the
 *  admin token). Owners sign up without it (POST /signup). The key is checked against an admin-only route and kept in this tab only. Native <dialog>. */
import { KeyRound, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, supportSession } from "../lib/api";

export default function SupportSignIn({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) { setKey(""); setError(null); setDone(false); d.showModal(); }
    if (!open && d.open) d.close();
  }, [open]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const k = key.trim();
    if (!k) { setError("Enter the support key."); return; }
    setBusy(true);
    setError(null);
    try {
      if (await api.checkSupportKey(k)) { supportSession.set(k); setDone(true); }
      else setError("That key is not right.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="role-dialog" aria-labelledby="support-title" onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="role-sheet">
        <div className="role-head">
          <h2 id="support-title">Support sign-in</h2>
          <button className="role-x" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {done ? (
          <>
            <p className="muted">Signed in for this tab. Try that again.</p>
            <button className="btn btn-primary wide" onClick={onClose}>OK</button>
          </>
        ) : (
          <form className="form" onSubmit={submit} noValidate>
            <p className="muted small">The support pages (Fleet, Mechanics) need the SPANDAN support key. Owners never need it.</p>
            <label className={error ? "has-error" : ""}>
              Support key
              <input type="password" value={key} autoComplete="current-password" autoFocus onChange={(e) => setKey(e.target.value)} />
              {error && <span className="field-error" role="alert">{error}</span>}
            </label>
            <button className="btn btn-primary wide" disabled={busy}>
              {busy ? <Loader2 size={16} className="spin" /> : <KeyRound size={16} />} Sign in
            </button>
          </form>
        )}
      </div>
    </dialog>
  );
}
