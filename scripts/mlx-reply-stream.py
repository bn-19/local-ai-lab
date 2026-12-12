"""Run the MLX chat worker unchanged and report its reply while it is written.

scripts/email-chat-worker.py is part of every saved chat binding's identity,
so editing it would force each tuned chat adapter to be retested. This wrapper
leaves it as it is: it wraps mlx_lm.stream_generate, which the worker imports,
and prints each new piece of reply text as one JSON line on stdout. The
tokens, sampling and output.json stay exactly the worker's own; the lines are
only a preview for the chat.
"""
import json
import pathlib
import runpy
import sys

import mlx_lm

worker = pathlib.Path(__file__).resolve().parent / "email-chat-worker.py"
generate = mlx_lm.stream_generate


def streaming(*args, **kwargs):
    for response in generate(*args, **kwargs):
        if response.text:
            sys.stdout.write(json.dumps({"type": "text", "text": response.text}) + "\n")
            sys.stdout.flush()
        yield response


mlx_lm.stream_generate = streaming
sys.argv = [str(worker), *sys.argv[1:]]
runpy.run_path(str(worker), run_name="__main__")
