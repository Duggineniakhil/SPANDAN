/**
 * Millstone palette and the light / dark theme.
 * The palette is for code that can't read CSS variables (canvas, charts, three.js). Keep it in step with the
 * :root and [data-theme="dark"] tokens in styles.css. `C`, `STATUS_COLOR`, `AXIS` and `TOOLTIP` read the
 * current theme on every access, and ThemeRoot (main.tsx) re-renders the app when the theme changes.
 */
import { useEffect, useState, type ReactNode } from "react";

const LIGHT = {
  stone: "#E8EAED",
  paper: "#F7F8FA",
  line: "#D3D7DE",
  ink: "#1B2240",
  ink2: "#4B5272",
  ink3: "#7A8099",
  wheat: "#C08A2E",
  ok: "#2E7D57",
  watch: "#A9690F",
  bad: "#B23A2E",
};
type Palette = { [K in keyof typeof LIGHT]: string };
const DARK: Palette = {
  stone: "#0F1222",
  paper: "#171B30",
  line: "#262B45",
  ink: "#E9EBF3",
  ink2: "#B4B9CD",
  ink3: "#868BA5",
  wheat: "#DBA94E",
  ok: "#55B98B",
  watch: "#D9A043",
  bad: "#E5705F",
};

// ---------- theme ----------

export type Theme = "light" | "dark";
const KEY = "spandan.theme";
const media = () => (typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null);

export function savedTheme(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

/** The saved pick, else the device setting. index.html applies it before the first paint. */
export const currentTheme = (): Theme => savedTheme() ?? (media()?.matches ? "dark" : "light");
const isDark = () => typeof document !== "undefined" && document.documentElement.dataset.theme === "dark";

export function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "dark" ? "#0F1222" : "#E8EAED");
  window.dispatchEvent(new CustomEvent("spandan-theme", { detail: t }));
}

export function setTheme(t: Theme) {
  try { localStorage.setItem(KEY, t); } catch { /* private mode: still switch for this visit */ }
  // a soft cross-fade where the browser supports it
  const doc = document as Document & { startViewTransition?: (cb: () => void) => void };
  if (doc.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) doc.startViewTransition(() => applyTheme(t));
  else applyTheme(t);
}

/** The active theme; re-renders on the switch and, if the user never picked one, on a device change. */
export function useTheme(): Theme {
  const [t, setT] = useState<Theme>(() => (isDark() ? "dark" : "light"));
  useEffect(() => {
    const onPick = (e: Event) => setT((e as CustomEvent<Theme>).detail);
    const mq = media();
    const onDevice = () => { if (!savedTheme()) applyTheme(currentTheme()); };
    window.addEventListener("spandan-theme", onPick);
    mq?.addEventListener("change", onDevice);
    return () => { window.removeEventListener("spandan-theme", onPick); mq?.removeEventListener("change", onDevice); };
  }, []);
  return t;
}

/** Re-renders everything below it when the theme changes, so charts and canvases pick up the new palette. */
export function ThemeRoot({ children }: { children: ReactNode }) {
  useTheme();
  return children;
}

// ---------- palette (live: follows the theme) ----------

export const C: Palette = new Proxy(LIGHT, { get: (_t, k: string) => (isDark() ? DARK : LIGHT)[k as keyof Palette] });

export type Status = "learning" | "ok" | "watch" | "bad" | "idle";

/** Health → status. 70+ healthy, 40–70 watch, under 40 act now (doc 04 §5). */
export function statusOf(health: number | null, learning = false): Status {
  if (learning) return "learning";
  if (health === null) return "idle";
  return health >= 70 ? "ok" : health >= 40 ? "watch" : "bad";
}

export const STATUS_COLOR: Record<Status, string> = {
  get learning() { return C.ink3; }, get idle() { return C.ink3; },
  get ok() { return C.ok; }, get watch() { return C.watch; }, get bad() { return C.bad; },
};

export const AXIS = { get fill() { return C.ink3; }, fontSize: 11, fontFamily: "JetBrains Mono, monospace" };
export const TOOLTIP = {
  get background() { return C.paper; }, get border() { return `1px solid ${C.line}`; }, borderRadius: 8,
  get color() { return C.ink; }, fontSize: 13, boxShadow: "0 6px 20px rgba(27, 34, 64, 0.12)",
};
