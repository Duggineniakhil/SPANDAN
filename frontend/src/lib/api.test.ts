import { describe, expect, it } from "vitest";
import { errorText, SERVER_DOWN } from "./api";

describe("errorText", () => {
  it("never shows a raw server fault or network error to the user", () => {
    expect(errorText(500, "Internal Server Error")).toBe(SERVER_DOWN);
    expect(errorText(503)).toBe(SERVER_DOWN);
    expect(errorText(0)).toBe(SERVER_DOWN);
  });

  it("keeps the server's own reason for 4xx", () => {
    expect(errorText(403, "This device can't reach that owner")).toBe("This device can't reach that owner");
    expect(errorText(422, [{ msg: "phone: too short" }])).toBe("phone: too short");
    expect(errorText(404)).toBe("Request failed (404).");
  });
});
