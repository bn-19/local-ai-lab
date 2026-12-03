"""Exercise model approval through the real companion API and Device worker."""
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time
from contextlib import ExitStack, closing, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener, Request

ROOT = Path(__file__).resolve().parents[2]
MODEL = 'qwen2.5-coder:1.5b'
MANIFEST = json.loads((ROOT / 'lib/manifests/qwen2.5-coder-1.5b.json').read_bytes())
LOCAL_HTTP = build_opener(ProxyHandler({}))


def require_file(path):
    if not path.is_file():
        raise RuntimeError(f'Missing offline prerequisite: {path}')
    return path


def free_ports(count):
    with ExitStack() as stack:
        sockets = [stack.enter_context(closing(socket.socket())) for _ in range(count)]
        for sock in sockets:
            sock.bind(('127.0.0.1', 0))
        return [sock.getsockname()[1] for sock in sockets]


@contextmanager
def registry(files):
    calls = []
    paused = threading.Event()
    resume = threading.Event()
    weight = MANIFEST['layers'][0]['digest']

    class Mirror(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            prefix = '/v2/library/qwen2.5-coder/blobs/'
            digest = self.path.removeprefix(prefix)
            if not self.path.startswith(prefix) or digest not in files:
                self.send_error(404)
                return
            calls.append(digest)
            self.send_response(200)
            self.send_header('Content-Length', str(files[digest].stat().st_size))
            self.end_headers()
            try:
                with files[digest].open('rb') as src:
                    self.wfile.write(src.read(4096))
                    self.wfile.flush()
                    if digest == weight and not resume.is_set():
                        paused.set()
                        if not resume.wait(90):
                            return
                    shutil.copyfileobj(src, self.wfile, 1024 * 1024)
            except (BrokenPipeError, ConnectionResetError):
                pass  # The companion closed the in-flight GET on cancellation.

    with ThreadingHTTPServer(('127.0.0.1', 0), Mirror) as mirror:
        thread = threading.Thread(target=mirror.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{mirror.server_port}', calls, paused, resume
        finally:
            resume.set()
            mirror.shutdown()
            thread.join()


@contextmanager
def service(command, cwd, env, name):
    # These test-owned process groups include Terse's compiler and actor hosts.
    with (cwd / (name + '.log')).open('wb') as log:
        child = subprocess.Popen(command, cwd=cwd, env=env, start_new_session=True,
                                 stdout=log, stderr=subprocess.STDOUT)
        try:
            yield child
        finally:
            try:
                os.killpg(child.pid, signal.SIGTERM)
                child.wait(timeout=5)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                pass
            finally:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                child.wait()


def wait_for(description, predicate, seconds=90):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = predicate()
        if result:
            return result
        time.sleep(.15)
    raise TimeoutError('Timed out waiting for ' + description)


def exercise(api, calls, paused, resume):
    def approve():
        return api('models/recommend', {'request': 'Explain this Python function',
                                        'inputKind': 'code'})['approval']

    def install(approval):
        return api('models/install', approval)['jobId']

    def terminal(job_id):
        def poll():
            job = api('jobs/' + job_id)
            return job if job['status'] in ('cancelled', 'failed', 'ready', 'interrupted') else None
        return wait_for('terminal state of job ' + job_id, poll)

    approval = approve()
    assert approval['model'] == MODEL
    descriptors = [MANIFEST['config'], *MANIFEST['layers']]
    assert approval['byteLimit'] == sum(blob['size'] for blob in descriptors)
    active = install(approval)
    assert paused.wait(60), 'Worker did not request the weight blob'
    wait_for('partial weight transfer', lambda: api('jobs/' + active).get(
        'progress', {}).get('completed', 0) > MANIFEST['config']['size'])

    queued = install(approval)
    assert api('jobs/' + queued)['status'] == 'queued'
    api('jobs/' + queued + '/cancel', {})
    assert terminal(queued)['status'] == 'cancelled'
    api('jobs/' + active + '/cancel', {})
    assert terminal(active)['status'] == 'cancelled'
    resume.set()

    before = list(calls)
    assert before == [b['digest'] for b in descriptors[:2]], before
    retry = terminal(install(approval))
    assert retry['status'] == 'failed' and 'Review setup again' in retry['error'], retry
    assert calls == before, 'Original approval allowed another registry request'

    fresh = approve()
    assert fresh['recommendationId'] != approval['recommendationId']
    assert all(fresh[key] == approval[key] for key in ('model', 'digest', 'byteLimit'))
    result = terminal(install(fresh))
    assert result['status'] == 'ready', result
    assert result['result']['digest'] == approval['digest']
    assert calls[len(before):] == [b['digest'] for b in MANIFEST['layers']]
    print('PASS: queued and active jobs cancelled; original approval retry refused with zero GETs; '
          'fresh approval reused the config blob and completed with the approved digest.')


def main():
    assets = Path(os.environ.get('LOCAL_LAB_ACCEPTANCE_ASSETS', ROOT / '.local-lab')).resolve()
    deps = ROOT / 'node_modules'
    bun = require_file(deps / '.bin/bun')
    ollama = require_file(assets / 'runtime/ollama')
    version = json.loads(require_file(deps / 'durable-actors/package.json').read_bytes())['version']
    binary = require_file(Path(os.environ.get('DURABLE_ACTORS_BINARY',
        Path.home() / '.cache/durable-actors' / version / 'darwin-arm64/durable-actors')).resolve())
    files = {b['digest']: require_file(assets / 'models/blobs' / b['digest'].replace(':', '-'))
             for b in [MANIFEST['config'], *MANIFEST['layers']]}

    with tempfile.TemporaryDirectory(prefix='lab-approval-') as tmp, ExitStack() as stack:
        work = Path(tmp)
        for name in ('package.json', 'tsconfig.json'):
            shutil.copy(ROOT / name, work / name)
        shutil.copytree(ROOT / 'src', work / 'src')
        (work / 'node_modules').symlink_to(deps.resolve(), target_is_directory=True)
        actor, model, companion = free_ports(3)
        mirror, calls, paused, resume = stack.enter_context(registry(files))
        secret = secrets.token_hex(32)
        env = dict(PATH=str(deps / '.bin') + os.pathsep + os.environ['PATH'], HOME=tmp,
                   DURABLE_ACTORS_BINARY=str(binary), DURABLE_ACTORS_DATA_DIR=str(work / 'actors'),
                   TERSE_ACTOR_URL=f'http://127.0.0.1:{actor}/v1/projects/local/actors',
                   TERSE_ACTOR_SECRET=secret, TERSE_API_KEY=secret, DURABLE_ACTORS_SECRET=secret,
                   OLLAMA_HOST=f'127.0.0.1:{model}', OLLAMA_NO_CLOUD='1',
                   OLLAMA_MODELS=str(work / '.local-lab/models'), PORT=str(companion),
                   TEST_OLLAMA=f'http://127.0.0.1:{model}', TEST_REGISTRY=mirror)
        children = []
        for name, command in [
            ('actors', [bun, deps / 'terse-cli/dist/index.js', 'actor', 'dev', '--port', str(actor)]),
            ('ollama', [ollama, 'serve']),
            ('companion', ['node', '--import', ROOT / 'tools/acceptance/loopback-download.mjs',
                           ROOT / 'server.mjs'])
        ]:
            children.append(stack.enter_context(service(command, work, env, name)))

        def api(route, body=None):
            token = (work / '.local-lab/pairing-token').read_text().strip()
            request = Request(f'http://127.0.0.1:{companion}/api/' + route,
                              data=None if body is None else json.dumps(body).encode(),
                              headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
            with LOCAL_HTTP.open(request, timeout=15) as response:
                return json.load(response)

        def healthy():
            for child in children:
                if child.poll() is not None:
                    raise RuntimeError(f'{child.args[0]} exited with status {child.returncode}')
            try:
                return api('health')['status'] == 'ready'
            except HTTPError:
                raise
            except OSError:
                return False

        wait_for('isolated companion, Terse and Ollama', healthy, 180)
        exercise(api, calls, paused, resume)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run this test with Python assertions enabled')
    def terminate(*_):
        raise SystemExit(143)
    signal.signal(signal.SIGTERM, terminate)
    main()
