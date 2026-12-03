// Forwards mic audio in ~64 ms blocks to the main thread.
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.q = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.q[this.n++] = ch[i];
        if (this.n === this.q.length) { this.port.postMessage(this.q.slice()); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('tap', Tap);
