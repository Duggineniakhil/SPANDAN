import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchMechanic } from "../pages/AdminMechanics";
import { api, ApiError, isMainPhone, mechanicSession, session, type MechanicMe } from "./api";
import {
  barButtons, canRate, getRole, loginMessage, logOutOwner, mechanicLogout, mechanicRedirect, navItems, roleLabel, roleTarget, setRole,
  validateRating, validateReset, validateSignup, type SignupForm,
} from "./role";

const mem = new Map<string, string>();
const calls: { url: string; init: RequestInit }[] = [];
const reply = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return { ok: status < 400, status, json: async () => body };
  }));
const me = { id: "m1", name: "Ravi", email: "r@x.in" } as MechanicMe;

beforeEach(() => {
  mem.clear(); calls.length = 0;
  vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
  vi.stubGlobal("window", { dispatchEvent: () => true });
});
afterEach(() => vi.unstubAllGlobals());

describe("role picker", () => {
  it("routes each role", () => {
    const none = { ownerSession: false, mechanicSession: false };
    expect(roleTarget("owner", none)).toBe("/setup");
    expect(roleTarget("owner", { ...none, ownerSession: true })).toBe("/machine");
    expect(roleTarget("mechanic", none)).toBe("/mechanic/welcome");
    expect(roleTarget("mechanic", { ...none, mechanicSession: true })).toBe("/mechanic");
    expect(roleTarget("admin", none)).toBe("/fleet");
  });
  it("shows Log in only on the landing page before a role is chosen, the switch icon after", () => {
    expect(barButtons(null)).toEqual({ pickRole: true, switchRole: true });
    expect(barButtons("owner")).toEqual({ pickRole: false, switchRole: true });
  });
  it("labels the switch button with the account type", () => {
    expect([roleLabel("owner"), roleLabel("mechanic"), roleLabel("admin"), roleLabel(null)]).toEqual(["Owner", "Mechanic", "Admin", null]);
  });
  it("remembers the role", () => {
    expect(getRole()).toBeNull();
    setRole("mechanic");
    expect(mem.get("spandan.role")).toBe("mechanic");
    expect(getRole()).toBe("mechanic");
    setRole(null);
    expect(getRole()).toBeNull();
  });
});

describe("mechanic role", () => {
  it("has a mechanic-only nav and is kept off owner pages", () => {
    expect(navItems("mechanic").map((n) => n.label)).toEqual(["My jobs", "Profile"]);
    expect(navItems("owner").map((n) => n.label)).toContain("Machine");
    for (const p of ["/setup", "/machine", "/signals", "/messages", "/fleet", "/admin/mechanics", "/monitor"]) {
      expect(mechanicRedirect("mechanic", p)).toBe("/mechanic");
    }
    expect(mechanicRedirect("mechanic", "/mechanic/profile")).toBeNull();
    expect(mechanicRedirect("owner", "/machine")).toBeNull();
    for (const p of ["/mechanic", "/mechanic/demo", "/admin/mechanics"]) expect(mechanicRedirect("owner", p)).toBe("/machine");
    expect(mechanicRedirect("owner", "/fleet")).toBeNull();  // the owner's own machines
    expect(navItems("owner").map((n) => n.label)).toEqual(["Setup", "Machine", "Signals", "Messages", "Fleet"]);
    expect(navItems("admin").map((n) => n.label)).toEqual(["Fleet", "Mechanics", "Setup"]);
    expect(navItems(null)).toEqual([]);
    expect(mechanicRedirect("admin", "/fleet")).toBeNull();
  });
  it("keeps its session apart from the owner's", () => {
    session.set({ ownerId: "o", machineId: "m", phone: "+911234567890", token: "owner-tok" });
    mechanicSession.set({ token: "mech-tok", mechanic: me });
    expect(session.get()?.token).toBe("owner-tok");
    expect(mechanicSession.get()?.token).toBe("mech-tok");
    mechanicSession.clear();
    expect(mechanicSession.get()).toBeNull();
    expect(session.get()?.token).toBe("owner-tok");
  });
  it("sends the mechanic token to mechanic calls and the owner token to owner calls", async () => {
    session.set({ ownerId: "o", machineId: "m", phone: "+911234567890", token: "owner-tok" });
    mechanicSession.set({ token: "mech-tok", mechanic: me });
    reply(200, []);
    await api.mechanicJobs("m1", "mech");
    await api.ownerPlans("o");
    await api.mechanicJobs("m1"); // sandbox: admin, no device token
    const auth = calls.map((c) => (c.init.headers as Record<string, string>).Authorization);
    expect(auth).toEqual(["Bearer mech-tok", "Bearer owner-tok", undefined]);
  });
  it("logs out: token and role are dropped even if the server call fails", async () => {
    mechanicSession.set({ token: "t", mechanic: me });
    setRole("mechanic");
    reply(500, {});
    await mechanicLogout();
    expect(mechanicSession.get()).toBeNull();
    expect(getRole()).toBeNull();
  });
});

describe("login errors", () => {
  const fail = async (status: number, detail: string) => {
    reply(status, { detail });
    try { await api.mechanicLogin("a@b.in", "x"); } catch (e) { return loginMessage(e); }
  };
  it("says the right thing for each failure", async () => {
    expect(await fail(401, "nope")).toBe("Wrong email or password");
    expect(await fail(423, "Locked. Try again in 14 minutes")).toBe("Locked. Try again in 14 minutes");
    expect(await fail(403, "Suspended")).toBe("This account is suspended. Call SPANDAN support.");
    expect(loginMessage(new ApiError(0, "Can't reach"))).toBe("Can't reach");
  });
  it("posts the email to the login endpoint without any token", async () => {
    reply(200, { token: "t", mechanic: me });
    await api.mechanicLogin("a@b.in", "secret");
    expect(calls[0].url).toBe("/api/v1/mechanic-auth/login");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ email: "a@b.in", password: "secret" });
  });
});

describe("forgot and reset", () => {
  it("asks for a code by email, then resets with it", async () => {
    reply(200, { sent: true });
    expect(await api.mechanicForgot("a@b.in")).toEqual({ sent: true });
    reply(200, { token: "t", mechanic: me });
    const r = await api.mechanicReset("a@b.in", "123456", "newpassword");
    expect(r.token).toBe("t");
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ email: "a@b.in", code: "123456", new_password: "newpassword" });
  });
  it("checks the code and the new password", () => {
    expect(validateReset("12345", "longenough")).toBe("Enter the 6-digit code");
    expect(validateReset("123456", "short")).toMatch(/8 characters/);
    expect(validateReset("123456", "longenough")).toBeNull();
  });
});

describe("sign-up form", () => {
  const ok: SignupForm = {
    name: "Ravi", phone: "+91 98765 43210", password: "longenough", email: "r@x.in", area: "Hebbal", located: true,
    radius: 15, skills: ["bearing"], rate: 450, days: [0, 1], from: "09:00", to: "18:00",
  };
  it("accepts a good form", () => expect(validateSignup(ok)).toEqual({}));
  it("shows an inline error per field", () => {
    const e = validateSignup({ ...ok, name: "", phone: "123", password: "short", email: "nope", area: "", located: false, skills: [], rate: 50, days: [], to: "08:00" });
    expect(Object.keys(e).sort()).toEqual(["area", "days", "email", "located", "name", "password", "phone", "rate", "skills", "to"]);
  });
});

describe("rating", () => {
  it("needs 1 to 5 stars and known tags", () => {
    expect(validateRating(0, [], "")).toMatch(/stars/);
    expect(validateRating(6, [], "")).toMatch(/stars/);
    expect(validateRating(4, ["rude"], "")).toBe("Unknown tag");
    expect(validateRating(4, ["on_time", "fair_price"], "")).toBeNull();
  });
  it("is for the main phone only, once", () => {
    session.set({ ownerId: "o", machineId: "m", phone: "+911234567890", token: "t", role: "member" });
    expect(isMainPhone()).toBe(false);
    expect(canRate(isMainPhone(), false)).toBe(false);
    session.set({ ownerId: "o", machineId: "m", phone: "+911234567890", token: "t", role: "main" });
    expect(canRate(isMainPhone(), false)).toBe(true);
    expect(canRate(true, true)).toBe(false);
  });
  it("posts the rating to the job", async () => {
    reply(201, { stars: 5, tags: ["on_time"], note: null });
    await api.rateJob("j1", { stars: 5, tags: ["on_time"] });
    expect(calls[0].url).toBe("/api/v1/jobs/j1/rating");
  });
});

describe("support list", () => {
  it("searches name, email and phone", () => {
    const m = { name: "Ravi Kumar", email: "ravi@x.in", phone: "+919876543210" } as never;
    expect(matchMechanic(m, "kumar")).toBe(true);
    expect(matchMechanic(m, "RAVI@")).toBe(true);
    expect(matchMechanic(m, "98765")).toBe(true);
    expect(matchMechanic(m, "zzz")).toBe(false);
  });
});

describe("owner log out", () => {
  const login = (role: "main" | "member") => session.set({ ownerId: "o1", machineId: "m1", phone: "1", token: "t", role });
  const run = async (role: "main" | "member", answers: boolean[]) => {
    login(role);
    const out = vi.spyOn(api, "signOutThisPhone").mockResolvedValue({ ok: true });
    const confirm = vi.fn(() => answers.shift() ?? false);
    vi.stubGlobal("window", { dispatchEvent: () => true, confirm });
    const connect = vi.fn();
    const done = await logOutOwner(connect);
    return { out, confirm, connect, done };
  };
  it("member: one confirm, signs out, clears the session", async () => {
    const r = await run("member", [true]);
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(r.out).toHaveBeenCalledWith("o1");
    expect(session.get()).toBeNull();
    expect(r.done).toBe(true);
  });
  it("member: network failure still logs out", async () => {
    login("member");
    vi.spyOn(api, "signOutThisPhone").mockRejectedValue(new Error("down"));
    vi.stubGlobal("window", { dispatchEvent: () => true, confirm: () => true });
    expect(await logOutOwner(() => {})).toBe(true);
    expect(session.get()).toBeNull();
  });
  it("main OK: unlinks on the server and clears the session", async () => {
    const r = await run("main", [true, true]);
    expect(r.confirm).toHaveBeenCalledTimes(2);
    expect(r.out).toHaveBeenCalledWith("o1");
    expect(session.get()).toBeNull();
  });
  it("main Cancel: only forgets the role, keeps the session and token", async () => {
    const r = await run("main", [true, false]);
    expect(r.out).not.toHaveBeenCalled();
    expect(session.get()).not.toBeNull();
    expect(r.done).toBe(true);
  });
  it("main: first confirm cancelled does nothing", async () => {
    const r = await run("main", [false]);
    expect(r.done).toBe(false);
    expect(r.out).not.toHaveBeenCalled();
  });
});
