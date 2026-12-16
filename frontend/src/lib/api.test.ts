import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, authFor, errorText, NEED_SUPPORT_KEY, NO_ACCESS, SERVER_DOWN, session, SUPPORT_KEY_EVENT, supportSession } from "./api";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k),
  };
}

describe("support sign-in (hosted builds have no proxy adding the admin token)", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the device token when there is one, else the support key; open routes send none", () => {
    supportSession.set("admin-key");
    expect(authFor({})).toEqual({ headers: { Authorization: "Bearer admin-key" }, admin: true });
    expect(authFor({ admin: true }).headers).toEqual({ Authorization: "Bearer admin-key" });
    expect(authFor({ open: true })).toEqual({ headers: {}, admin: false });
    session.set({ ownerId: "o", machineId: "m", phone: "+910000000000", token: "device-token" });
    expect(authFor({})).toEqual({ headers: { Authorization: "Bearer device-token" }, admin: false });
  });

  it("a 401 on an admin request forgets the key and asks support to sign in", async () => {
    supportSession.set("wrong-key");
    const seen: string[] = [];
    vi.stubGlobal("dispatchEvent", (e: Event) => { seen.push(e.type); return true; });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "Invalid token" }), { status: 401 })));
    await expect(api.fleet()).rejects.toMatchObject({ status: 401, message: NEED_SUPPORT_KEY });
    expect(seen).toEqual([SUPPORT_KEY_EVENT]);
    expect(supportSession.get()).toBeNull();
  });

  it("an owner signs up with no token, then makes the machine with the new phone's token, never the support key", async () => {
    supportSession.set("admin-key");
    const sent: (string | null)[] = [];
    const seen: string[] = [];
    vi.stubGlobal("dispatchEvent", (e: Event) => { seen.push(e.type); return true; });
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get("Authorization"));
      return new Response(JSON.stringify({ owner_id: "o", device_id: "d", role: "main", token: "t", id: "m" }), { status: 201 });
    }));
    await api.signup({ name: "Lakshmi", phone: "+919845012345", language: "kn", spending_limit_inr: 3000, device_name: "Web app" });
    await api.createMachine({ owner_id: "o", name: "Mill", motor_rpm: 2880, bearing_model: "6205-2RS", sensor_id: "s" }, "new-phone");
    expect(sent).toEqual([null, "Bearer new-phone"]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await expect(api.createMachine({ owner_id: "o", name: "Mill", motor_rpm: 2880, bearing_model: "6205-2RS", sensor_id: "s" }, "bad"))
      .rejects.toMatchObject({ status: 401, message: NO_ACCESS });
    expect(seen).toEqual([]);
  });

  it("a 401 on the owner's own device token does not ask for the support key", async () => {
    session.set({ ownerId: "o", machineId: "m", phone: "+910000000000", token: "revoked" });
    const seen: string[] = [];
    vi.stubGlobal("dispatchEvent", (e: Event) => { seen.push(e.type); return true; });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await expect(api.getOwner("o")).rejects.toMatchObject({ status: 401, message: NO_ACCESS });
    expect(seen).toEqual([]);
  });
});

describe("errorText", () => {
  it("never shows a raw server fault or network error to the user", () => {
    expect(errorText(500, "Internal Server Error")).toBe(SERVER_DOWN);
    expect(errorText(503)).toBe(SERVER_DOWN);
    expect(errorText(0)).toBe(SERVER_DOWN);
  });

  it("gives each 4xx one plain sentence, never server wording", () => {
    expect(errorText(403, "This device cannot access that resource")).toBe(NO_ACCESS);
    expect(errorText(401, "Invalid or missing token")).toBe(NO_ACCESS);
    expect(errorText(404, "machine_not_found")).toBe("Not found. It may have been removed.");
    expect(errorText(422, [{ msg: "phone: too short" }])).toBe("Please check what you typed.");
  });

  it("keeps a plain 409 sentence, hides code words", () => {
    expect(errorText(409, "A repair is in progress. Cancel the plan first.")).toBe("A repair is in progress. Cancel the plan first.");
    expect(errorText(409, "Cannot start baseline in state 'monitoring'")).toBe("That cannot be done right now.");
    expect(errorText(409, "state_conflict")).toBe("That cannot be done right now.");
  });

  it("keeps the server's reason for sign-in calls", () => {
    expect(errorText(401, "Wrong email or password", true)).toBe("Wrong email or password");
  });
});
