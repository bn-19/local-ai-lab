"""Local pairwise judge for background improvement (lib/improvement-judge.mjs).

Invoked only by the improvement job while it holds its Device reservation
(lib/improvement-runtime.mjs runLocalJudge). Loads the original MLX base model
without any adapter, generates a short answer for each prompt at temperature
0, and writes the raw text to output.json. It runs no model-written code: the
answers are parsed strictly in Node. Missing or malformed verdicts make the
comparison inconclusive.
"""
import json
import pathlib
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
MAX_PROMPTS = 200
MAX_TOKENS = 32
MAX_MESSAGE_CHARS = 16000


def _reject_constant(value):
    raise ValueError(f'Non-finite JSON value is not allowed: {value}')


def checked_input(run):
    """Validate the run folder and its input before any model is loaded."""
    run = pathlib.Path(run).resolve()
    if not run.is_relative_to(ROOT / '.local-lab' / 'finetune'):
        raise ValueError('The judge run must stay in local training storage')
    data = json.loads((run / 'input.json').read_text(), parse_constant=_reject_constant)
    if not isinstance(data, dict):
        raise ValueError('Judge input must be an object')
    model = data.get('model')
    if not isinstance(model, str) or not pathlib.Path(model).is_dir():
        raise ValueError('The judge model must be a local folder')
    max_tokens = data.get('maxTokens', 16)
    if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or not 1 <= max_tokens <= MAX_TOKENS:
        raise ValueError(f'maxTokens must be 1 to {MAX_TOKENS}')
    prompts = data.get('prompts')
    if not isinstance(prompts, list) or not 1 <= len(prompts) <= MAX_PROMPTS:
        raise ValueError(f'The judge needs 1 to {MAX_PROMPTS} prompts')
    ids = set()
    for prompt in prompts:
        if not isinstance(prompt, dict) or not isinstance(prompt.get('id'), str) or not prompt['id'] or prompt['id'] in ids:
            raise ValueError('Each judge prompt needs a unique id')
        ids.add(prompt['id'])
        messages = prompt.get('messages')
        if not isinstance(messages, list) or [m.get('role') if isinstance(m, dict) else None for m in messages] != ['system', 'user']:
            raise ValueError('Each judge prompt is one system and one user message')
        if any(not isinstance(m.get('content'), str) or len(m['content']) > MAX_MESSAGE_CHARS for m in messages):
            raise ValueError('Judge messages must be bounded text')
    return run, str(pathlib.Path(model).resolve()), max_tokens, prompts


def main(directory):
    run, model_path, max_tokens, prompts = checked_input(directory)
    import mlx.core as mx
    from mlx_lm import load, generate
    from mlx_lm.sample_utils import make_sampler
    mx.set_memory_limit(8 * 1024**3)
    mx.set_cache_limit(512 * 1024**2)
    mx.random.seed(7)
    started = time.monotonic()
    model, tokenizer = load(model_path, trust_remote_code=False)
    outputs = []
    for index, prompt in enumerate(prompts):
        text = tokenizer.apply_chat_template(prompt['messages'], tokenize=False, add_generation_prompt=True, enable_thinking=False)
        raw = generate(model, tokenizer, prompt=text, max_tokens=max_tokens, sampler=make_sampler(temp=0), verbose=False)
        outputs.append({'id': prompt['id'], 'raw': raw})
        print(f'Judging {index + 1} of {len(prompts)}', flush=True)
    (run / 'output.json').write_text(json.dumps({
        'outputs': outputs, 'loadedModelPath': model_path, 'adapter': None,
        'elapsedSeconds': round(time.monotonic() - started, 3), 'peakMemoryBytes': mx.get_peak_memory(),
    }))


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == 'check':
        # Validate an input folder without loading a model (tests).
        checked_input(sys.argv[2])
        print('ok')
    elif len(sys.argv) == 2:
        main(sys.argv[1])
    else:
        raise SystemExit('Usage: improvement-judge-worker.py <run-directory>')
