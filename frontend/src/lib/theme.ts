/**
 * Millstone palette, for code that can't read CSS variables (canvas, charts, three.js).
 * Keep in step with the :root tokens at the top of styles.css.
 */
export const C = {
  stone: "#E8EAED",
  paper: "#F7F8FA",
  line: "#D3D7DE",
  ink: "#1B2240",
  ink2: "#4B5272",
  ink3: "#7A8099",
  wheat: "#C08A2E",
  ok: "#2E7D57",
  watch: "#A9690F",
  bad: "#B23A2E",
} as const;

export type Status = "learning" | "ok" | "watch" | "bad" | "idle";

/** Health → status. 70+ healthy, 40–70 watch, under 40 act now (doc 04 §5). */
export function statusOf(health: number | null, learning = false): Status {
  if (learning) return "learning";
  if (health === null) return "idle";
  return health >= 70 ? "ok" : health >= 40 ? "watch" : "bad";
}

export const STATUS_COLOR: Record<Status, string> = {
  learning: C.ink3, idle: C.ink3, ok: C.ok, watch: C.watch, bad: C.bad,
};

export const AXIS = { fill: C.ink3, fontSize: 11, fontFamily: "Atkinson Hyperlegible Next Variable, sans-serif" };
export const TOOLTIP = {
  background: C.paper, border: `1px solid ${C.line}`, borderRadius: 8, color: C.ink, fontSize: 13,
  boxShadow: "0 6px 20px rgba(27, 34, 64, 0.12)",
};
