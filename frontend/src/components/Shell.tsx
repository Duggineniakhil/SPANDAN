/** App frame: side rail (desktop) or top bar + bottom tabs (phone), and the demo controls drawer. */
import { Activity, Gauge, LayoutGrid, MessageSquare, Plus, SlidersHorizontal } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import DemoDrawer from "./DemoDrawer";
import { useMachine } from "../lib/machine";

export function Brand() {
  return (
    <Link to="/" className="brand" aria-label="SPANDAN home">
      <span className="brand-mark" aria-hidden>
        <svg width="18" height="18" viewBox="0 0 18 18"><path d="M1 9h3l2-5 3 10 2-7 1.5 2H17" fill="none" stroke="#C08A2E" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </span>
      SPANDAN
    </Link>
  );
}

function useNav() {
  const { state, cloud } = useMachine();
  const waiting = cloud.event?.plans.some((p) => p.state === "pending") ? 1 : 0;
  const alert = state?.alertActive || waiting ? 1 : 0;
  const items: { to: string; label: string; icon: ReactNode; badge?: number }[] = [
    { to: "/machine", label: "My machine", icon: <Gauge size={20} />, badge: alert },
    { to: "/messages", label: "Messages", icon: <MessageSquare size={20} /> },
    { to: "/signals", label: "Signals", icon: <Activity size={20} /> },
    { to: "/fleet", label: "Fleet", icon: <LayoutGrid size={20} /> },
  ];
  return items;
}

export default function Shell() {
  const { machine, paired, state } = useMachine();
  const [demo, setDemo] = useState(false);
  const items = useNav();
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]); // each page starts at its top
  return (
    <div className="shell">
      <aside className="rail">
        <Brand />
        <nav className="nav" aria-label="Main">
          {items.map((i) => (
            <NavLink key={i.to} to={i.to}>
              {i.icon} {i.label}
              {i.badge ? <span className="nav-badge" aria-label="needs attention">!</span> : null}
            </NavLink>
          ))}
        </nav>
        <div className="rail-foot">
          {machine && (
            <div className="machine-chip">
              <b>{machine.name}</b>
              <span className="muted">{machine.motor_rpm} rpm, bearing {machine.bearing_model}</span>
            </div>
          )}
          <Link to="/setup" className="btn btn-quiet"><Plus size={16} /> {paired ? "Set up another machine" : "Set up a machine"}</Link>
        </div>
      </aside>

      <header className="topbar">
        <Brand />
        {paired && <button className="btn btn-quiet" onClick={() => setDemo(true)}><SlidersHorizontal size={18} /> Demo</button>}
      </header>

      <main className="main" id="main">
        <Outlet />
      </main>

      <nav className="tabbar" aria-label="Main">
        {items.map((i) => (
          <NavLink key={i.to} to={i.to}>
            {i.icon}
            {i.label}
            {i.badge ? <span className="nav-badge" aria-label="needs attention">!</span> : null}
          </NavLink>
        ))}
      </nav>

      {paired && state && (
        <button className="btn btn-dark demo-fab hide-on-phone" onClick={() => setDemo(true)} aria-haspopup="dialog">
          <SlidersHorizontal size={18} /> Demo controls
        </button>
      )}
      {demo && <DemoDrawer onClose={() => setDemo(false)} />}
    </div>
  );
}
