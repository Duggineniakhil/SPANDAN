/**
 * Light / dark theme. Follows the device setting until the user picks one with the nav switch; the pick is
 * remembered on this device. index.html applies it before the first paint, so there is no flash.
 */
import { useEffect, useState } from "react";

export type Theme = "light" | "dark";
const KEY = "spandan.theme";
const media = () => (typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: light)") : null);

export function savedTheme(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

export const currentTheme = (): Theme => savedTheme() ?? (media()?.matches ? "light" : "dark");

export function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "light" ? "#f4f4ef" : "#050505");
  window.dispatchEvent(new CustomEvent("spandan-theme", { detail: t }));
}

export function setTheme(t: Theme) {
  try { localStorage.setItem(KEY, t); } catch { /* private mode: still switch for this visit */ }
  applyTheme(t);
}

/** The active theme; re-renders on the nav switch and, if the user never picked one, on a device change. */
export function useTheme(): Theme {
  const [t, setT] = useState<Theme>(currentTheme);
  useEffect(() => {
    const onPick = (e: Event) => setT((e as CustomEvent<Theme>).detail);
    const mq = media();
    const onDevice = () => { if (!savedTheme()) { const n = currentTheme(); applyTheme(n); } };
    window.addEventListener("spandan-theme", onPick);
    mq?.addEventListener("change", onDevice);
    return () => { window.removeEventListener("spandan-theme", onPick); mq?.removeEventListener("change", onDevice); };
  }, []);
  return t;
}

/** Colours for canvas and SVG charts (CSS can't reach inside them). Match the tokens in styles.css. */
export const CHART = {
  dark: { grid: "#1c1c1c", axis: "#666", line: "#e8e8e8", accent: "#ccff00", accentFill: "#ccff00", bad: "#ff4d3d", mid: "#f2f2f2",
    tooltipBg: "#0a0a0a", tooltipBorder: "#2a2a2a", ringTrack: "#1a1a1a", ringTrack2: "#0d0d0d", none: "#555555" },
  light: { grid: "#e6e6df", axis: "#85857e", line: "#2a2a2a", accent: "#4a6a00", accentFill: "#8fbf00", bad: "#d92d20", mid: "#3b3b38",
    tooltipBg: "#ffffff", tooltipBorder: "#cdcdc3", ringTrack: "#e4e4dc", ringTrack2: "#eeeee8", none: "#9f9f97" },
} as const;
export type ChartColors = (typeof CHART)[Theme];
export const useChartColors = (): ChartColors => CHART[useTheme()];
