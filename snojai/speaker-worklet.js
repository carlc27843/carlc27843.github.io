// Runs in the browser's audio thread. Plays what the game has put in its ring of finished sound (see web/WebMain.cpp).
class SnojaiSpeaker extends AudioWorkletProcessor {
  constructor({ processorOptions: { memory, ring, size } }) {
    super();
    this.size = size;
    this.left = new Float32Array(memory, ring, size);
    this.right = new Float32Array(memory, ring + size * 4, size);
    this.count = new Int32Array(memory, ring + size * 8, 3); // frames made, frames played, and times it ran dry
  }
  process(inputs, [out]) {
    const frames = out[0].length, played = Atomics.load(this.count, 1), ready = (Atomics.load(this.count, 0) - played) | 0;
    if (ready < frames) {
      Atomics.add(this.count, 2, 1);
      Atomics.notify(this.count, 1);
      return true; // silence
    }
    for (let i = 0; i < frames; i++) {
      const at = ((played + i) >>> 0) % this.size;
      out[0][i] = this.left[at];
      (out[1] ?? out[0])[i] = this.right[at];
    }
    Atomics.store(this.count, 1, (played + frames) | 0);
    Atomics.notify(this.count, 1);
    return true;
  }
}
registerProcessor('snojai-speaker', SnojaiSpeaker);
