import { describe, expect, it } from "vitest";
import { errorText, NO_ACCESS, SERVER_DOWN } from "./api";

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
