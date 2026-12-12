"""Fixed local QLoRA experiment. Invoked only while holding a Device reservation."""
import sys, json, os, pathlib, subprocess, time, hashlib, importlib.metadata, math, re, unicodedata, difflib, collections

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _integer(value, label, minimum=0):
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ValueError(f'{label} must be an integer >= {minimum}')
    return value


def _finite_number(value, label, minimum=0):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < minimum:
        raise ValueError(f'{label} must be a finite number >= {minimum}')
    return value


# Held-out free-text replies (background model improvement) are scored with a
# tolerant, deterministic rule instead of exact equality: the texts are
# normalised (Unicode NFKC, case-folded, punctuation and spacing collapsed) and
# pass when their token-overlap F1 or character similarity reaches the
# threshold. Fixed checks and every other case stay exact. This is a rough
# measure of "close to the reply the person kept", not a judgement of quality.
# For background improvement this is only a recorded secondary number: the
# companion (lib/model-improvement.mjs promotionDecision) asks a local
# pairwise judge (scripts/improvement-judge-worker.py) about held-out replies,
# and when the judge can't decide the current version stays. The gate below
# is recorded in result.json but never keeps a background-improvement
# candidate.
SIMILAR_THRESHOLD = 0.6


def _normalise_text(value):
    text = unicodedata.normalize('NFKC', str(value)).casefold()
    text = re.sub(r'[^\w\s]', ' ', text)
    return ' '.join(text.split())


# Both texts are capped before comparing. SequenceMatcher is much worse than
# quadratic on repetitive text (two 4000-character texts can take seconds),
# so its character comparison uses only the first MATCHER_CHARS; the token
# overlap uses up to SIMILARITY_CHARS.
SIMILARITY_CHARS = 8000
MATCHER_CHARS = 2000


def text_similarity(candidate, expected):
    a, b = _normalise_text(str(candidate)[:SIMILARITY_CHARS * 2])[:SIMILARITY_CHARS], _normalise_text(str(expected)[:SIMILARITY_CHARS * 2])[:SIMILARITY_CHARS]
    if a == b:
        return 1.0
    if not a or not b:
        return 0.0
    ta, tb = a.split(), b.split()
    common = sum((collections.Counter(ta) & collections.Counter(tb)).values())
    f1 = 0.0 if not common else 2 * common / (len(ta) + len(tb))
    return max(f1, difflib.SequenceMatcher(None, a[:MATCHER_CHARS], b[:MATCHER_CHARS], autojunk=False).ratio())


def case_passes(case, plan):
    expected = case.get('expected')
    if case.get('match') == 'similar' and case.get('critical') is not True:
        if not isinstance(plan, dict) or not isinstance(plan.get('text'), str) or not isinstance(expected, dict) or not isinstance(expected.get('text'), str):
            return False
        return text_similarity(plan['text'], expected['text']) >= SIMILAR_THRESHOLD
    return plan == expected


def _validate_evaluation(name, evidence, final_cases):
    if not isinstance(evidence, dict) or not isinstance(evidence.get('cases'), list):
        raise ValueError(f'{name} evaluation cases are required')
    cases = evidence['cases']
    if len(cases) != len(final_cases):
        raise ValueError(f'{name} evaluation does not match final case count')
    final_ids = [case.get('id') for case in final_cases]
    if any(not isinstance(case_id, str) or not case_id for case_id in final_ids) or len(set(final_ids)) != len(final_ids):
        raise ValueError('Final case IDs must be unique non-empty strings')
    for index, (case, final_case) in enumerate(zip(cases, final_cases)):
        if not isinstance(case, dict) or case.get('id') != final_case['id'] or case.get('expected') != final_case.get('expected'):
            raise ValueError(f'{name} case {index} does not have the identical final ID and expected plan')
        if not isinstance(case.get('passed'), bool):
            raise ValueError(f'{name} case {case["id"]} has invalid pass evidence')
        if case['passed'] != case_passes(final_case, case.get('plan')):
            raise ValueError(f'{name} case {case["id"]} pass evidence disagrees with its plan')
        if 'elapsedSeconds' in case:
            _finite_number(case['elapsedSeconds'], f'{name} case elapsedSeconds')
    score = _integer(evidence.get('score'), f'{name} score')
    if score != sum(case['passed'] for case in cases):
        raise ValueError(f'{name} score disagrees with case evidence')
    if score > len(cases):
        raise ValueError(f'{name} score exceeds final case count')
    if 'peakMemoryBytes' in evidence:
        _finite_number(evidence['peakMemoryBytes'], f'{name} peakMemoryBytes')
    return cases, score


def evaluate_promotion_gate(baseline, adapted, final_cases, require_critical_gate=False, model_improvement=False):
    """Validate evidence and return the one promotion decision used by the worker."""
    if not isinstance(require_critical_gate, bool):
        raise ValueError('requireCriticalGate must be a boolean')
    if not isinstance(final_cases, list) or not final_cases:
        raise ValueError('Final cases are required')
    baseline_cases, baseline_score = _validate_evaluation('baseline', baseline, final_cases)
    adapted_cases, adapted_score = _validate_evaluation('adapted', adapted, final_cases)
    nonzero_lora_b = _integer(adapted.get('nonzeroLoRABParameters'), 'adapted nonzeroLoRABParameters')
    critical_ids = [case['id'] for case in final_cases if case.get('critical') is True]
    if (require_critical_gate or model_improvement) and not critical_ids:
        raise ValueError('Critical final cases are required')
    baseline_by_id = {case['id']: case for case in baseline_cases}
    adapted_by_id = {case['id']: case for case in adapted_cases}
    candidate_failures = [case_id for case_id in critical_ids if not adapted_by_id[case_id]['passed']]
    regressions = [case_id for case_id in critical_ids if baseline_by_id[case_id]['passed'] and not adapted_by_id[case_id]['passed']]
    aggregate_improved = adapted_score > baseline_score
    weights_changed = nonzero_lora_b > 0
    critical_passed = not candidate_failures
    no_critical_regression = not regressions
    strict_checks = weights_changed and critical_passed and no_critical_regression
    promoted = aggregate_improved and (strict_checks if require_critical_gate else True)
    task_gain = any(case.get('critical') is False and case['id'].startswith('heldout-') and
                    not baseline_by_id[case['id']]['passed'] and adapted_by_id[case['id']]['passed'] for case in final_cases)
    regression = any(case['passed'] and not adapted_by_id[case['id']]['passed'] for case in baseline_cases)
    if model_improvement:
        promoted = promoted and strict_checks and task_gain and not regression
    reasons = []
    if model_improvement and not task_gain:
        reasons.append('no_heldout_task_gain')
    if model_improvement and regression:
        reasons.append('paired_regression')
    if not aggregate_improved:
        reasons.append('aggregate_not_strictly_better')
    if require_critical_gate and not weights_changed:
        reasons.append('lora_b_unchanged')
    if require_critical_gate and not critical_passed:
        reasons.append('critical_candidate_failure')
    if require_critical_gate and not no_critical_regression:
        reasons.append('critical_regression')
    return {
        'policy': 'model-improvement-heldout-v1' if model_improvement else ('strict-critical-v1' if require_critical_gate else 'legacy-strict-score-v1'),
        'selected': 'adapter' if promoted else 'baseline',
        'promoted': promoted,
        'aggregate': {
            'baselineScore': baseline_score,
            'candidateScore': adapted_score,
            'total': len(final_cases),
            'strictlyImproved': aggregate_improved,
        },
        'weights': {'nonzeroLoRABParameters': nonzero_lora_b, 'changed': weights_changed},
        'critical': {
            'required': require_critical_gate,
            'ids': critical_ids,
            'candidateFailures': candidate_failures,
            'baselinePassingRegressions': regressions,
            'allCandidatePassed': critical_passed,
            'noBaselinePassingRegression': no_critical_regression,
        },
        'reasons': reasons,
    }


def _reject_constant(value):
    raise ValueError(f'Non-finite JSON value is not allowed: {value}')


def _json_load(path):
    return json.loads(path.read_text(), parse_constant=_reject_constant)


def _write_json(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False))


def _announce(message):
    print(message, flush=True)


def _load_context(directory):
    run = pathlib.Path(directory).resolve()
    if not run.is_relative_to(ROOT / '.local-lab' / 'finetune'):
        raise ValueError('Run must stay in local training storage')
    manifest = _json_load(run / 'manifest.json')
    model_path = str(ROOT / manifest['model']['path'])
    return run, manifest, model_path


def _configure_local_runtime():
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['HF_HOME'] = str(ROOT / '.local-lab/huggingface')
    os.environ['TOKENIZERS_PARALLELISM'] = 'false'


def _configure_mlx(limit_gb=16):
    import mlx.core as mx
    mx.set_memory_limit(limit_gb * 1024**3)
    mx.set_cache_limit(512 * 1024**2)
    mx.random.seed(7)
    return mx


def _memory_limit_gb(manifest):
    # Fitted conversation settings carry an MLX allocator guideline sized from
    # this Mac's budget (lib/tuning-tiers.mjs), in whole GiB from 4 to 16.
    # This does not cap process memory or change MLX-LM's wired-memory setting.
    # Runs without tuning settings keep the earlier setting.
    tuning = manifest.get('tuning')
    if tuning is not None:
        limit = tuning.get('mlxMemoryLimitGB') if isinstance(tuning, dict) else None
        if type(limit) is not int or not 4 <= limit <= 16:
            raise ValueError('Unreviewed tuning memory limit')
        return limit
    return 8 if manifest.get('requireCriticalGate') else 16


# ── Fitting the settings to this Mac (lib/tuning-tiers.mjs) ────────────────
# The app plans the settings from an estimate. Before training, a short trial
# run with the planned settings measures MLX's real peak memory. When the
# peak comes within TRIAL_PEAK_SHARE of the budget, or the trial runs out of
# memory, the next smaller settings are tried. During training, an
# out-of-memory failure retries with the next smaller settings. Every trial
# and step-down is recorded in tuning-fit.json and result.json.
TRIAL_ITERATIONS = 3
TRIAL_PEAK_SHARE = 0.9
MAX_TRIALS = 3
MAX_TRAINING_STEP_DOWNS = 2
NOT_ENOUGH_MEMORY = 'This Mac doesn’t have enough free memory to tune right now. Close other apps and try again.'
TOO_LONG = 'An example is too long for local tuning. Shorten it and retry.'
_MEMORY_SIGNS = re.compile(r'out of memory|insufficient memory|failed to allocate|unable to allocate|memory limit|kIOGPUCommandBufferCallbackErrorOutOfMemory|std::bad_alloc|MemoryError', re.IGNORECASE)


def _fitted_steps(manifest):
    # The planned settings, then the smaller ones the app listed. None for
    # runs without fitted settings (personal profiles, email, retail).
    tuning = manifest.get('tuning')
    if not isinstance(tuning, dict) or 'fallbacks' not in tuning:
        return None
    def step(value):
        if not isinstance(value, dict) or not isinstance(value.get('label'), str) or len(value['label']) > 120:
            raise ValueError('Unreviewed tuning settings')
        for key, low, high in (('numLayers', 1, 64), ('rank', 1, 64), ('maxSeqLength', 256, 4096)):
            if type(value.get(key)) is not int or not low <= value[key] <= high:
                raise ValueError('Unreviewed tuning settings')
        return {'label': value['label'], 'numLayers': value['numLayers'], 'rank': value['rank'], 'maxSeqLength': value['maxSeqLength']}
    settings = tuning.get('settings')
    fallbacks = tuning.get('fallbacks')
    if not isinstance(settings, dict) or not isinstance(fallbacks, list) or len(fallbacks) > 8:
        raise ValueError('Unreviewed tuning settings')
    budget = tuning.get('budgetBytes')
    if budget is not None and (type(budget) is not int or budget <= 0):
        raise ValueError('Unreviewed tuning settings')
    return [step({**settings, 'label': tuning.get('label')})] + [step(item) for item in fallbacks], budget


def _apply_settings(config, settings):
    return {**config, 'num_layers': settings['numLayers'], 'max_seq_length': settings['maxSeqLength'],
            'lora_parameters': {**config['lora_parameters'], 'rank': settings['rank']}}


def _failure_kind(completed):
    # 'memory', 'too-long' or None (any other failure, which is not retried).
    text = (completed.stderr or b'').decode('utf-8', 'replace')
    if TOO_LONG in text:
        return 'too-long'
    # A process killed by a signal (for example by macOS under memory
    # pressure) or an allocator error counts as running out of memory.
    if completed.returncode < 0 or _MEMORY_SIGNS.search(text):
        return 'memory'
    return None


def _phase(phase, run, started, capture=False):
    remaining = max(1, 900 - (time.monotonic() - started))
    completed = subprocess.run([sys.executable, '-I', __file__, phase, str(run)], timeout=remaining,
                               stderr=subprocess.PIPE if capture else None)
    if capture and completed.stderr:
        sys.stderr.write(completed.stderr.decode('utf-8', 'replace')[-8000:])
        sys.stderr.flush()
    return completed


def _fit_settings(run, manifest, started):
    fitted = _fitted_steps(manifest)
    if fitted is None:
        return None
    steps, budget = fitted
    config = _json_load(run / 'config.json')
    trials = []
    chosen = None
    for index, settings in enumerate(steps[:MAX_TRIALS]):
        _announce(f'Checking memory use with a short trial: {settings["label"]}')
        _write_json(run / 'trial-config.json', {**_apply_settings(config, settings), 'iters': TRIAL_ITERATIONS,
            'save_every': TRIAL_ITERATIONS, 'steps_per_report': 1, 'steps_per_eval': 1000, 'val_batches': 1,
            'adapter_path': str(run / 'trial-adapter')})
        (run / 'trial.json').unlink(missing_ok=True)
        completed = _phase('trial', run, started, capture=True)
        trial = {'settings': settings['label']}
        if completed.returncode == 0:
            measured = _json_load(run / 'trial.json')
            peak = _integer(measured.get('peakMemoryBytes'), 'trial peak memory')
            fits = budget is None or peak <= TRIAL_PEAK_SHARE * budget
            trial.update({'peakMemoryBytes': peak, 'seconds': measured.get('seconds'), 'fits': fits})
            trials.append(trial)
            if fits:
                chosen = index
                break
            continue
        kind = _failure_kind(completed)
        if kind is None:
            raise subprocess.CalledProcessError(completed.returncode, completed.args)
        trial.update({'failed': kind, 'fits': False})
        trials.append(trial)
    fit = {'budgetBytes': budget, 'trialIterations': TRIAL_ITERATIONS, 'peakShare': TRIAL_PEAK_SHARE, 'trials': trials,
           'used': None, 'stepDowns': []}
    if chosen is None:
        _write_json(run / 'tuning-fit.json', fit)
        if trials and all(trial.get('failed') == 'too-long' for trial in trials):
            raise ValueError(TOO_LONG)
        raise RuntimeError(NOT_ENOUGH_MEMORY)
    import shutil
    shutil.rmtree(run / 'trial-adapter', ignore_errors=True)
    _write_json(run / 'config.json', _apply_settings(config, steps[chosen]))
    fit['used'] = {**steps[chosen], 'measuredPeakBytes': trials[-1]['peakMemoryBytes']}
    fit['remaining'] = steps[chosen + 1:]
    _write_json(run / 'tuning-fit.json', fit)
    return fit


def _train_with_step_down(run, started, fit):
    if fit is None:
        subprocess.run([sys.executable, '-I', __file__, 'train', str(run)], check=True, timeout=max(1, 900-(time.monotonic()-started)))
        return
    for attempt in range(MAX_TRAINING_STEP_DOWNS + 1):
        completed = _phase('train', run, started, capture=True)
        if completed.returncode == 0:
            return
        kind = _failure_kind(completed)
        if kind != 'memory' or attempt == MAX_TRAINING_STEP_DOWNS or not fit['remaining']:
            if kind == 'memory':
                raise RuntimeError(NOT_ENOUGH_MEMORY)
            raise subprocess.CalledProcessError(completed.returncode, completed.args)
        smaller = fit['remaining'].pop(0)
        _announce(f'Ran low on memory; continuing with smaller settings: {smaller["label"]}')
        fit['stepDowns'].append({'from': fit['used']['label'], 'to': smaller['label']})
        fit['used'] = {**smaller, 'measuredPeakBytes': None}
        _write_json(run / 'config.json', _apply_settings(_json_load(run / 'config.json'), smaller))
        _write_json(run / 'tuning-fit.json', fit)
        import shutil
        shutil.rmtree(run / 'adapter', ignore_errors=True)


def _tuning_result(manifest, fit):
    tuning = manifest.get('tuning')
    if fit is None or not isinstance(tuning, dict):
        return tuning
    used = {key: fit['used'][key] for key in ('label', 'numLayers', 'rank', 'maxSeqLength', 'measuredPeakBytes')}
    return {**tuning, 'used': used, 'trials': fit['trials'], 'stepDowns': fit['stepDowns']}


def _train(run, check_lengths=False, config_name='config.json'):
    import functools
    from mlx_lm import lora
    original_load = lora.load

    def training_load(*args, **kwargs):
        kwargs['trust_remote_code'] = False
        model, tokenizer = original_load(*args, **kwargs)
        if check_lengths:
            limit = _json_load(run / config_name)['max_seq_length']
            for split in ('train', 'valid'):
                for row in (run / 'data' / (split + '.jsonl')).read_text().splitlines():
                    tokens = tokenizer.apply_chat_template(json.loads(row)['messages'], tokenize=True, return_dict=False, enable_thinking=False)
                    if len(tokens) > limit:
                        raise ValueError(TOO_LONG)
        tokenizer.apply_chat_template = functools.partial(tokenizer.apply_chat_template, enable_thinking=False)
        return model, tokenizer

    lora.load = training_load
    if config_name == 'config.json':
        _announce('Training task-specific adapter weights')
    sys.argv = ['mlx_lm.lora', '--config', str(run / config_name)]
    lora.main()


def _evaluate(mode, run, manifest, model_path, mx):
    from mlx_lm import load, generate
    from mlx_lm.sample_utils import make_sampler
    adapter_path = str(run / 'adapter') if mode == 'adapted' else manifest.get('baselineAdapter')
    model, tokenizer = load(model_path, adapter_path=adapter_path, trust_remote_code=False)
    final_cases = _json_load(run / 'final.json')
    results = []
    label = 'unchanged base model' if mode == 'baseline' else 'trained candidate'
    for case in final_cases:
        prompt = tokenizer.apply_chat_template(
            [{'role':'system','content':manifest['system']},{'role':'user','content':case['request']}],
            tokenize=False, add_generation_prompt=True, enable_thinking=False)
        started = time.monotonic()
        token_limit = 512 if manifest.get('profile') == 'conversation-examples' else 128
        text = generate(model, tokenizer, prompt=prompt, max_tokens=token_limit, sampler=make_sampler(temp=0), verbose=False)
        try:
            value = {'text': text.strip()} if manifest.get('profile') == 'conversation-examples' else json.loads(text.strip(), parse_constant=_reject_constant)
            passed = case_passes(case, value)
        except (ValueError, TypeError):
            value = None
            passed = False
        results.append({**case, 'plan':value, 'raw':text, 'passed':passed, 'elapsedSeconds':round(time.monotonic()-started, 3)})
        _announce(f'Evaluating {label}: {len(results)}/{len(final_cases)}')
    weights = mx.load(str(run / 'adapter/adapters.safetensors')) if mode == 'adapted' else {}
    changed = sum(int(mx.count_nonzero(value).item()) for key, value in weights.items() if key.endswith('lora_b'))
    _write_json(run / f'{mode}.json', {
        'cases':results,
        'score':sum(result['passed'] for result in results),
        'peakMemoryBytes':mx.get_peak_memory(),
        'nonzeroLoRABParameters':changed,
    })


def _run(run, manifest):
    if manifest.get('requireCriticalGate') and not (manifest.get('personalProfile') or manifest.get('modelImprovement')) and manifest.get('baselineAdapter') is not None:
        raise ValueError('Reviewed tool training baseline must be the unchanged foundation model')
    started = time.monotonic()
    phases = [
        ('baseline', 'Evaluating the unchanged base model'),
        ('train', 'Adapting weights from local examples'),
        ('adapted', 'Evaluating the trained candidate on the same held-out checks'),
    ]
    fit = None
    for phase, message in phases:
        if phase == 'train':
            fit = _fit_settings(run, manifest, started)
        _announce(message)
        if phase == 'train':
            _train_with_step_down(run, started, fit)
        else:
            subprocess.run([sys.executable, '-I', __file__, phase, str(run)], check=True, timeout=max(1, 900-(time.monotonic()-started)))
        if phase == 'baseline' and manifest.get('profile') == 'conversation-examples' and not manifest.get('personalProfile'):
            baseline = _json_load(run / 'baseline.json')
            if baseline['score'] == len(baseline['cases']):
                _write_json(run / 'result.json', {'baseline':baseline,'adapted':None,'selected':'baseline','model':manifest['model'],'tuning':manifest.get('tuning')})
                _announce('The original model matched every held-out response')
                return
    baseline = _json_load(run / 'baseline.json')
    adapted = _json_load(run / 'adapted.json')
    final_cases = _json_load(run / 'final.json')
    gate = evaluate_promotion_gate(baseline, adapted, final_cases, bool(manifest.get('requireCriticalGate', False)), bool(manifest.get('modelImprovement', False)))
    adapter = run / 'adapter/adapters.safetensors'
    if not adapter.is_file():
        raise RuntimeError('No trained weights produced')
    result = {
        'profile':manifest.get('profile','retail'),
        'tuning':_tuning_result(manifest, fit),
        'baselineAdapter':manifest.get('baselineAdapter'),
        'type':'QLoRA weight fine-tuning',
        'model':manifest['model'],
        'baseline':baseline,
        'adapted':adapted,
        'total':len(baseline['cases']),
        'selected':gate['selected'],
        'gate':gate,
        'adapterPath':str(adapter.relative_to(ROOT)),
        'adapterSHA256':hashlib.sha256(adapter.read_bytes()).hexdigest(),
        'adapterBytes':adapter.stat().st_size,
        'elapsedSeconds':round(time.monotonic()-started,3),
        'manifest':str((run/'manifest.json').relative_to(ROOT)),
        'runtimeVersions':{package:importlib.metadata.version(package) for package in ['mlx','mlx-lm','transformers']},
    }
    _write_json(run / 'result.json', result)
    # Background improvement is decided later by the local judge, not by this
    # overlap gate: don't announce a promotion it did not make.
    if manifest.get('modelImprovement'):
        _announce('Training review complete; checking the new version')
    else:
        _announce('Training review complete; '+('candidate promoted' if gate['promoted'] else 'base model retained'))


SCORE_INPUT_BYTES = 256 * 1024
GATE_INPUT_BYTES = 16 * 1024 * 1024


class InputError(ValueError):
    pass


def _read_json_input(limit):
    data = sys.stdin.buffer.read(limit + 1)
    if len(data) > limit:
        raise InputError(f'Input is larger than {limit} bytes.')
    try:
        payload = json.loads(data.decode('utf-8'), parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError) as error:
        raise InputError(f'Input is not valid JSON: {error}') from None
    if not isinstance(payload, dict):
        raise InputError('Input must be a JSON object.')
    return payload


def _text_of(value, label):
    # A plan or expected answer: absent/null, or an object whose optional text is a string.
    if value is None:
        return ''
    if not isinstance(value, dict):
        raise InputError(f'{label} must be an object.')
    text = value.get('text', '')
    if not isinstance(text, str):
        raise InputError(f'{label}.text must be a string.')
    return text


def _score(payload):
    case = payload.get('case')
    if not isinstance(case, dict):
        raise InputError('case must be an object.')
    plan = payload.get('plan')
    plan_text = _text_of(plan, 'plan')
    expected_text = _text_of(case.get('expected'), 'case.expected')
    if 'match' in case and not isinstance(case['match'], str):
        raise InputError('case.match must be a string.')
    return {'passed': case_passes(case, plan), 'similarity': round(text_similarity(plan_text, expected_text), 4)}


def _dispatch(argv):
    if len(argv) >= 2 and argv[1] == 'score':
        try:
            print(json.dumps(_score(_read_json_input(SCORE_INPUT_BYTES))))
        except InputError as error:
            print(f'score: {error}', file=sys.stderr)
            sys.exit(2)
        return
    if len(argv) >= 2 and argv[1] == 'gate':
        payload = _read_json_input(GATE_INPUT_BYTES)
        for key in ('baseline', 'adapted'):
            if not isinstance(payload.get(key), dict):
                raise InputError(f'{key} must be an object.')
        if not isinstance(payload.get('final'), list):
            raise InputError('final must be a list.')
        result = evaluate_promotion_gate(payload['baseline'], payload['adapted'], payload['final'], payload.get('requireCriticalGate', False), payload.get('modelImprovement', False))
        print(json.dumps(result, allow_nan=False))
        return
    if len(argv) != 3:
        raise ValueError('Usage: finetune-worker.py <run|baseline|trial|train|adapted> <run-directory>')
    mode, directory = argv[1:3]
    run, manifest, model_path = _load_context(directory)
    _configure_local_runtime()
    if mode in ('baseline','adapted','train','trial'):
        mx = _configure_mlx(_memory_limit_gb(manifest))
    if mode == 'train':
        _train(run, check_lengths=manifest.get('profile') == 'conversation-examples')
    elif mode == 'trial':
        # A few iterations with the settings under test; MLX's peak is what
        # the fit compares with the budget.
        trial_started = time.monotonic()
        _train(run, check_lengths=True, config_name='trial-config.json')
        _write_json(run / 'trial.json', {'peakMemoryBytes': int(mx.get_peak_memory()), 'seconds': round(time.monotonic() - trial_started, 3)})
    elif mode in ('baseline','adapted'):
        _evaluate(mode, run, manifest, model_path, mx)
    elif mode == 'run':
        _run(run, manifest)
    else:
        raise ValueError('Unsupported mode')


if __name__ == '__main__':
    _dispatch(sys.argv)
