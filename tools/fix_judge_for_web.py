"""Make the int8 judge model runnable in browsers (onnxruntime-web has no ConvInteger): every ConvInteger becomes
DequantizeLinear(weights) + a float Conv. Weights stay int8, so the file stays the same size.
    python tools/fix_judge_for_web.py   -> models/judge/judge.web.onnx"""
import os, onnx
from onnx import helper

D = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "models", "judge")
m = onnx.load(os.path.join(D, "judge.int8.onnx"))
g = m.graph
prod = {o: n for n in g.node for o in n.output}
cons = {}
for n in g.node:
    for i in n.input:
        cons.setdefault(i, []).append(n)
drop, add, done = set(), [], 0
for n in list(g.node):
    if n.op_type != "ConvInteger":
        continue
    xq, wq, _, wz = n.input
    dq = prod[xq]                       # DynamicQuantizeLinear(x)
    cast = cons[n.output[0]][0]         # Cast(int32 -> float)
    mul = cons[cast.output[0]][0]       # Mul(cast, x_scale * w_scale)
    scales = prod[mul.input[1]]          # Mul(x_scale, w_scale)
    w_scale = [i for i in scales.input if i != dq.output[1]][0]
    x = dq.input[0]
    wf = wq + "_dequant"
    add.append((n, [helper.make_node("DequantizeLinear", [wq, w_scale, wz], [wf], name=n.name + "_dq", axis=0),
                    helper.make_node("Conv", [x, wf], [mul.output[0]], name=n.name + "_float", **{a.name: helper.get_attribute_value(a) for a in n.attribute})]))
    drop |= {n.name, cast.name, mul.name, scales.name}
    if all(c.op_type == "ConvInteger" for c in cons[dq.output[0]]):
        drop.add(dq.name)
    done += 1
new = []
for n in g.node:  # keep topological order: replacements go where the ConvInteger was
    rep = next((r for c, r in add if c is n), None)
    if rep:
        new += rep
    elif n.name not in drop:
        new.append(n)
del g.node[:]
g.node.extend(new)
out = os.path.join(D, "judge.web.onnx")
onnx.save(m, out)
onnx.checker.check_model(out)
print("replaced", done, "ConvInteger;", os.path.getsize(out) // 1_000_000, "MB")
