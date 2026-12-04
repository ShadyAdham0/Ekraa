"""The judge without PyTorch: the Muaalem phoneme model exported to int8 ONNX (tools/export_judge.py), run with onnxruntime.
Feature extraction re-implements the model's own (SeamlessM4T: 80 Kaldi mel bins, per-bin normalisation, frames stacked
in pairs) in numpy, so neither torch nor transformers is needed."""
import json, os
import numpy as np
import onnxruntime as ort

HERE = os.path.dirname(os.path.abspath(__file__))
DIR = os.environ.get("EKRAA_JUDGE_DIR") or next(
    (d for d in (os.path.join(HERE, "..", "models", "judge"), os.path.join(HERE, "models", "judge")) if os.path.exists(os.path.join(d, "judge.int8.onnx"))),
    os.path.join(HERE, "..", "models", "judge"))


def _mel_bank(n_fft_bins=257, n_mels=80, fmin=20.0, fmax=8000.0, sr=16000):
    mel = lambda f: 1127.0 * np.log(1.0 + f / 700.0)  # Kaldi mel scale
    mel_freqs = np.linspace(mel(fmin), mel(fmax), n_mels + 2)
    fft_freqs = mel(sr / ((n_fft_bins - 1) * 2) * np.arange(n_fft_bins))
    diff = np.diff(mel_freqs)
    slopes = mel_freqs[None, :] - fft_freqs[:, None]
    down = -slopes[:, :-2] / diff[:-1]
    up = slopes[:, 2:] / diff[1:]
    return np.maximum(0.0, np.minimum(down, up))  # [257, 80]


_WINDOW = np.power(np.hanning(400), 0.85)  # "povey"
_MEL = _mel_bank()


def features(wave):
    """16 kHz float wave -> (input_features [1, T, 160], attention_mask [1, T]) exactly like the model's feature extractor."""
    x = np.asarray(wave, dtype=np.float64) * 32768.0
    n = 1 + (len(x) - 400) // 160 if len(x) >= 400 else 0
    if n <= 1:
        return None, None
    idx = np.arange(400)[None, :] + 160 * np.arange(n)[:, None]
    fr = x[idx]
    fr = fr - fr.mean(axis=1, keepdims=True)
    fr[:, 1:] = fr[:, 1:] - 0.97 * fr[:, :-1]
    fr[:, 0] *= 1 - 0.97
    fr *= _WINDOW
    spec = np.abs(np.fft.rfft(fr, n=512, axis=1)) ** 2
    m = np.log(np.maximum(1.192092955078125e-07, spec @ _MEL))
    m = (m - m.mean(0, keepdims=True)) / np.sqrt(m.var(0, ddof=1, keepdims=True) + 1e-7)
    n2 = n - n % 2
    feats = m[:n2].reshape(1, n2 // 2, 160).astype(np.float32)
    return feats, np.ones((1, n2 // 2), dtype=np.int64)


class Text:
    def __init__(self, text, probs):
        self.text, self.probs = text, probs


class Judge:
    def __init__(self, threads=None):
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads or max(1, (os.cpu_count() or 4) // 2)
        self.sess = ort.InferenceSession(os.path.join(DIR, "judge.int8.onnx"), so, providers=["CPUExecutionProvider"])
        self.vocab = {int(k): v for k, v in json.load(open(os.path.join(DIR, "phonemes.json"), encoding="utf-8")).items()}

    def phonemes(self, wave):
        """What was said, as phonemes, with the model's confidence for each one (mean of its frames' best probability)."""
        f, mask = features(wave)
        if f is None:
            return Text("", [])
        lp = self.sess.run(["logprobs"], {"input_features": f, "attention_mask": mask})[0][0]
        ids, best = lp.argmax(-1), np.exp(lp.max(-1))
        text, probs, i = "", [], 0
        while i < len(ids):
            j = i
            while j < len(ids) and ids[j] == ids[i]:
                j += 1
            if ids[i] != 0:  # 0 = blank
                text += self.vocab[int(ids[i])]
                probs.append(float(best[i:j].mean()))
            i = j
        return Text(text, probs)
