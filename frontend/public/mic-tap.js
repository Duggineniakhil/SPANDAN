// Collects raw microphone samples off the audio thread, 128 frames at a time (loaded by src/lib/mic.ts).
registerProcessor("spandan-tap", class extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
});
