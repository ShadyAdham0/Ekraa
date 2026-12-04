"""Export the Muaalem judge to a small ONNX model (phoneme head only), int8-quantized, so the judge runs without PyTorch.
Run once with a Python that has torch, transformers, onnx and onnxruntime:   python tools\\export_judge.py
(quran_muaalem and quran_transcript are taken from helper\\.venv when not installed there).
Writes models/judge/{judge.int8.onnx, phonemes.json, preprocessor_config.json}."""
import json, os, shutil, sys
sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "helper", ".venv", "Lib", "site-packages"))
for extra in os.environ.get("EXPORT_EXTRA_PATH", "").split(os.pathsep):  # e.g. another Python's site-packages that has the onnx package
    if extra:
        sys.path.append(extra)
import torch
from quran_muaalem.modeling.modeling_multi_level_ctc import Wav2Vec2BertForMultilevelCTC
from quran_muaalem.modeling.multi_level_tokenizer import MultiLevelTokenizer
from huggingface_hub import snapshot_download

NAME = "obadx/muaalem-model-v3_2"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "models", "judge")
os.makedirs(OUT, exist_ok=True)
src = snapshot_download(NAME)


class PhonemeHead(torch.nn.Module):
    """input_features [1, T, 160] -> log-probabilities of the phoneme level [1, T', V]"""
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, input_features, attention_mask):
        h = self.m.wav2vec2_bert(input_features, attention_mask=attention_mask)[0]
        h = self.m.dropout(h)
        return torch.log_softmax(self.m.level_to_lm_head["phonemes"](h), dim=-1)


model = Wav2Vec2BertForMultilevelCTC.from_pretrained(NAME).eval()
head = PhonemeHead(model).eval()
x = torch.randn(1, 200, 160)
mask = torch.ones(1, 200, dtype=torch.long)
fp32 = os.path.join(OUT, "judge.fp32.onnx")
torch.onnx.export(head, (x, mask), fp32, input_names=["input_features", "attention_mask"], output_names=["logprobs"],
                  dynamic_axes={"input_features": {1: "T"}, "attention_mask": {1: "T"}, "logprobs": {1: "F"}},
                  opset_version=17, do_constant_folding=True, dynamo=False)

print("exported", fp32, flush=True)
if len(sys.argv) > 1 and sys.argv[1] == "--export-only":  # quantize in another Python (see quantize below) when this one lacks onnxruntime
    q8 = None
else:
    from onnxruntime.quantization import quantize_dynamic, QuantType
    q8 = os.path.join(OUT, "judge.int8.onnx")
    quantize_dynamic(fp32, q8, weight_type=QuantType.QInt8, per_channel=True, reduce_range=False)

tok = MultiLevelTokenizer(NAME)
json.dump(tok.id_to_vocab["phonemes"], open(os.path.join(OUT, "phonemes.json"), "w", encoding="utf-8"), ensure_ascii=False)
shutil.copy(os.path.join(src, "preprocessor_config.json"), OUT)
print({f: os.path.getsize(os.path.join(OUT, f)) // 1_000_000 for f in os.listdir(OUT)}, "MB")
