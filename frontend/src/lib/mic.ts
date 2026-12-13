/**
 * Phone microphone as a second vibration sensor (PRD P1: "phone microphone as a second channel, unprocessed
 * audio, features only"). The phone lies on or next to the motor; its microphone hears the same shaft and
 * bearing frequencies the accelerometer feels. Audio is turned into the same windows as the sensor (3,200 Hz)
 * and only their features leave the phone: no sound is stored or uploaded (doc 01 §5 privacy).
 */
import { FS, WINDOW_SECONDS, type Window } from "./signal";

/** Anti-alias low-pass + resample (windowed sinc). `cutoffHz` below fsOut/2 keeps aliasing out of the spectrum. */
export function resample(x: Float32Array | Float64Array, fsIn: number, fsOut = FS, cutoffHz = 0.45 * fsOut): Float64Array {
  const ratio = fsIn / fsOut;
  const n = Math.floor(x.length / ratio);
  const fc = cutoffHz / fsIn;               // cycles per input sample
  const half = Math.ceil(4 / fc);           // ~4 cutoff periods each side
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i * ratio;
    const c = Math.round(t);
    let acc = 0, wsum = 0;
    for (let k = c - half; k <= c + half; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = k - t;
      const sinc = d === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * d) / (Math.PI * d);
      const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / (half + 1)) + 0.08 * Math.cos((2 * Math.PI * d) / (half + 1)); // Blackman
      acc += x[k] * sinc * w;
      wsum += sinc * w;
    }
    out[i] = wsum ? acc / wsum : 0;
  }
  return out;
}

/** Audio samples → a sensor window. One channel only: the same signal fills all three axes so the features stay
 *  defined; the baseline is learned from microphone windows, so it only compares sound with sound. */
export function audioWindow(audio: Float32Array, fsIn: number, rpm: number): Window {
  const y = resample(audio, fsIn);
  return { x: y, y, z: y, fs: FS, rpm };
}

export const micSupported = () =>
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== "undefined";

// Collects raw samples off the audio thread (an AudioWorklet), 128 frames at a time.
const WORKLET = `registerProcessor("spandan-tap", class extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
});`;

export interface MicEvents {
  onWindow(w: Window): void;
  onEnded(): void; // permission revoked, device unplugged, tab lost the mic
}

export class MicSensor {
  private constructor(private ctx: AudioContext, private stream: MediaStream) {}

  /** Asks for the microphone (call from a tap). Raw audio: no echo cancelling, noise suppression or gain control. */
  static async open(rpm: number, ev: MicEvents): Promise<MicSensor> {
    if (!micSupported()) throw new Error("This browser cannot use the microphone.");
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    const ctx = new AudioContext();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const src = ctx.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(ctx, "spandan-tap");
    const need = Math.round(ctx.sampleRate * WINDOW_SECONDS);
    let buf = new Float32Array(need), have = 0;
    tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
      let chunk = e.data;
      while (chunk.length) {
        const take = Math.min(chunk.length, need - have);
        buf.set(chunk.subarray(0, take), have);
        have += take;
        chunk = chunk.subarray(take);
        if (have === need) {
          ev.onWindow(audioWindow(buf, ctx.sampleRate, rpm)); // the audio itself is dropped right here
          buf = new Float32Array(need);
          have = 0;
        }
      }
    };
    src.connect(tap); // not connected to the speakers
    for (const t of stream.getAudioTracks()) t.addEventListener("ended", () => ev.onEnded());
    await ctx.resume();
    return new MicSensor(ctx, stream);
  }

  stop() {
    for (const t of this.stream.getTracks()) t.stop();
    void this.ctx.close();
  }
}
