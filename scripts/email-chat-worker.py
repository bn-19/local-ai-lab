"""Run one bounded email turn in the reserved local MLX process."""
import hashlib
import json
import pathlib
import sys
import time

import mlx.core as mx
from mlx_lm import load, stream_generate
from mlx_lm.sample_utils import make_sampler

root = pathlib.Path(__file__).resolve().parents[1]
run = pathlib.Path(sys.argv[1]).resolve()
if not run.is_relative_to(root / ".local-lab/reports"):
    raise ValueError("Invalid working directory")
data = json.loads((run / "input.json").read_text())
mx.set_memory_limit(8 * 1024**3)
mx.set_cache_limit(512 * 1024**2)
start = time.monotonic()
adapter = data.get("adapter")
model, tokenizer = load(data["model"], adapter_path=adapter, trust_remote_code=False)
messages = data.get("messages") or [
    {"role": "system", "content": data["system"]},
    {"role": "user", "content": json.dumps(data["brief"], ensure_ascii=False)},
]
prompt = tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=True, enable_thinking=False)
budget = data.get("budget")
output_tokens = budget["outputTokens"] if budget else 512
if budget and (output_tokens not in (256, 512, 768, 1536) or budget["contextTokens"] not in (2048, 4096, 8192)):
    raise ValueError("Unsupported conversation budget")
prompt_limit = budget["contextTokens"] - output_tokens if budget else 6900
if len(prompt) > prompt_limit:
    raise ValueError("Email thread exceeds the local context window")
parts = []
for token in stream_generate(model, tokenizer, prompt=prompt, sampler=make_sampler(temp=0), max_tokens=output_tokens):
    parts.append(token.text)
(run / "output.json").write_text(json.dumps({
    "raw": "".join(parts), "complete": token.finish_reason == "stop",
    "adapterSHA256": hashlib.sha256((pathlib.Path(adapter) / "adapters.safetensors").read_bytes()).hexdigest() if adapter else None,
    "elapsedMs": round(1000 * (time.monotonic() - start)),
}))
