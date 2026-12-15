import { describe, expect, it } from "vitest";
import type { EventDetail } from "../lib/api";
import type { GatewayState } from "../lib/gateway";
import { ownerStatus, visitStarted } from "./OwnerView";

const phone = (over: Partial<GatewayState> = {}) =>
  ({ phase: "monitoring", baselineProgress: 1, alertActive: false, online: true, health: 95, ...over }) as GatewayState;

const event = (over: Partial<EventDetail> = {}) => ({
  id: "e1", status: "diagnosed", plans: [], jobs: [],
  diagnosis: { faults: [{ fault: "bearing_outer", confidence: 0.9, evidence: "" }], rul_days_low: 3, rul_days_high: null, rul_status: "default_window", model_versions: {} },
  ...over,
}) as unknown as EventDetail;

describe("owner status (plain words for the owner screen)", () => {
  it("never says all good before a sensor has learned the machine", () => {
    expect(ownerStatus(phone({ phase: "idle", baselineProgress: 0 }), null)).toMatchObject({ title: "Not watching this machine yet" });
  });

  it("says learning while the baseline is built", () => {
    const s = ownerStatus(phone({ phase: "baseline", baselineProgress: 0.5 }), null);
    expect(s.tone).toBe("learning");
    expect(s.detail).toContain("15 of 30");
  });

  it("says all is well with no alert", () => {
    expect(ownerStatus(phone(), null)).toMatchObject({ tone: "ok", title: "Your machine is running normally" });
  });

  it("names the fault and the repair window when the cloud found one", () => {
    const s = ownerStatus(phone({ alertActive: true }), event());
    expect(s.tone).toBe("bad");
    expect(s.title).toContain("bearing outer-race wear");
    expect(s.detail).toContain("Repair within 3 days");
  });

  it("calls the fault the sensor's guess, for a mechanic to check, not a verdict", () => {
    const s = ownerStatus(phone({ alertActive: true }), event());
    expect(s.title).toBe("Likely problem: bearing outer-race wear");
    expect(s.detail).toContain("Get a mechanic to check it");
    const booked = ownerStatus(phone(), event({
      status: "planned",
      jobs: [{ id: "j", plan_id: "p", status: "scheduled", mechanic: "Suresh", start: "2026-12-05T08:30:00Z", end: "2026-12-05T10:30:00Z", job_card: null }],
    }));
    expect(booked.detail).toContain("A part is bought only if they confirm the problem");
  });

  it("asks for an inspection when the cause is unclear, never guesses", () => {
    const s = ownerStatus(phone(), event({ diagnosis: { ...event().diagnosis!, faults: [{ fault: "unknown", confidence: 0, evidence: "" }] } }));
    expect(s.tone).toBe("warn");
    expect(s.detail).toContain("inspect");
  });

  it("tells the owner who comes and when once the repair is booked", () => {
    const s = ownerStatus(phone(), event({
      status: "planned",
      jobs: [{ id: "j", plan_id: "p", status: "scheduled", mechanic: "Suresh", start: "2026-12-05T08:30:00Z", end: "2026-12-05T10:30:00Z", job_card: null }],
    }));
    expect(s.tone).toBe("done");
    expect(s.detail).toContain("Suresh");
  });

  it("goes back to normal after a false alarm", () => {
    expect(ownerStatus(phone(), event({ status: "false_alarm" })).tone).toBe("ok");
  });
});

describe("owner status when the sensor goes silent", () => {
  it("never says running normally without readings", () => {
    const s = ownerStatus(phone({ sensorSilent: true }), null);
    expect(s.tone).toBe("warn");
    expect(s.title).toBe("The sensor has stopped sending");
  });

  it("still puts an open repair first", () => {
    expect(ownerStatus(phone({ sensorSilent: true, alertActive: true }), event()).tone).toBe("bad");
  });
});

describe("owner status once the mechanic confirms", () => {
  it("says the mechanic has confirmed", () => {
    const s = ownerStatus(phone(), event({
      status: "planned",
      jobs: [{ id: "j", plan_id: "p", status: "scheduled", mechanic: "Suresh", start: "2026-12-05T08:30:00Z", end: "2026-12-05T10:30:00Z", job_card: null, accepted_at: "2026-12-04T10:00:00Z" }],
    }));
    expect(s.detail).toContain("Suresh has confirmed");
  });
});

describe("owner status: paused, dropped link, repaired", () => {
  it("says paused, not running normally, when readings are paused", () => {
    expect(ownerStatus(phone({ running: false }), null)).toMatchObject({ title: "Readings are paused" });
  });

  it("says the sensor is not connected when the Bluetooth link is down", () => {
    const s = ownerStatus(phone({ running: true, source: "bluetooth", bleLinked: false }), null);
    expect(s.title).toBe("Sensor not connected");
    expect(s.detail).toContain("reconnects by itself");
  });

  it("is normal again once the link is up", () => {
    expect(ownerStatus(phone({ running: true, source: "bluetooth", bleLinked: true }), null).title).toBe("Your machine is running normally");
  });

  it("shows the normal status after a repair once watching, with the repair date", () => {
    const ev = event({ status: "resolved", jobs: [{ id: "j", plan_id: "p", status: "done", end: "2026-12-10T10:00:00Z", job_card: {} }] as never });
    const s = ownerStatus(phone(), ev);
    expect(s.title).toBe("Your machine is running normally");
    expect(s.detail).toContain("Repaired on");
  });

  it("does not call a cancelled visit booked", () => {
    const ev = event({ plans: [{ id: "p", state: "executed", plan: { actions: [] } }] as never, jobs: [{ id: "j", plan_id: "p", status: "cancelled" }] as never });
    expect(ownerStatus(phone({ alertActive: true }), ev).title).not.toBe("Mechanic visit booked");
  });
});

describe("visitStarted", () => {
  it("is false before the visit and true after", () => {
    expect(visitStarted("2026-12-15T10:00:00Z", Date.parse("2026-12-15T09:59:00Z"))).toBe(false);
    expect(visitStarted("2026-12-15T10:00:00Z", Date.parse("2026-12-15T10:01:00Z"))).toBe(true);
  });
});
