/** "Continue as" picker: a bottom sheet on phones, a centred dialog on laptops. Native <dialog>: focus stays inside, Esc closes. */
import { Briefcase, Headset, Wrench, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { mechanicSession, session } from "../lib/api";
import { ROLES, roleTarget, setRole, useRole, type Role } from "../lib/role";

const ICON: Record<Role, typeof Wrench> = { owner: Briefcase, mechanic: Wrench, admin: Headset };

export default function RolePicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const nav = useNavigate();
  const current = useRole();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  function choose(role: Role) {
    setRole(role);
    onClose();
    nav(roleTarget(role, { ownerSession: !!session.get(), mechanicSession: !!mechanicSession.get() }));
  }

  return (
    <dialog ref={ref} className="role-dialog" aria-labelledby="role-title" onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="role-sheet">
        <div className="role-head">
          <h2 id="role-title">Continue as</h2>
          <button className="role-x" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <ul>
          {ROLES.map((r) => {
            const Icon = ICON[r.id];
            return (
              <li key={r.id}>
                <button className={`role-opt ${current === r.id ? "on" : ""}`} onClick={() => choose(r.id)}>
                  <Icon size={20} /><span><b>{r.title}</b><small>{r.text}</small></span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </dialog>
  );
}
