// The phone's own speech engine, inside the Android app only (android/: Bridge.java, Engine.java): the same model as in the
// browser, run by Android's ONNX Runtime. The page sends the features js/asr.js makes and gets the model's answers back.
//   await native.ready()             the model is loaded (rejects if it could not be)
//   native.use(light)               the half-size model for slow phones, or the full one again
//   await native.run(feats, frames)  {lp, T, V, ph, P, ms}: letters T x V and sounds T x P as log-probabilities, or null when a newer request took its place
const port = globalThis.EkraaNative; // the message format is described in Bridge.java

export const native = port ? connect() : null; // null in a browser

function connect() {
  const wait = new Map(); let seq = 0, binary = true, hello = null, up, down;
  port.onmessage = ({ data }) => {
    if (typeof data === 'string') {
      if (data[0] === '{') { // the answer to hello
        const r = JSON.parse(data);
        if (!r.ok) return down(new Error(r.error || 'the model did not load'));
        binary = r.binary; return up();
      }
      data = fromB64(data);
    }
    const [id, status, T, V, P] = new Int32Array(data, 0, 5), w = wait.get(id);
    if (!w) return;
    wait.delete(id);
    if (status === 2) w.no(new Error(new TextDecoder().decode(new Uint8Array(data, 24)) || 'the model failed'));
    else if (status === 1) w.ok(null);
    else { const x = new Float32Array(data, 24); w.ok({ lp: x.subarray(0, T * V), ph: P ? x.subarray(T * V, T * (V + P)) : undefined, T, V, P, ms: new Float32Array(data, 20, 1)[0] }); }
  };
  const ready = () => (hello ||= new Promise((ok, no) => { up = ok; down = no; port.postMessage('hello'); }));
  return {
    ready,
    /** the half-size model (light) or the full one, from the next run on */
    use(light) { port.postMessage(light ? 'light' : 'full'); },
    async run(feats, frames) {
      await ready();
      const id = ++seq, msg = new ArrayBuffer(8 + feats.byteLength);
      new Int32Array(msg, 0, 2).set([id, frames]); new Float32Array(msg, 8).set(feats);
      return new Promise((ok, no) => { wait.set(id, { ok, no }); port.postMessage(binary ? msg : toB64(new Uint8Array(msg))); });
    },
  };
}

function toB64(b) { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); }
function fromB64(s) { return Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer; }
