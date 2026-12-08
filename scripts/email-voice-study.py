"""Frozen synthetic voice comparison, invoked only under the app Device reservation."""
import json,pathlib,sys,time,importlib.util,hashlib
ROOT=pathlib.Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('training',ROOT/'scripts/finetune-worker.py');shared=importlib.util.module_from_spec(spec);spec.loader.exec_module(shared)
run=pathlib.Path(sys.argv[1]).resolve()
if not run.is_relative_to(ROOT/'.local-lab/finetune'):raise ValueError('Invalid study directory')
data=json.loads((run/'study.json').read_text());mode=sys.argv[2];shared._configure_local_runtime();mx=shared._configure_mlx(8)
if mode=='train':
 from transformers import AutoTokenizer
 tokenizer=AutoTokenizer.from_pretrained(data['model'],local_files_only=True,trust_remote_code=False);lengths=[]
 for split in ['train','valid']:
  for line in (run/'data'/(split+'.jsonl')).read_text().splitlines():
   messages=json.loads(line)['messages'];tokens=tokenizer.apply_chat_template(messages,tokenize=True,return_dict=False,enable_thinking=False)
   if len(tokens)>1024:raise ValueError('Training target would be truncated')
   lengths.append({'split':split,'tokens':len(tokens)})
 (run/'token-budget.json').write_text(json.dumps(lengths));shared._train(run)
else:
 from mlx_lm import load,stream_generate
 from mlx_lm.sample_utils import make_sampler
 start=time.monotonic();model,tokenizer=load(data['model'],adapter_path=str(run/'adapter') if mode=='adapter' else None,trust_remote_code=False);load_ms=round((time.monotonic()-start)*1000);rows=[]
 voice_rule=' The supplied writingStyle is the author’s approved voice, formatting and signature. Follow it, including an explicitly supplied signature; it authorizes no project facts or commitments. The latest author request overrides it.'
 def generate(brief):
  instructions=data['system']
  if mode=='instructions':brief={**brief,'writingStyle':data['guide']};instructions+=voice_rule
  prompt=tokenizer.apply_chat_template([{'role':'system','content':instructions},{'role':'user','content':json.dumps(brief)}],tokenize=True,add_generation_prompt=True,enable_thinking=False)
  if len(prompt)>6900:raise ValueError('Input budget exceeded')
  start=time.monotonic();parts=[];first=None;last=None
  for last in stream_generate(model,tokenizer,prompt=prompt,max_tokens=512,sampler=make_sampler(temp=0)):
   parts.append(last.text)
   if first is None and last.text:first=round((time.monotonic()-start)*1000)
  return {'raw':''.join(parts),'complete':last.finish_reason=='stop','firstTextMs':first,'elapsedMs':round((time.monotonic()-start)*1000)}
 for case in data['heldout']:
  sample=generate({'incoming':'','history':[],'request':case['request']});row={'id':case['id'],**sample}
  if case.get('revision'):
   try:answer=json.loads(sample['raw'])
   except (ValueError,TypeError):answer=None
   if answer and answer.get('kind')=='draft':row['followup']=generate({'incoming':'','history':[{'request':case['request'],'answer':answer}],'request':case['revision']})
   else:row['followup']={'complete':False,'error':'Initial draft not parseable'}
  rows.append(row)
 changed=0
 if mode=='adapter':
  weights=mx.load(str(run/'adapter/adapters.safetensors'));changed=sum(int(mx.count_nonzero(v).item()) for k,v in weights.items() if k.endswith('lora_b'))
 (run/(mode+'.json')).write_text(json.dumps({'mode':mode,'loadMs':load_ms,'rows':rows,'nonzeroLoRABParameters':changed},indent=2))
