/**
 * Who is using this browser: a mill owner, a mechanic or SPANDAN support. One role at a time, remembered in
 * localStorage. Sessions (owner device token, mechanic token) are stored separately in api.ts.
 */
import { useSyncExternalStore } from "react";
import { ApiError, api, isMainPhone, mechanicSession, session, RATING_TAGS, type RatingTag } from "./api";

export type Role = "owner" | "mechanic" | "admin";
export const ROLE_KEY = "spandan.role";
const CHANGED = "spandan:role";

export const ROLES: { id: Role; title: string; text: string }[] = [
  { id: "owner", title: "Mill owner", text: "Watch your machine and approve repairs" },
  { id: "mechanic", title: "Mechanic", text: "See your jobs and file job cards" },
  { id: "admin", title: "SPANDAN support", text: "Every machine, mechanics and codes" },
];

export function getRole(): Role | null {
  const v = localStorage.getItem(ROLE_KEY);
  return v === "owner" || v === "mechanic" || v === "admin" ? v : null;
}
export function setRole(role: Role | null) {
  if (role) localStorage.setItem(ROLE_KEY, role); else localStorage.removeItem(ROLE_KEY);
  window.dispatchEvent(new Event(CHANGED));
}
/** The current role, re-read whenever it changes. */
export function useRole(): Role | null {
  return useSyncExternalStore(
    (cb) => { window.addEventListener(CHANGED, cb); return () => window.removeEventListener(CHANGED, cb); },
    getRole,
  );
}

/** Any page can ask the top bar to open the picker (the picker itself lives in App). */
export const PICKER_EVENT = "spandan:picker";
export const openRolePicker = () => window.dispatchEvent(new Event(PICKER_EVENT));

/** Where each choice in the "Continue as" picker leads. */
export function roleTarget(role: Role, has: { ownerSession: boolean; mechanicSession: boolean }): string {
  if (role === "owner") return has.ownerSession ? "/machine" : "/setup"; // /setup also offers "join with a code"
  if (role === "mechanic") return has.mechanicSession ? "/mechanic" : "/mechanic/welcome";
  return "/fleet";
}

/** Pages a mechanic never sees. */
const OWNER_PAGES = ["/setup", "/machine", "/signals", "/messages", "/fleet", "/monitor", "/dashboard", "/admin"];
export const isOwnerPage = (path: string) => OWNER_PAGES.some((p) => path === p || path.startsWith(`${p}/`));
/** A mechanic who opens an owner page is sent to their own page. */
export const mechanicRedirect = (role: Role | null, path: string) => {
  if (role === "mechanic") return isOwnerPage(path) ? "/mechanic" : null;
  if (role === "owner") return isSupportPage(path) ? "/machine" : null; // fleet, mechanics list, the demo mechanic
  return null;
};
/** Support-only pages: every machine, the mechanics list and the demo mechanic (sandbox, admin token). */
const isSupportPage = (path: string) =>
  path === "/mechanic" || path === "/mechanic/demo" || path === "/dashboard" || path === "/admin" || path.startsWith("/admin/");

/** Account type shown on the switch button; null = no role picked yet. */
export const roleLabel = (role: Role | null): string | null =>
  role === "owner" ? "Owner" : role === "mechanic" ? "Mechanic" : role === "admin" ? "Admin" : null;

export interface NavItem { to: string; label: string }
export function navItems(role: Role | null): NavItem[] {
  if (role === "mechanic") return [{ to: "/mechanic", label: "My jobs" }, { to: "/mechanic/profile", label: "Profile" }];
  if (role === "owner") {
    return [{ to: "/setup", label: "Setup" }, { to: "/machine", label: "Machine" }, { to: "/signals", label: "Signals" },
      { to: "/messages", label: "Messages" }, { to: "/fleet", label: "Fleet" }];  // Fleet: all of this owner's machines
  }
  if (role === "admin") return [{ to: "/fleet", label: "Fleet" }, { to: "/admin/mechanics", label: "Mechanics" }, { to: "/setup", label: "Setup" }];
  return [];  // no role yet: the bar offers Owner / Mechanic instead
}
/** Top bar: Owner and Mechanic buttons until a role is chosen; the ⇄ switch (also offers support) always. */
export const barButtons = (role: Role | null, _onLanding?: boolean) => ({ pickRole: role === null, switchRole: true });

/** Sign the mechanic out: tell the server (best effort), forget the token and the role. */
export async function mechanicLogout() {
  try { await api.mechanicLogout(); } catch { /* the token is dropped here anyway */ }
  mechanicSession.clear();
  setRole(null);
}

// ---------- forms ----------
export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** What the mechanic reads after a failed sign-in. */
export function loginMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return "Something went wrong. Try again.";
  if (e.status === 401) return "Wrong email or password";
  if (e.status === 423) return e.message.startsWith("Request failed") ? "Too many wrong tries. Wait a few minutes and try again." : e.message;
  if (e.status === 403) return "This account is suspended. Call SPANDAN support.";
  return e.message;
}

export interface SignupForm {
  name: string; phone: string; password: string; email: string; area: string;
  located: boolean; radius: number; skills: string[]; rate: number; days: number[]; from: string; to: string;
}
export const PHONE_RE = /^\+?[0-9]{10,13}$/;
/** Inline errors, by field. Empty object = good to send. */
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function validateSignup(f: SignupForm): Partial<Record<keyof SignupForm, string>> {
  const e: Partial<Record<keyof SignupForm, string>> = {};
  if (f.name.trim().length < 2) e.name = "Enter your name";
  if (!PHONE_RE.test(f.phone.replace(/[\s-]/g, ""))) e.phone = "Enter a 10-digit mobile number";
  if (f.password.length < 8) e.password = "At least 8 characters";
  if (!EMAIL_RE.test(f.email.trim())) e.email = "Enter a valid email";
  if (!f.area.trim()) e.area = "Enter your shop's area or town";
  if (!f.located) e.located = "Set your shop's location";
  if (f.skills.length === 0) e.skills = "Pick at least one skill";
  if (!(f.rate >= 100)) e.rate = "Visit charge is at least ₹100";
  if (f.days.length === 0) e.days = "Pick at least one working day";
  if (f.to <= f.from) e.to = "Closing time must be after opening time";
  return e;
}

export function validateReset(code: string, password: string): string | null {
  if (!/^[0-9]{6}$/.test(code.trim())) return "Enter the 6-digit code";
  if (password.length < 8) return "New password must be at least 8 characters";
  return null;
}

/** Owner's rating: 1 to 5 stars, known tags only. Returns the first problem, or null. */
export function validateRating(stars: number, tags: string[], note: string): string | null {
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return "Tap the stars to rate (1 to 5)";
  if (tags.some((t) => !(RATING_TAGS as readonly string[]).includes(t))) return "Unknown tag";
  if (note.length > 500) return "Keep the note under 500 characters";
  return null;
}
/** Only the owner's main phone may rate; joined phones read it. */
export const canRate = (isMain: boolean, rated: boolean) => isMain && !rated;

export const TAG_LABEL: Record<RatingTag, string> = {
  on_time: "On time", fair_price: "Fair price", explained_well: "Explained well", clean_work: "Clean work",
  late: "Late", overcharged: "Overcharged",
};

/** Owner log out. A member phone signs out fully. The main phone asks whether to unlink too: unlinking needs a new
 *  code from support to approve repairs again, so it is a separate, plainly worded choice. False = cancelled. */
export async function logOutOwner(connect: () => void): Promise<boolean> {
  const s = session.get();
  const signOut = async () => {
    if (!s) return;
    try { await api.signOutThisPhone(s.ownerId); } catch { /* signed out on this phone anyway */ }
    session.clear(); connect();
  };
  if (s && !isMainPhone()) {
    if (!window.confirm("Log out? This phone will be signed out of the mill. You will need a new code to join again.")) return false;
    await signOut();
  } else if (s) {
    if (!window.confirm("Log out? Anyone using this phone can open the Owner view again.")) return false;
    if (window.confirm("Also unlink this phone from the mill? You will need a new code from SPANDAN support to approve repairs again. OK = unlink, Cancel = just log out.")) await signOut();
  }
  return true;
}
