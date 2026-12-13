import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Activity, Download, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import Dashboard from "./pages/Dashboard";
import Landing from "./pages/Landing";
import MachinePage from "./pages/MachinePage";
import MechanicPage from "./pages/MechanicPage";
import Messages from "./pages/Messages";
import Setup from "./pages/Setup";
import Signals from "./pages/Signals";
import { setTheme, useTheme } from "./lib/theme";
import { useInstall } from "./pwa";

export default function App() {
  const location = useLocation();
  const onLanding = location.pathname === "/";
  const reduce = useReducedMotion();
  const { canInstall, install } = useInstall();
  const [overHero, setOverHero] = useState(true);
  const theme = useTheme();
  const linksRef = useRef<HTMLDivElement>(null);

  // On a phone the links scroll sideways: bring the current page's link into view.
  useEffect(() => {
    const strip = linksRef.current;
    const active = strip?.querySelector<HTMLElement>("a.active");
    if (!strip || !active) return;
    const a = active.getBoundingClientRect(), st = strip.getBoundingClientRect();
    const left = strip.scrollLeft + (a.left - st.left) - (st.width - a.width) / 2;
    strip.scrollTo({ left: Math.max(0, left), behavior: reduce ? "auto" : "smooth" });
  }, [location.pathname, reduce]);

  useEffect(() => {
    const onScroll = () => setOverHero(window.scrollY < window.innerHeight * 0.85);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <>
      <nav className={`nav ${onLanding && overHero ? "nav-clear" : ""}`}>
        <NavLink to="/" className="brand">
          <Activity size={22} /> <span className="brand-text">SPANDAN</span>
        </NavLink>
        <div className="nav-links" ref={linksRef}>
          <NavLink to="/setup">Setup</NavLink>
          <NavLink to="/machine">Machine</NavLink>
          <NavLink to="/signals">Signals</NavLink>
          <NavLink to="/messages">Messages</NavLink>
          <NavLink to="/fleet">Fleet</NavLink>
          <NavLink to="/mechanic">Mechanic</NavLink>
        </div>
        <div className="nav-actions">
          <button className="nav-theme" onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"} title={theme === "light" ? "Dark mode" : "Light mode"}>
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          {canInstall && (
            <button className="nav-install" onClick={() => void install()} title="Install SPANDAN on this device">
              <Download size={14} /> Install app
            </button>
          )}
        </div>
      </nav>
      {/* pages swing in from depth and tip away on the way out */}
      <div className="page-turn">
        <AnimatePresence mode="wait" initial={false} onExitComplete={() => window.scrollTo(0, 0)}>
          <motion.div key={location.pathname}
            initial={reduce ? { opacity: 0 } : { opacity: 0, rotateX: -10, y: 70, z: -160 }}
            animate={{ opacity: 1, rotateX: 0, y: 0, z: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, rotateX: 8, y: -40, z: -120 }}
            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}>
            <Routes location={location}>
              <Route path="/" element={<Landing />} />
              <Route path="/setup" element={<Setup />} />
              <Route path="/machine" element={<MachinePage />} />
              <Route path="/signals" element={<Signals />} />
              <Route path="/messages" element={<Messages />} />
              <Route path="/fleet" element={<Dashboard />} />
              <Route path="/mechanic" element={<MechanicPage />} />
              {/* old addresses keep working (and keep ?view=owner) */}
              <Route path="/monitor" element={<Navigate to={{ pathname: "/machine", search: location.search }} replace />} />
              <Route path="/dashboard" element={<Navigate to="/fleet" replace />} />
              <Route path="*" element={<Landing />} />
            </Routes>
          </motion.div>
        </AnimatePresence>
      </div>
    </>
  );
}
