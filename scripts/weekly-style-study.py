"""Synthetic weekly-writing study. Invoked only by a reserved Device job."""
import json,pathlib,sys,time,subprocess,importlib.util,hashlib
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('training',ROOT/'scripts/finetune-worker.py')
shared=importlib.util.module_from_spec(spec);spec.loader.exec_module(shared)
run=pathlib.Path(sys.argv[1]).resolve()
if not run.is_relative_to(ROOT/'.local-lab/finetune'):raise ValueError('Invalid study directory')
data=json.loads((run/'study.json').read_text());mode=sys.argv[2]
shared._configure_local_runtime();mx=shared._configure_mlx(8)
if mode in ('train','audit'):
 from transformers import AutoTokenizer
 tokenizer=AutoTokenizer.from_pretrained(data['model'],local_files_only=True,trust_remote_code=False)
 lengths=[]
 for split in ['train','valid']:
  for line in (run/'data'/(split+'.jsonl')).read_text().splitlines():
   messages=json.loads(line)['messages'];tokens=tokenizer.apply_chat_template(messages,tokenize=True,return_dict=False,enable_thinking=False)
   if len(tokens)>1024:raise ValueError('Training target would be truncated')
   lengths.append({'split':split,'tokens':len(tokens)})
 (run/'token-budget.json').write_text(json.dumps(lengths))
 if mode=='train':shared._train(run)
else:
 from mlx_lm import load,stream_generate
 from mlx_lm.sample_utils import make_sampler
 start=time.monotonic();model,tokenizer=load(data['model'],adapter_path=str(run/'adapter') if mode=='adapter' else None,trust_remote_code=False)
 load_ms=round((time.monotonic()-start)*1000);rows=[]
 for case in data['heldout']:
  brief={'history':[],'request':'Write my weekly update from these notes: '+case['notes']}
  if mode=='instructions':brief['writingStyle']=data['guide']
  prompt=tokenizer.apply_chat_template([{'role':'system','content':data['system']},{'role':'user','content':json.dumps(brief)}],tokenize=True,add_generation_prompt=True,enable_thinking=False)
  if len(prompt)>6900:raise ValueError('Input budget exceeded')
  start=time.monotonic();parts=[];first=None;last=None
  for last in stream_generate(model,tokenizer,prompt=prompt,max_tokens=512,sampler=make_sampler(temp=0)):
   parts.append(last.text)
   if first is None and last.text:first=round((time.monotonic()-start)*1000)
  rows.append({'id':case['id'],'raw':''.join(parts),'complete':last.finish_reason=='stop','firstTextMs':first,'elapsedMs':round((time.monotonic()-start)*1000)})
 changed=0
 if mode=='adapter':
  weights=mx.load(str(run/'adapter/adapters.safetensors'));changed=sum(int(mx.count_nonzero(v).item()) for k,v in weights.items() if k.endswith('lora_b'))
 (run/(mode+'.json')).write_text(json.dumps({'mode':mode,'loadMs':load_ms,'rows':rows,'nonzeroLoRABParameters':changed},indent=2))
