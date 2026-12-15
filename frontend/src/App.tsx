import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Activity, ArrowLeftRight, Download, LogOut, Menu, Moon, Sun, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import Dashboard from "./pages/Dashboard";
import Landing from "./pages/Landing";
import MachinePage from "./pages/MachinePage";
import AdminMechanics from "./pages/AdminMechanics";
import { MechanicForgot, MechanicLogin, MechanicSignup, MechanicWelcome } from "./pages/MechanicAuth";
import MechanicJoin from "./pages/MechanicJoin";
import MechanicPage from "./pages/MechanicPage";
import MechanicProfile from "./pages/MechanicProfile";
import RolePicker from "./components/RolePicker";
import { barButtons, mechanicLogout, mechanicRedirect, navItems, PICKER_EVENT, ROLES, roleLabel, roleTarget, setRole, useRole } from "./lib/role";
import { api, isMainPhone, mechanicSession, session } from "./lib/api";
import { useMachine } from "./lib/machine";
import OwnerFleet from "./pages/OwnerFleet";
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
  const role = useRole();
  const navigate = useNavigate();
  const { connect } = useMachine();
  const [picker, setPicker] = useState(false);
  useEffect(() => {
    const open = () => setPicker(true);
    window.addEventListener(PICKER_EVENT, open);
    return () => window.removeEventListener(PICKER_EVENT, open);
  }, []);
  // Owner log out. A member phone signs out fully. The main phone asks whether to unlink too: unlinking needs a new
  // code from support to approve repairs again, so it is a separate, plainly worded choice.
  async function ownerLogout() {
    const s = session.get();
    if (s && !isMainPhone()) {
      if (!window.confirm("Log out? This phone will be signed out of the mill. You will need a new code to join again.")) return;
      try { // a member may not be allowed to remove itself: then it is only signed out here
        const me = (await api.listDevices(s.ownerId)).find((d) => d.current);
        if (me) await api.removeDevice(s.ownerId, me.id);
      } catch { /* signed out on this phone anyway */ }
      session.clear(); connect();
    } else if (s) {
      if (!window.confirm("Log out? Anyone using this phone can open the Owner view again.")) return;
      if (window.confirm("Also unlink this phone from the mill? You will need a new code from SPANDAN support to approve repairs again. OK = unlink, Cancel = just log out.")) {
        session.clear(); connect();
      }
    }
    setRole(null); navigate("/");
  }
  const bar = barButtons(role, onLanding);
  const away = mechanicRedirect(role, location.pathname); // a mechanic never sees the owner's pages
  const linksRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  // Phones: the pages are in a menu behind the ☰ button (laptops show them in the bar).
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => setMenuOpen(false), [location.pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    const onDown = (e: PointerEvent) => !navRef.current?.contains(e.target as Node) && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("pointerdown", onDown); };
  }, [menuOpen]);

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
      <nav ref={navRef} className={`nav ${onLanding && overHero && !menuOpen ? "nav-clear" : ""} ${menuOpen ? "menu-open" : ""}`}>
        <NavLink to="/" className="brand">
          <Activity size={22} /> <span className="brand-text">SPANDAN</span>
        </NavLink>
        <div className="nav-links" id="nav-links" ref={linksRef}>
          {navItems(role).map((n) => <NavLink key={n.to} to={n.to} end={n.to === "/mechanic"}>{n.label}</NavLink>)}
          {role === "mechanic" && (
            <button className="nav-logout" onClick={() => void mechanicLogout().then(() => navigate("/"))}><LogOut size={14} /> Log out</button>
          )}
          {/* owners have no account: the main phone may log out and stay linked, or unlink (asked on click) */}
          {role === "owner" && (
            <button className="nav-logout" title={isMainPhone() ? "Log out. You can also unlink this phone from the mill." : "Sign this phone out of the mill"}
              onClick={() => void ownerLogout()}><LogOut size={14} /> Log out</button>
          )}
          {role === "admin" && (
            <button className="nav-logout" title="Back to the start page" onClick={() => { setRole(null); navigate("/"); }}><LogOut size={14} /> Log out</button>
          )}
        </div>
        <div className="nav-actions">
          {bar.pickRole && ROLES.filter((r) => r.id !== "admin").map((r) => (
            <button key={r.id} className="nav-login" onClick={() => { setRole(r.id); navigate(roleTarget(r.id, { ownerSession: !!session.get(), mechanicSession: !!mechanicSession.get() })); }}>
              {r.id === "owner" ? "Owner" : "Mechanic"}
            </button>
          ))}
          {bar.switchRole && (
            <button className={roleLabel(role) ? "nav-role" : "nav-theme"} onClick={() => setPicker(true)}
              aria-label={roleLabel(role) ? `Account: ${roleLabel(role)}. Switch role` : "Switch role"} title="Switch role">
              <ArrowLeftRight size={15} />{roleLabel(role) && <span>{roleLabel(role)}</span>}
            </button>
          )}
          <button className="nav-theme" onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"} title={theme === "light" ? "Dark mode" : "Light mode"}>
            {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
          </button>
          {canInstall && (
            <button className="nav-install" onClick={() => void install()} title="Install SPANDAN on this device">
              <Download size={14} /> Install app
            </button>
          )}
          <button className="nav-menu" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-controls="nav-links"
            aria-label={menuOpen ? "Close menu" : "Open menu"}>
            {menuOpen ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
      </nav>
      <RolePicker open={picker} onClose={() => setPicker(false)} />
      {/* pages swing in from depth and tip away on the way out */}
      <div className="page-turn">
        <AnimatePresence mode="wait" initial={false} onExitComplete={() => window.scrollTo(0, 0)}>
          <motion.div key={location.pathname}
            initial={reduce ? { opacity: 0 } : { opacity: 0, rotateX: -10, y: 70, z: -160 }}
            animate={{ opacity: 1, rotateX: 0, y: 0, z: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, rotateX: 8, y: -40, z: -120 }}
            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}>
            {away ? <Navigate to={away} replace /> : <Routes location={location}>
              <Route path="/" element={<Landing />} />
              <Route path="/setup" element={<Setup />} />
              <Route path="/machine" element={<MachinePage />} />
              <Route path="/signals" element={<Signals />} />
              <Route path="/messages" element={<Messages />} />
              <Route path="/fleet" element={role === "owner" ? <OwnerFleet /> : <Dashboard />} />
              <Route path="/mechanic/demo" element={<MechanicPage demo />} />
              <Route path="/mechanic" element={<MechanicPage />} />
              <Route path="/mechanic/join" element={<MechanicJoin />} />
              <Route path="/mechanic/welcome" element={<MechanicWelcome />} />
              <Route path="/mechanic/signup" element={<MechanicSignup />} />
              <Route path="/mechanic/login" element={<MechanicLogin />} />
              <Route path="/mechanic/forgot" element={<MechanicForgot />} />
              <Route path="/mechanic/profile" element={<MechanicProfile />} />
              <Route path="/admin/mechanics" element={<AdminMechanics />} />
              {/* old addresses keep working (and keep ?view=owner) */}
              <Route path="/monitor" element={<Navigate to={{ pathname: "/machine", search: location.search }} replace />} />
              <Route path="/dashboard" element={<Navigate to="/fleet" replace />} />
              <Route path="*" element={<Landing />} />
            </Routes>}
          </motion.div>
        </AnimatePresence>
      </div>
    </>
  );
}
