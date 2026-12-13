import { describe, expect, it } from "vitest";
import { EMPTY_FIX, fixBody } from "./MaintenanceCard";

describe("fixBody", () => {
  it("turns the form into the request body", () => {
    const b = fixBody({ problem: "bearing_outer", description: " changed it ", parts: "6205-2RS, ,grease", cost: "450" }, "+919876543210");
    expect(b).toEqual({ from_phone: "+919876543210", problem: "bearing_outer", description: "changed it",
      parts: ["6205-2RS", "grease"], cost_inr: 450 });
  });
  it("leaves cost empty when blank", () => {
    expect(fixBody({ ...EMPTY_FIX, problem: "looseness" }, "+919876543210").cost_inr).toBeNull();
    expect(() => fixBody(EMPTY_FIX, "x")).toThrow(/choose what the problem was/); // no default label
  });
  it("asks for words when the problem is 'other', and rejects a bad cost", () => {
    expect(() => fixBody({ ...EMPTY_FIX, problem: "other" }, "x")).toThrow(/what the problem was/);
    expect(() => fixBody({ ...EMPTY_FIX, problem: "looseness", cost: "4.5" }, "x")).toThrow(/whole number/);
  });
});
