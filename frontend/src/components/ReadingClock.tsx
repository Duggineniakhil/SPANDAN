/** What the Bluetooth sensor is doing between readings: waiting, recording its 10 s window, or sending it.
 *  The node starts a window every `period` seconds, records for WINDOW_S, then sends it, so a reading lands
 *  about `period` after the previous one. */
import { Radio } from "lucide-react";
import { useEffect, useState } from "react";
import { LEARN_PERIOD_S, MONITOR_PERIOD_S, type GatewayState } from "../lib/gateway";

const WINDOW_S = 10; // each reading is 10 s of vibration

/** Plain words for the owner/engineer, from the time since the last reading and the sensor's period. */
export function readingStatus(now: number, lastAt: number | null, periodS: number): string {
  if (lastAt === null) return "Waiting for the first reading…";
  const left = Math.ceil(periodS - (now - lastAt) / 1000);
  if (left > WINDOW_S) return `Next reading in ${left} s`;
  if (left > 0) return `Taking a reading: recording ${WINDOW_S} s of vibration…`;
  return "Receiving the reading from the sensor…";
}

export default function ReadingClock({ state }: { state: GatewayState }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (state.source !== "bluetooth" || !state.bleLinked) return null; // the simulator and microphone are near-instant
  const fast = state.phase === "baseline" || state.fault !== "none"; // a fault in Demo controls: every 15 s
  return (
    <p className="reading-clock small muted" aria-live="polite">
      <Radio size={13} className={state.lastReadingAt && now - state.lastReadingAt < 2000 ? "pulse" : ""} />
      {readingStatus(now, state.lastReadingAt, fast ? LEARN_PERIOD_S : MONITOR_PERIOD_S)}
    </p>
  );
}
