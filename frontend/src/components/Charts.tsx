import { useEffect, useRef } from "react";
import type { Spectrum } from "../lib/features";
import { useT } from "../lib/i18n";
import { C, STATUS_COLOR, statusOf, useTheme } from "../lib/theme";

export const healthColor = (h: number | null): string => STATUS_COLOR[statusOf(h)];

function useCanvas(draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  const theme = useTheme(); // redraw in the new palette
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);
    draw(ctx, width, height);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, theme]);
  return ref;
}

export function Waveform({ data, color = C.ink }: { data: Float64Array | null; color?: string }) {
  const { t } = useT();
  const ref = useCanvas((ctx, w, h) => {
    ctx.strokeStyle = C.line;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    if (!data) return;
    let max = 0.2;
    for (const v of data) max = Math.max(max, Math.abs(v));
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let i = 0; i < data.length; i++) {
      const x = (i / (data.length - 1)) * w;
      const y = h / 2 - (data[i] / max) * (h / 2 - 6);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }, [data]);
  return <canvas ref={ref} className="chart-canvas" aria-label={t("signals.waveAria")} />;
}

export interface Marker {
  f: number;
  label: string;
  color: string;
}

export function SpectrumChart({ spectrum, maxHz = 1600, markers = [], color = C.ink }: { spectrum: Spectrum | null; maxHz?: number; markers?: Marker[]; color?: string }) {
  const { t } = useT();
  const ref = useCanvas((ctx, w, h) => {
    const pad = 16;
    ctx.fillStyle = C.ink3;
    ctx.font = "11px Atkinson Hyperlegible Next Variable, sans-serif";
    for (let f = 0; f <= maxHz; f += maxHz <= 600 ? 100 : 400) {
      const x = (f / maxHz) * w;
      ctx.fillText(`${f}`, Math.min(x + 2, w - 26), h - 3);
    }
    if (!spectrum) return;
    const { freqs, amp } = spectrum;
    // Decibel scale (top 60 dB) so small peaks stay visible next to a large 1× peak.
    const RANGE_DB = 60;
    let peakDb = -200;
    for (let k = 1; k < freqs.length && freqs[k] <= maxHz; k++) peakDb = Math.max(peakDb, 20 * Math.log10(amp[k] + 1e-12));
    const level = (a: number) => Math.max(0, (20 * Math.log10(a + 1e-12) - (peakDb - RANGE_DB)) / RANGE_DB);
    const pts: [number, number][] = [];
    for (let k = 1; k < freqs.length && freqs[k] <= maxHz; k++) {
      pts.push([(freqs[k] / maxHz) * w, h - pad - level(amp[k]) * (h - pad - 14)]);
    }
    // faint fill under a crisp line
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, `${color}26`);
    grad.addColorStop(1, `${color}00`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, h - pad);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.lineTo(w, h - pad);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
    markers.forEach((m, i) => {
      if (m.f > maxHz) return;
      const x = (m.f / maxHz) * w;
      ctx.strokeStyle = m.color;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, 12);
      ctx.lineTo(x, h - pad);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = m.color;
      // stagger labels so close markers (e.g. 1× and 2×) don't overlap
      ctx.font = "11px Atkinson Hyperlegible Next Variable, sans-serif";
      ctx.fillText(m.label, Math.min(x + 3, w - 40), 10 + (i % 2) * 12);
    });
  }, [spectrum, maxHz, markers]);
  return <canvas ref={ref} className="chart-canvas" aria-label={t("signals.specAria")} />;
}

/** Health ring from main's monitor, in Millstone colours: the arc is stacked in CSS 3D and sways gently. */
export function HealthRing({ health, size = 200, label }: { health: number | null; size?: number; label?: string }) {
  const { t } = useT();
  const r = 42;
  const circ = 2 * Math.PI * r;
  const h = health ?? 0;
  const color = healthColor(health);
  const LAYERS = 7;
  return (
    <div className="health-ring" style={{ width: size, height: size }}>
      <div className="ring3d" aria-hidden>
        {Array.from({ length: LAYERS }, (_, i) => {
          const front = i === LAYERS - 1;
          return (
            <svg key={i} viewBox="0 0 100 100" width={size} height={size} className="ring3d-layer"
              style={{ transform: `translateZ(${(i - LAYERS + 1) * 2.2}px)`, opacity: front ? 1 : 0.12 + (0.4 * i) / LAYERS }}>
              <circle cx="50" cy="50" r={r} fill="none" stroke={C.line} strokeWidth="6" />
              <circle cx="50" cy="50" r={r} fill="none" stroke={color} strokeWidth="6" strokeDasharray={circ}
                strokeDashoffset={circ * (1 - h / 100)} transform="rotate(-90 50 50)" className="ring-arc" />
            </svg>
          );
        })}
      </div>
      <div className="health-ring-label">
        <span className="health-value num" style={{ color }}>{health === null ? "—" : `${Math.round(h)}%`}</span>
        <span className="health-caption">{label ?? t("machine.ringHealth")}</span>
      </div>
    </div>
  );
}
