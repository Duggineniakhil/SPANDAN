/** App frame: side rail (desktop) or top bar + bottom tabs (phone), the sensor-silent alert and the demo drawer. */
import { Activity, Download, Gauge, LayoutGrid, MessageSquare, Moon, Plus, SlidersHorizontal, Sun, Unplug, Wrench } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import DemoDrawer, { demoSummary } from "./DemoDrawer";
import { useMachine } from "../lib/machine";
import { setTheme, useTheme } from "../lib/theme";
import { useInstall } from "../pwa";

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

/** Light / dark switch; remembered on this device. */
export function ThemeToggle({ label = false }: { label?: boolean }) {
  const dark = useTheme() === "dark";
  return (
    <button className="btn btn-quiet theme-toggle" onClick={() => setTheme(dark ? "light" : "dark")}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} title={dark ? "Light mode" : "Dark mode"}>
      {dark ? <Sun size={18} /> : <Moon size={18} />}{label && (dark ? " Light mode" : " Dark mode")}
    </button>
  );
}

function useNav() {
  const { state, cloud } = useMachine();
  const waiting = cloud.event?.plans.some((p) => p.state === "pending");
  const items: { to: string; label: string; icon: ReactNode; badge?: boolean; tab?: boolean }[] = [
    { to: "/machine", label: "My machine", icon: <Gauge size={20} />, badge: !!(state?.alertActive || waiting || state?.sensorSilent), tab: true },
    { to: "/messages", label: "Messages", icon: <MessageSquare size={20} />, tab: true },
    { to: "/signals", label: "Signals", icon: <Activity size={20} />, tab: true },
    { to: "/fleet", label: "Fleet", icon: <LayoutGrid size={20} />, tab: true },
    { to: "/mechanic", label: "Mechanic", icon: <Wrench size={20} /> },
  ];
  return items;
}

export default function Shell() {
  const { machine, paired, state, gw } = useMachine();
  const [demo, setDemo] = useState(false);
  const closeDemo = useCallback(() => setDemo(false), []);
  const { canInstall, install } = useInstall();
  const items = useNav();
  const { pathname } = useLocation();
  const reduce = useReducedMotion();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]); // each page starts at its top
  const summary = state ? demoSummary(state) : "";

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
          {canInstall && <button className="btn btn-quiet" onClick={() => void install()}><Download size={16} /> Install the app</button>}
          <ThemeToggle label />
          <Link to="/setup" className="btn btn-quiet"><Plus size={16} /> {paired ? "Set up another machine" : "Set up a machine"}</Link>
        </div>
      </aside>

      <header className="topbar">
        <Brand />
        <div className="topbar-actions">
          <ThemeToggle />
          <NavLink to="/mechanic" className="btn btn-quiet" aria-label="Mechanic screen"><Wrench size={18} /></NavLink>
          {paired && gw && <button className="btn btn-quiet" onClick={() => setDemo(true)}><SlidersHorizontal size={18} /> Demo</button>}
        </div>
      </header>

      <main className="main" id="main">
        {state?.sensorSilent && (
          <div className="silent-banner" role="alert">
            <Unplug size={22} aria-hidden />
            <div>
              <b>The sensor has stopped sending readings</b>
              <span className="muted"> since {new Date(state.silentSince ?? Date.now()).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false })}. Health and alerts are paused. Check the sensor clip, cable and power.</span>
            </div>
          </div>
        )}
        {/* each page rises in gently; no motion when the user asks for less */}
        <motion.div key={pathname} initial={reduce ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}>
          <Outlet />
        </motion.div>
      </main>

      <nav className="tabbar" aria-label="Main">
        {items.filter((i) => i.tab).map((i) => (
          <NavLink key={i.to} to={i.to}>
            {i.icon}
            {i.label}
            {i.badge ? <span className="nav-badge" aria-label="needs attention">!</span> : null}
          </NavLink>
        ))}
      </nav>

      {paired && state && gw && (
        <button className="btn btn-dark demo-fab hide-on-phone" onClick={() => setDemo(true)} aria-haspopup="dialog">
          <SlidersHorizontal size={18} /> Demo controls{summary && <span className="demo-fab-state">{summary}</span>}
        </button>
      )}
      {gw && state && <DemoDrawer open={demo} gw={gw} state={state} onClose={closeDemo} />}
    </div>
  );
}
