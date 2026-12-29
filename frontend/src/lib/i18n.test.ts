import { afterEach, describe, expect, it } from "vitest";
import { LANGUAGES } from "./api";
import type { EventDetail } from "./api";
import type { GatewayState } from "./gateway";
import { getUiLang, LOCALES, setUiLang, t } from "./i18n";
import { EN, type MsgKey } from "./locales/en";
import { ownerStatus } from "./ownerStatus";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

const origStorage = (globalThis as { localStorage?: unknown }).localStorage;

afterEach(() => {
  if (origStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
  else (globalThis as { localStorage?: unknown }).localStorage = origStorage;
});

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("website i18n across all 11 languages", () => {
  it("provides every English key and matching placeholders in all 11 languages", () => {
    const enKeys = Object.keys(EN) as MsgKey[];
    expect(Object.keys(LOCALES).sort()).toEqual(LANGUAGES.map((l) => l.code).sort());
    for (const { code } of LANGUAGES) {
      const dict = LOCALES[code];
      for (const k of enKeys) {
        expect(dict[k], `${code}.${k} missing or empty`).toBeTruthy();
        expect(placeholders(dict[k]), `${code}.${k} placeholders mismatch`).toEqual(placeholders(EN[k]));
      }
    }
  });

  it("switches UI language, persists it, and translates ownerStatus", () => {
    (globalThis as { localStorage?: unknown }).localStorage = makeMemoryStorage();
    expect(getUiLang()).toBe("en");

    setUiLang("kn");
    expect(getUiLang()).toBe("kn");
    expect(t("nav.machine")).toBe(LOCALES.kn["nav.machine"]);

    const phone = { phase: "monitoring", baselineProgress: 1, alertActive: false, online: true, health: 95 } as GatewayState;
    const knStatus = ownerStatus(phone, null as unknown as EventDetail | null);
    expect(knStatus.title).toBe(LOCALES.kn["status.okTitle"]);

    setUiLang("hi");
    expect(getUiLang()).toBe("hi");
    expect(t("home.kicker")).toBe(LOCALES.hi["home.kicker"]);
  });
});
