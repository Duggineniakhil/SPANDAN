/**
 * The pulse line (spandan = pulse): the machine's vibration drawn as one line across the page.
 * Live: the latest sensor window, scaled against the first healthy window so wear looks bigger, not
 * re-normalised away. Demo: a synthetic signal that slowly goes from healthy to worn and back.
 */
import { useEffect, useRef, useState } from "react";
import { STATUS_COLOR, type Status } from "../lib/theme";

const W = 1000;
const H = 200;
const N = 260;

function toPath(ys: number[]): string {
  let d = "";
  ys.forEach((y, i) => {
    const x = (i / (ys.length - 1)) * W;
    d += `${i ? "L" : "M"}${x.toFixed(1)} ${(H / 2 - y * (H / 2 - 8)).toFixed(1)}`;
  });
  return d;
}

/** Downsample keeping the peaks: each bucket gives its largest swing, alternating sign. */
function bucket(wave: Float64Array, n: number): number[] {
  const out: number[] = [];
  const step = wave.length / n;
  for (let i = 0; i < n; i++) {
    let best = 0;
    for (let j = Math.floor(i * step); j < Math.floor((i + 1) * step); j++) if (Math.abs(wave[j]) > Math.abs(best)) best = wave[j];
    out.push(best);
  }
  return out;
}

export function Pulse({ wave, status, label }: { wave: Float64Array | null; status: Status; label: string }) {
  const ref = useRef<number | null>(null); // amplitude of the first window seen: the healthy reference
  if (wave && ref.current === null) {
    let m = 0;
    for (const v of wave) m = Math.max(m, Math.abs(v));
    ref.current = m || 1;
  }
  const scale = (ref.current ?? 1) * 2.6;
  const ys = wave ? bucket(wave, N).map((v) => Math.max(-1, Math.min(1, v / scale))) : new Array(N).fill(0);
  return (
    <svg className="pulse" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <path d={toPath(ys)} stroke={STATUS_COLOR[status]} strokeWidth="2.2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Home page: a slow loop healthy → worn → repaired; one still frame when motion is reduced. */
export function DemoPulse({ onPhase }: { onPhase?: (worn: number) => void }) {
  const [d, setD] = useState("");
  const [color, setColor] = useState(STATUS_COLOR.ok);
  useEffect(() => {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    const frame = (t: number) => {
      const cycle = (t / 14000) % 1; // 14 s: calm, wear grows, repaired
      const worn = reduce ? 0.55 : Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, (cycle - 0.15) / 0.75)))) ** 1.6;
      const ys: number[] = [];
      for (let i = 0; i < N; i++) {
        const x = i / N;
        const p = t / 650;
        let y = 0.16 * Math.sin(2 * Math.PI * (x * 9 - p)) + 0.05 * Math.sin(2 * Math.PI * (x * 23 - p * 1.7));
        // bearing impacts: sharp, ringing spikes that grow with wear
        const k = (x * 14 - p * 0.9) % 1;
        const ph = k < 0 ? k + 1 : k;
        y += worn * 0.72 * Math.exp(-ph * 18) * Math.sin(ph * 70);
        y += worn * 0.06 * Math.sin(i * 12.9898 + t * 0.01);
        ys.push(Math.max(-1, Math.min(1, y)));
      }
      setD(toPath(ys));
      setColor(worn > 0.6 ? STATUS_COLOR.bad : worn > 0.28 ? STATUS_COLOR.watch : STATUS_COLOR.ok);
      onPhase?.(worn);
      if (!reduce) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [onPhase]);
  return (
    <svg className="pulse" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
      <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="var(--line-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <path d={d} stroke={color} strokeWidth="2.4" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
