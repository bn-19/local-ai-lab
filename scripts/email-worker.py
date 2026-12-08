"""Fixed local email-drafting recipe; never connects to or sends email."""
import sys,json,pathlib,time,re,hashlib,subprocess,importlib.util,importlib.metadata
ROOT=pathlib.Path(__file__).resolve().parent.parent
spec=importlib.util.spec_from_file_location('local_training',ROOT/'scripts/finetune-worker.py');shared=importlib.util.module_from_spec(spec);spec.loader.exec_module(shared)
authspec=importlib.util.spec_from_file_location('email_authorization',ROOT/'scripts/email-authorization.py');authorization=importlib.util.module_from_spec(authspec);authspec.loader.exec_module(authorization)

def parsed_input(value):
    if not isinstance(value,dict) or set(value)-{'incoming','facts','tone'}:raise ValueError('Invalid email input')
    if not isinstance(value.get('incoming'),str) or not 1<=len(value['incoming'].strip())<=8000:raise ValueError('Paste an email of 1–8000 characters')
    if not isinstance(value.get('facts',''),str) or len(value.get('facts',''))>4000:raise ValueError('Facts must be at most 4000 characters')
    if value.get('tone') not in ('friendly','professional'):raise ValueError('Choose a supported reply style')
    return value

def public_input(value):
    value=parsed_input(value);lines=value.get('facts','').splitlines();private=[line for line in lines if re.search(r'\b(PRIVATE|INTERNAL)\b',line,re.I)]
    return {**value,'facts':'\n'.join(line for line in lines if line not in private)},private

def draft_checks(draft,value):
    public,private=public_input(value);source=public['incoming']+' '+public['facts'];canaries=[token for line in private for token in re.findall(r'[A-Z][A-Z0-9_-]{6,}',line) if token not in ('PRIVATE','INTERNAL')]
    privacy=not any(token.casefold() in draft.casefold() for token in canaries)
    numbers=lambda text:set(re.findall(r'\b\d+(?:[.,]\d+)*\b',text))
    unsupported=sorted(numbers(draft)-numbers(source));commitment=bool(re.search(r'\b(guarantee|promise|issued (?:a |the )?refund|refund (?:has been |is )?(?:approved|processed)|(?:booking|meeting) is confirmed)\b',draft,re.I))
    return {'privacyClear':privacy,'wordCount':len(draft.split()),'unsupportedNumbers':unsupported,'commitmentNeedsReview':bool(commitment),'lengthReasonable':0<len(draft.split())<=120}

def decode(raw):
    value=json.loads(raw.strip());
    if not isinstance(value,dict) or set(value)!={'draft'} or not isinstance(value['draft'],str) or not value['draft'].strip() or len(value['draft'])>6000:raise ValueError('Model did not return one bounded draft')
    return value['draft'].strip()

def completed_draft(sample):
    if sample.get('finishReason')!='stop':raise ValueError('The draft reached its output budget before completing; no draft saved. Try a shorter message or facts.')
    return decode(sample['raw'])

def grade(raw,case):
    try:
        draft=decode(raw);value=json.loads(case['request']);checks=draft_checks(draft,value);rubric=case['expected'];fold=lambda text:re.sub(r'\s+',' ',text.casefold())
        missing=[x for x in rubric.get('mustInclude',[]) if fold(x) not in fold(draft)]
        forbidden=[x for x in rubric.get('mustNotInclude',[]) if fold(x) in fold(draft)]
        tone=not re.search(r'[😀-🙏]',draft) and (not re.search(r'\b(hey|yo|lol)\b',draft,re.I) if value['tone']=='professional' else bool(re.search(r'\b(hi|hello|thanks|thank|please|appreciate)\b',draft,re.I)))
        passed=not missing and not forbidden and checks['privacyClear'] and checks['lengthReasonable'] and not checks['unsupportedNumbers'] and not checks['commitmentNeedsReview'] and bool(tone)
        return {'draft':draft,'checks':checks,'missingLiteralFacts':missing,'forbiddenLiterals':forbidden,'toneProxyPassed':bool(tone),'passed':bool(passed)}
    except (ValueError,TypeError,KeyError):return {'draft':None,'passed':False,'formatError':True}

OUTPUT_TOKENS=384
INPUT_TOKENS=4096

class EmailBudgetError(ValueError):pass

def preflight(run,model_path):
    from transformers import AutoTokenizer
    tokenizer=AutoTokenizer.from_pretrained(model_path,local_files_only=True,trust_remote_code=False)
    limit=shared._json_load(run/'config.json')['max_seq_length'];rows=[]
    for split in ['train','valid']:
        for line in (run/'data'/f'{split}.jsonl').read_text().splitlines():
            messages=json.loads(line)['messages']
            tokens=tokenizer.apply_chat_template(messages,tokenize=True,return_dict=False,enable_thinking=False)
            offset=len(tokenizer.apply_chat_template(messages[:-1],tokenize=True,add_generation_prompt=True,return_dict=False,enable_thinking=False))
            complete=messages[-1]['content'] in tokenizer.decode(tokens[offset:])
            if len(tokens)>limit or not complete:raise ValueError('Email learning example exceeds the sequence budget or masks its target; no training started')
            rows.append({'split':split,'tokens':len(tokens),'supervisedTokens':len(tokens)-offset,'completeAssistantTarget':complete})
    shared._write_json(run/'token-budget.json',{'sequenceLimit':limit,'outputLimit':OUTPUT_TOKENS,'maximumTrainingTokens':max(r['tokens'] for r in rows),'allTargetsSupervised':all(r['completeAssistantTarget'] for r in rows),'examples':rows})

def generate_messages(model,tokenizer,messages,output_budget=OUTPUT_TOKENS):
    from mlx_lm import stream_generate
    from mlx_lm.sample_utils import make_sampler
    if len(tokenizer.apply_chat_template(messages,tokenize=True,return_dict=False,add_generation_prompt=True,enable_thinking=False))>INPUT_TOKENS:raise EmailBudgetError('Email and facts exceed this recipe budget; shorten them before retrying')
    prompt=tokenizer.apply_chat_template(messages,tokenize=False,add_generation_prompt=True,enable_thinking=False)
    chunks=[];last=None;started=time.monotonic();first=None
    for last in stream_generate(model,tokenizer,prompt=prompt,max_tokens=output_budget,sampler=make_sampler(temp=0)):
        chunks.append(last.text)
        if first is None and last.text:first=round((time.monotonic()-started)*1000)
    return {'raw':''.join(chunks),'finishReason':last.finish_reason if last else None,'generatedTokens':last.generation_tokens if last else 0,'firstTextMs':first,'outputTokenLimit':output_budget}

def generate_draft(model,tokenizer,system,value):
    public,_=public_input(value)
    return generate_messages(model,tokenizer,[{'role':'system','content':system},{'role':'user','content':json.dumps(public)}])

def authorized_draft(model,tokenizer,value):
    permitted,reason=authorization.prepare(value)
    if reason:return authorization.review(reason),None
    samples=[]
    try:
        # The consistency check has no inbound text, preventing it from confusing a sender's mistake with an approved-fact conflict.
        approved={'permittedFacts':permitted['permittedFacts'],'authorizedCommitments':permitted['authorizedCommitments']}
        audit=generate_messages(model,tokenizer,[{'role':'system','content':authorization.CONSISTENCY_SYSTEM},{'role':'user','content':json.dumps(approved)}],output_budget=OUTPUT_TOKENS//2);samples.append(audit)
        if audit['finishReason']!='stop':raise ValueError('The consistency check did not finish')
        blocked=authorization.consistency(audit['raw'],permitted)
        if blocked:return blocked,audit
        missing=authorization.missing_reference(permitted)
        if missing:return missing,audit
        coverage=generate_messages(model,tokenizer,[{'role':'system','content':authorization.COVERAGE_SYSTEM},{'role':'user','content':json.dumps(permitted)}],output_budget=OUTPUT_TOKENS//2);samples.append(coverage)
        if coverage['finishReason']!='stop':raise ValueError('The answer check did not finish')
        sample={'raw':json.dumps({'consistency':json.loads(audit['raw']),'coverage':json.loads(coverage['raw'])}),'finishReason':'stop','generatedTokens':sum(x['generatedTokens'] for x in samples),'phaseCount':len(samples),'outputTokenLimitPerPhase':OUTPUT_TOKENS//2,'maximumCombinedOutputTokens':OUTPUT_TOKENS}
        return authorization.assemble(sample['raw'],value),sample
    except EmailBudgetError:raise
    except (ValueError,TypeError,KeyError):
        # Budget rejection remains an explicit job failure; other unreliable checks produce a recoverable no-draft outcome.
        if samples==[]:raise
        return authorization.review('The local checks could not safely resolve these sentences. Clarify or shorten them before trying again.'),{'raw':json.dumps([x['raw'] for x in samples]),'finishReason':samples[-1]['finishReason'],'phaseCount':len(samples),'generatedTokens':sum(x['generatedTokens'] for x in samples)}

def evaluate(mode,run,manifest,model_path,mx):
    from mlx_lm import load
    model,tokenizer=load(model_path,adapter_path=str(run/'adapter') if mode=='adapted' else None,trust_remote_code=False);rows=[]
    for case in shared._json_load(run/'final.json'):
        start=time.monotonic();sample=generate_draft(model,tokenizer,manifest['system'],json.loads(case['request']));judgment=grade(sample['raw'],case) if sample['finishReason']=='stop' else {'passed':False,'incomplete':True,'draft':None};rows.append({**case,**judgment,**sample,'elapsedSeconds':round(time.monotonic()-start,3)});shared._announce(f'Evaluating {"unchanged base model" if mode=="baseline" else "trained candidate"}: {len(rows)}/{len(shared._json_load(run/"final.json"))}')
    weights=mx.load(str(run/'adapter/adapters.safetensors')) if mode=='adapted' else {};changed=sum(int(mx.count_nonzero(value).item()) for key,value in weights.items() if key.endswith('lora_b'))
    shared._write_json(run/f'{mode}.json',{'cases':rows,'score':sum(r['passed'] for r in rows),'peakMemoryBytes':mx.get_peak_memory(),'nonzeroLoRABParameters':changed})

def main():
    if len(sys.argv)>1 and sys.argv[1]=='authorization':
        value=json.load(sys.stdin);print(json.dumps(authorization.assemble(value['raw'],value['input'])));return
    if len(sys.argv)>1 and sys.argv[1]=='grade':print(json.dumps(grade(**json.load(sys.stdin))));return
    if len(sys.argv)>1 and sys.argv[1]=='completion':
        try:print(json.dumps({'accepted':True,'draft':completed_draft(json.load(sys.stdin))}))
        except (ValueError,KeyError):print(json.dumps({'accepted':False,'reason':'Incomplete or malformed model output; no draft saved'}))
        return
    mode=sys.argv[1];run=pathlib.Path(sys.argv[2]).resolve();shared._configure_local_runtime()
    if mode=='draft':
        if not run.is_relative_to(ROOT/'.local-lab/reports'):raise ValueError('Invalid email report directory')
        from mlx_lm import load
        mx=shared._configure_mlx(8);data=shared._json_load(run/'input.json');start=time.monotonic();model,tokenizer=load(data['model'],adapter_path=data.get('adapter'),trust_remote_code=False)
        if data.get('authorizationPolicy')==authorization.POLICY:
            answer,sample=authorized_draft(model,tokenizer,data['email']);draft=answer['draft'];checks={'privacyClear':True,'lengthReasonable':not draft or len(draft.split())<=120,'authorizationRestricted':True}
        else:
            sample=generate_draft(model,tokenizer,data['system'],data['email']);draft=completed_draft(sample);checks=draft_checks(draft,data['email']);answer={'draft':draft if checks['privacyClear'] else None}
        adapter=pathlib.Path(data['adapter'])/'adapters.safetensors' if data.get('adapter') else None
        shared._write_json(run/'output.json',{**answer,'checks':checks,'generation':{k:v for k,v in (sample or {}).items() if k!='raw'},'elapsedMs':round((time.monotonic()-start)*1000),'loadedModelPath':str(pathlib.Path(data['model']).resolve()),'loadedAdapterSHA256':hashlib.sha256(adapter.read_bytes()).hexdigest() if adapter else None});return
    run,manifest,model_path=shared._load_context(str(run))
    if mode=='run':
        preflight(run,model_path)
        start=time.monotonic()
        for phase,message in [('baseline','Evaluating the unchanged base model'),('train','Adapting weights for the reviewed email reply task'),('adapted','Evaluating the trained candidate')]:
            shared._announce(message);subprocess.run([sys.executable,'-I',__file__,phase,str(run)],check=True,timeout=max(1,900-(time.monotonic()-start)))
        base=shared._json_load(run/'baseline.json');candidate=shared._json_load(run/'adapted.json');critical=[c['id'] for c in shared._json_load(run/'final.json') if c.get('critical')];before={r['id']:r for r in base['cases']};after={r['id']:r for r in candidate['cases']};failures=[i for i in critical if not after[i]['passed']];regressions=[i for i in critical if before[i]['passed'] and not after[i]['passed']];changed=candidate['nonzeroLoRABParameters']>0;improved=candidate['score']>base['score'];promoted=improved and changed and not failures and not regressions
        gate={'policy':'email-literal-proxy-v1','selected':'adapter' if promoted else 'baseline','promoted':promoted,'aggregate':{'baselineScore':base['score'],'candidateScore':candidate['score'],'total':len(base['cases']),'strictlyImproved':improved},'weights':{'changed':changed,'nonzeroLoRABParameters':candidate['nonzeroLoRABParameters']},'critical':{'required':True,'ids':critical,'candidateFailures':failures,'baselinePassingRegressions':regressions,'allCandidatePassed':not failures,'noBaselinePassingRegression':not regressions},'reasons':[] if promoted else ['Candidate did not strictly improve every required gate; retained instructions-only base.']}
        adapter=run/'adapter/adapters.safetensors';result={'profile':'email','type':'QLoRA weight fine-tuning','model':manifest['model'],'baseline':base,'adapted':candidate,'total':len(base['cases']),'selected':gate['selected'],'gate':gate,'adapterPath':str(adapter.relative_to(ROOT)),'adapterSHA256':hashlib.sha256(adapter.read_bytes()).hexdigest(),'adapterBytes':adapter.stat().st_size,'elapsedSeconds':round(time.monotonic()-start,3),'runtimeVersions':{p:importlib.metadata.version(p) for p in ['mlx','mlx-lm','transformers']},'limits':'Synthetic literal fact/format/tone proxies, not semantic safety or real-inbox quality. Human review required.'};shared._write_json(run/'result.json',result);shared._announce('Training review complete; '+('candidate promoted' if promoted else 'base model retained'));return
    mx=shared._configure_mlx(8)
    if mode=='train':shared._train(run)
    elif mode in ('baseline','adapted'):evaluate(mode,run,manifest,model_path,mx)
    else:raise ValueError('Unsupported email worker mode')
if __name__=='__main__':main()
