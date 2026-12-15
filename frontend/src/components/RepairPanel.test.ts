import { describe, expect, it } from "vitest";
import type { EventDetail } from "../lib/api";
import { currentJob, orderGuard } from "./RepairPanel";
import { heardText } from "./VoicePanel";
import { codeLeft } from "./AccountCard";

describe("orderGuard (the plan card must not flip back)", () => {
  it("drops an answer older than one already shown", () => {
    const g = orderGuard();
    const a = g.next(), b = g.next();
    expect(g.accept(b)).toBe(true);
    expect(g.accept(a)).toBe(false);
  });

  it("drops answers sent before the owner's tap", () => {
    const g = orderGuard();
    const before = g.next();
    g.sent(); // the server took the yes
    const after = g.next();
    expect(g.accept(before)).toBe(false);
    expect(g.accept(after)).toBe(true);
  });
});

describe("currentJob", () => {
  const ev = (jobs: object[], plans: object[]) => ({ jobs, plans }) as unknown as EventDetail;
  it("picks the job of the newest plan", () => {
    expect(currentJob(ev([{ id: "j1", plan_id: "old" }, { id: "j2", plan_id: "new" }], [{ id: "new" }, { id: "old" }]))?.id).toBe("j2");
  });
  it("falls back to the first job when the newest plan has none yet", () => {
    expect(currentJob(ev([{ id: "j1", plan_id: "old" }], [{ id: "new" }]))?.id).toBe("j1");
  });
});

describe("voice reply wording", () => {
  const reply = (decision: object | null) => ({ action: "approved", decision }) as never;
  it("says not booked when nothing was booked", () => {
    expect(heardText(reply({ executed: false, reason: "the slot is gone" }))).toBe("Not booked: the slot is gone.");
  });
  it("says approved when it was", () => {
    expect(heardText(reply({ executed: true, reason: null }))).toBe("Approved by voice");
  });
});

describe("codeLeft", () => {
  it("counts down and then expires", () => {
    const exp = "2026-12-15T10:10:00Z";
    expect(codeLeft(exp, Date.parse("2026-12-15T10:00:00Z"))).toBe("10:00");
    expect(codeLeft(exp, Date.parse("2026-12-15T10:10:00Z"))).toBeNull();
  });
});
