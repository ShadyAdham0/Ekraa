// Soft synthesized sound effects (no audio files): start/stop chimes, ayah completed, mistake, surah finished.
let ctx = null, last = {};
const ac = () => { try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); } catch { ctx = null; } return ctx; };

/** one soft bell-like note */
function note(freq, t0, dur = 0.5, vol = 0.07, type = 'sine') {
  const c = ac(); if (!c) return;
  const t = c.currentTime + t0, o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.value = freq; o2.type = 'sine'; o2.frequency.value = freq * 2.01; // faint overtone = bell timbre
  const g2 = c.createGain(); g2.gain.value = 0.22; o2.connect(g2); g2.connect(g);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(c.destination); o.start(t); o2.start(t); o.stop(t + dur + 0.05); o2.stop(t + dur + 0.05);
}
const gate = (k, ms) => { const n = performance.now(); if (n - (last[k] || -1e9) < ms) return false; last[k] = n; return true; };

export const sfx = {
  enabled: true,
  prime() { if (this.enabled) ac(); },
  start() { if (!this.enabled) return; note(523.25, 0, 0.28, 0.06); note(783.99, 0.09, 0.4, 0.06); }, // C5 -> G5 (rising)
  stop() { if (!this.enabled) return; note(783.99, 0, 0.22, 0.05); note(523.25, 0.08, 0.34, 0.05); }, // falling
  ayah() { if (!this.enabled || !gate('ayah', 600)) return; note(880, 0, 0.5, 0.05); note(1318.5, 0.07, 0.6, 0.04); }, // soft ding
  mistake() { if (!this.enabled || !gate('mistake', 1500)) return; note(311.13, 0, 0.28, 0.05, 'triangle'); note(293.66, 0.1, 0.3, 0.04, 'triangle'); }, // low, gentle two-note
  done() { if (!this.enabled) return; [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => note(f, i * 0.1, 0.7, 0.05)); }, // surah complete arpeggio
};
