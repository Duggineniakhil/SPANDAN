/**
 * Website-wide UI translations across all 11 SPANDAN languages.
 * Mirrors theme.ts: stored in localStorage ("spandan.ui.lang"), updates <html lang>,
 * and re-renders LangRoot + subscribers via a custom window event.
 */
import { useEffect, useState, type ReactNode } from "react";
import { LANGUAGES, type Language } from "./api";
import { BN } from "./locales/bn";
import { EN, type MsgKey } from "./locales/en";
import { GU } from "./locales/gu";
import { HI } from "./locales/hi";
import { KN } from "./locales/kn";
import { ML } from "./locales/ml";
import { MR } from "./locales/mr";
import { OR } from "./locales/or";
import { PA } from "./locales/pa";
import { TA } from "./locales/ta";
import { TE } from "./locales/te";

export type { MsgKey };

export const LOCALES: Record<Language, Record<MsgKey, string>> = {
  en: EN, hi: HI, kn: KN, ta: TA, te: TE, ml: ML, mr: MR, bn: BN, gu: GU, pa: PA, or: OR,
};

const KEY = "spandan.ui.lang";
const VALID = new Set<string>(LANGUAGES.map((l) => l.code));

export function savedUiLang(): Language | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const v = localStorage.getItem(KEY);
    return v && VALID.has(v) ? (v as Language) : null;
  } catch {
    return null;
  }
}

export const getUiLang = (): Language => savedUiLang() ?? "en";

export function setUiLang(lang: Language) {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(KEY, lang);
  } catch { /* private mode: still switch for this visit */ }
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("spandan-lang", { detail: lang }));
}

export function formatMsg(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

export function tFor(lang: Language, key: MsgKey, vars?: Record<string, string | number>): string {
  const dict = LOCALES[lang] ?? EN;
  return formatMsg(dict[key] ?? EN[key], vars);
}

export const t = (key: MsgKey, vars?: Record<string, string | number>): string => tFor(getUiLang(), key, vars);

export const intlLocale = (lang: Language = getUiLang()): string => `${lang}-IN`;

export function useLang(): Language {
  const [lang, setLang] = useState<Language>(getUiLang);
  useEffect(() => {
    if (typeof document !== "undefined") document.documentElement.lang = getUiLang();
    const onPick = (e: Event) => setLang((e as CustomEvent<Language>).detail);
    window.addEventListener("spandan-lang", onPick);
    return () => window.removeEventListener("spandan-lang", onPick);
  }, []);
  return lang;
}

export function useT() {
  const lang = useLang();
  return {
    lang,
    setLang: setUiLang,
    t: (key: MsgKey, vars?: Record<string, string | number>) => tFor(lang, key, vars),
  };
}

/** Re-renders everything below it when the UI language changes. */
export function LangRoot({ children }: { children: ReactNode }) {
  useLang();
  return children;
}
