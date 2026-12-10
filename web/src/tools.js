import {element as el,number} from './dashboard.js';

export function savedBuildSetup(task){
  return task.recipeKind==='email' ? {context:{request:task.request,file:'Approved sentences · no training'},body:{kind:'email',request:task.request,tone:task.tone}} : {context:{request:task.request,file:'Previously selected CSV'},body:{request:task.request,datasetId:task.datasetId,mapping:task.mapping}};
}

const mapLabels={order:'Order reference',product:'Product code',quantity:'Quantity',unitPrice:'Price per item'};
function mappingReview(mapping){
  if(!mapping||!Object.keys(mapLabels).every(key=>mapping[key]))return null;
  return el('dl',{class:'approval-facts','aria-label':'Sales report columns'},Object.entries(mapLabels).flatMap(([key,label])=>[el('dt',{},label),el('dd',{},mapping[key])]));
}
const scope='Sales totals, order counts, average order value and product rankings across the whole file. No date or country filters; profit needs cost data.';
export function toolBuilderView(api,{getDataset,getCapabilities=()=>({}),onKindChange=()=>{},onBuild,onJob,onError,onReview=()=>{}}){
  const purpose=el('input',{required:true,maxlength:2000,'aria-label':'Tool description',value:'Sales reporting from my CSV'});
  const kind=el('select',{'aria-label':'Tool type'},el('option',{value:'sales',selected:true},'Sales reporting'),el('option',{value:'email'},'Email replies'));
  const kindField=el('label',{},'Tool type',kind);
  const tone=el('select',{'aria-label':'Reply style'},el('option',{value:'friendly',selected:true},'Friendly and concise'),el('option',{value:'professional'},'Professional and clear'));
  const toneField=el('label',{hidden:true},'Reply style',tone);
  const review=el('button',{type:'submit',class:'primary'},'Review setup');
  const feedback=el('p',{role:'status','aria-live':'polite'});
  const mappingFields=el('div',{class:'tool-mapping'});let shownDataset = null;
  const columns=el('details',{class:'builder-columns'},el('summary',{},'File columns'),mappingFields);
  const form=el('form',{},kindField,el('label',{},'Tool description',purpose),toneField,columns,review,feedback);
  const setup=el('section',{class:'tool-approval',hidden:true});
  const section=el('section',{class:'tool-builder'},form,setup);
  const defaults={order:'InvoiceNo',product:'StockCode',quantity:'Quantity',unitPrice:'UnitPrice'};
  const refresh=()=>{
    const dataset=getDataset();if(dataset?.id===shownDataset)return;shownDataset=dataset?.id;mappingFields.replaceChildren();
    if(!dataset||dataset.kind==='document'){mappingFields.append(el('p',{},'No sales CSV attached.'));return;}
    let missing=false;
    for(const [key,label] of Object.entries(mapLabels)){
      const select=el('select',{'data-tool-column':key,'aria-label':label},el('option',{value:''},'Choose a column'),dataset.columns.map(c=>el('option',{value:c.name,selected:c.name===defaults[key]},c.name)));
      if(!dataset.columns.some(c=>c.name===defaults[key]))missing=true;
      mappingFields.append(el('label',{},label,select));
    }
    columns.open=missing;
  };
  refresh();
  section.refreshDataset=refresh;
  section.refreshCapabilities=()=>{kindField.hidden=getCapabilities().emailReplies!==true;if(kindField.hidden&&kind.value==='email'){kind.value='sales';toneField.hidden=true;columns.hidden=false;onKindChange('sales');}};
  section.refreshCapabilities();
  kind.addEventListener('change',()=>{reset();const email=kind.value==='email';toneField.hidden=!email;columns.hidden=email;purpose.value=email?'Work email replies':'Sales reporting from my CSV';onKindChange(email?'email':'sales');});
  const input=()=>kind.value==='email'?{kind:'email',request:purpose.value.trim(),tone:tone.value}:{request:purpose.value.trim(),datasetId:getDataset()?.id,mapping:Object.fromEntries([...mappingFields.querySelectorAll('select')].map(s=>[s.dataset.toolColumn,s.value]))};
  function reset(){form.hidden=false;setup.hidden=true;setup.replaceChildren();feedback.textContent='';review.disabled=false;onReview(false);refresh();}
  section.resetReview=reset;
  section.chooseKind=value=>{kind.value=value;kind.dispatchEvent(new Event('change'));};
  // From a chat (redesign phase 4): a sales report built from the person's own request.
  section.prefill=({request}={})=>{
    if(kind.value!=='sales'){kind.value='sales';toneField.hidden=true;columns.hidden=false;onKindChange('sales');}
    reset();
    if(typeof request==='string'&&request.trim())purpose.value=request.replace(/\s+/g,' ').trim().slice(0,2000);
  };
  form.addEventListener('submit',async event=>{event.preventDefault();refresh();review.disabled=true;feedback.textContent='Checking local setup…';
    try{
      const body=input(),key=JSON.stringify(body),dataset=getDataset(),plan=await api.post('/api/tools/recommend',body);
      if(key!==JSON.stringify(input())){feedback.textContent='Your choices changed. Review setup again.';return;}
      const downloads=[];
      if(!plan.setup.modelCached)downloads.push(Number.isFinite(plan.model.downloadGB)?`about ${number(plan.model.downloadGB)} GB for the model`:'model download size unavailable');
      if(!plan.setup.runtimeReady)downloads.push(Number.isFinite(plan.setup.downloadBytes)?`about ${Math.ceil(plan.setup.downloadBytes/1e6)} MB for learning components`:'learning setup size unavailable');
      const sizesKnown=(!downloads.length)||(!downloads.some(s=>s.includes('unavailable')));
      const start=el('button',{type:'button',class:'primary','data-action':'start-learning',disabled:!plan.compatible||!sizesKnown},'Create tool');
      const edit=el('button',{type:'button',class:'secondary',onClick:()=>{reset();purpose.focus();}},'Edit setup');
      start.addEventListener('click',async()=>{
        if(start.disabled)return;
        if(key!==JSON.stringify(input())){reset();feedback.textContent='Your choices changed. Review setup again.';return;}
        start.disabled=true;
        try{if(onBuild)await onBuild(body,{request:body.request,file:body.kind==='email'?'Approved sentences · no training':dataset?.name||'Your selected CSV',plan});else await onJob(await api.post('/api/tools',body));}
        catch(error){start.disabled=false;onError(error.message);}
      });
      setup.replaceChildren(...[el('h1',{},'Review setup'),el('p',{class:'approval-purpose'},body.request),
        el('dl',{class:'approval-facts'},el('dt',{},body.kind==='email'?'Reply approach':'File'),el('dd',{},body.kind==='email'?'Approved sentences · no training':dataset?.name||'Your selected CSV'),el('dt',{},'Downloads'),el('dd',{},downloads.length?'Needs '+downloads.join(' and ')+'.':'None expected. Local files will be checked before use.')),
        body.kind==='email'?null:mappingReview(plan.mapping??body.mapping),
        el('p',{class:'approval-privacy'},body.kind==='email'?'No training is needed. Only sentences you approve may appear in the draft, verbatim. Pasted messages stay on this Mac. No inbox connection or sending.':'Your CSV stays on this Mac and is used for calculations, not training. Learning uses built-in practice questions. No cloud account is needed.'),
        el('p',{class:'tool-scope-note'},plan.scope||scope),!plan.compatible?el('p',{role:'alert'},plan.reasons.join('. ')):null,!sizesKnown?el('p',{role:'alert'},'Download requirements could not be verified. Review Details before continuing.'):null,
        el('div',{class:'build-actions'},start,edit),el('details',{class:'build-diagnostics'},el('summary',{},'Details'),el('p',{},body.kind==='email'?'This preview uses the original model to organize approved sentences and ask for clarification. It cannot verify that your facts are true. No tuning or quality certification is claimed.':'We test the original and tuned model. The tuned version is saved only if checks improve without losing critical behavior. Otherwise the original model is kept.'),el('pre',{},JSON.stringify(plan,null,2)))].filter(Boolean));
      form.hidden=true;setup.hidden=false;feedback.textContent='';onReview(true);section.scrollIntoView?.({block:'start'});start.focus({preventScroll:true});
    }catch(error){feedback.textContent=error.message;columns.open=true;}finally{review.disabled=false;}
  });
  return section;
}
export function savedToolView(tool,result,api,{onJob,onError,preview=null,onRecreate=()=>{}}){
  if(tool.recipeKind==='email')return savedEmailToolView(tool,result,api,{onJob,onError,onRecreate});
  const evaluation=tool.evaluation;
  const panel=el('section',{class:'saved-tool','aria-labelledby':'dashboard-title'},
    el('header',{class:'tool-heading'},el('h1',{id:'dashboard-title',tabindex:'-1'},'Sales reporting'),el('p',{class:'tool-description'},tool.request)),
    el('p',{class:'tool-local-status'},'On-device · Saved setup · No cloud account needed'));
  if(preview){
    const choices={metric:{revenue:'Total sales revenue',average_order_value:'Average revenue per distinct invoice',orders:'Distinct invoice count',top_products:'Products ranked by revenue',clarify:'Request missing cost data'},returns:{include:'Include recorded refunds',exclude:'Exclude negative-quantity rows'},scope:{merchandise:'Product rows, excluding POST and ADJUST',all:'All codes, including postage and adjustments'}};
    const fields={};const confirm=el('button',{type:'submit',class:'primary'},'Calculate report');
    const review=el('form',{class:'tool-review'},el('h2',{},'Report definition'),el('p',{},preview.request),el('p',{},'Scope: whole file. Date and country filters are unavailable.'));
    const reviewedColumns=mappingReview(tool.binding?.harness?.mapping);
    if(reviewedColumns)review.append(reviewedColumns);
    for(const [key,values] of Object.entries(choices)){
      const select=el('select',{'aria-label':key==='metric'?'Report':key==='returns'?'Refunds':'Included rows'},Object.entries(values).map(([value,label])=>el('option',{value,selected:value===preview.plan[key]},label)));fields[key]=select;review.append(el('label',{},key==='metric'?'Report':key==='returns'?'Refunds':'Included rows',select));
    }
    const acknowledge=el('input',{type:'checkbox',required:true});review.append(el('label',{},acknowledge,'I understand this uses the whole CSV, without date or country filters.'),confirm);
    review.addEventListener('submit',async event=>{event.preventDefault();if(!acknowledge.checked){onError('Confirm that this is a whole-file report first.');return;}confirm.disabled=true;
      try{await onJob(await api.post(`/api/tools/${tool.id}/calculate`,{reviewJobId:preview.jobId,plan:Object.fromEntries(Object.entries(fields).map(([k,select])=>[k,select.value])),confirmWholeFile:true}));}catch(error){confirm.disabled=false;onError(error.message);}
    });panel.append(review);
  }
  const question=el('input',{required:true,maxlength:2000,'aria-label':'Ask your saved tool',placeholder:'What is our revenue, including refunds?'});
  const file=el('input',{type:'file',accept:'.csv,text/csv','aria-label':'Use a new sales CSV (optional)'});
  const submit=el('button',{type:'submit',class:'primary'},'Review answer →');
  const form=el('form',{class:'tool-run-form'},el('label',{class:'question-label'},'Ask your saved tool',question),el('div',{class:'tool-question-actions'},el('details',{class:'tool-file-choice'},el('summary',{},'Use another CSV'),el('label',{},'Same mapped columns as your saved file',file)),submit),el('p',{class:'tool-scope-note'},'Whole-file revenue, order counts, average order value and product rankings. No date or country filters.'));
  form.addEventListener('submit',async event=>{event.preventDefault();submit.disabled=true;
    try{let datasetId=tool.datasetId;if(file.files?.length)datasetId=(await api.upload(file.files[0])).id;
      const job=await api.post(`/api/tools/${tool.id}/run`,{request:question.value.trim(),datasetId});await onJob(job);
    }catch(error){submit.disabled=false;onError(error.message);}
  });panel.insertBefore(form,panel.children[2]||null);
  if(result){
    const labels={revenue:'Sales revenue',average_order_value:'Average order value',orders:'Order count',top_products:'Top products'};
    const answer=el('section',{class:'tool-answer'},el('h2',{},result.request),el('p',{class:result.clarification?'answer-clarification':'answer-value'},result.clarification||`${labels[result.plan.metric]||result.plan.metric}: ${typeof result.answer==='number'?number(result.answer):result.answer===null?'No matching data':'Product ranking below'}`));
    if(Array.isArray(result.answer))answer.append(el('ol',{},result.answer.map(row=>el('li',{},`${row.product}: ${number(row.revenue)}`))));
    answer.append(el('p',{class:'answer-caption'},`${result.selection==='adapter'?'Your saved tuned model':'Retained base model'} · ${number(result.elapsedMs/1000)}s model runtime · ${result.clarification?'No calculation performed':'Calculated from your CSV'}`),el('details',{},el('summary',{},'Answer details'),el('pre',{},JSON.stringify(result,null,2))));panel.append(answer);
  }
  panel.append(el('details',{class:'tool-setup-details'},el('summary',{},'Saved setup'),el('p',{},tool.scope),el('p',{},tool.selected==='adapter'?'Tuned weights saved for this tool.':'The base model was retained because the candidate did not pass promotion checks.'),el('p',{},`Held-out checks: unchanged model ${evaluation.baseline.score}/${evaluation.total}; candidate ${evaluation.adapted.score}/${evaluation.total}.`),el('details',{},el('summary',{},'Model, weight fingerprints and evaluation'),el('pre',{},JSON.stringify({binding:tool.binding,evaluation},null,2)))));
  return panel;
}

export function savedEmailToolView(tool, result, api, {onJob, onError, onRecreate = () => {}}) {
  const heading = el('header', {class:'tool-heading reply-heading'},
    el('h1', {id:'dashboard-title', tabindex:'-1'}, 'Email replies'),
    el('p', {class:'reply-mode'}, 'Local preview · Drafts only'));
  const panel = el('section', {class:'saved-tool email-tool', 'aria-labelledby':'dashboard-title'}, heading);
  if (tool.binding?.harness?.authorizationPolicy !== 'approved-sentences-v4') {
    panel.append(el('p', {role:'status'}, 'Historical email preview. Earlier reply rules apply.'),
      el('button', {class:'primary', type:'button', onClick:onRecreate}, 'Create a new reply tool'));
    if (result?.draft) {
      const previous = el('textarea', {'aria-label':'Historical email draft', readonly:true, rows:5});
      previous.value = result.draft;
      panel.append(el('label', {}, 'Earlier draft · Previous reply rules', previous));
    }
    return panel;
  }

  const input = result?.input || {};
  const incoming = el('textarea', {'aria-label':'Email to reply to', required:true, maxlength:8000, rows:4});
  const facts = el('textarea', {'aria-label':'Facts for this reply', maxlength:4000, rows:3, placeholder:'The request is ready for review.\nThe case reference is AB-123.'});
  const commitments = el('textarea', {'aria-label':'Authorized commitments', maxlength:2000, rows:2});
  incoming.value = input.incoming || '';
  facts.value = input.facts || '';
  commitments.value = input.commitments || '';
  const confirm = el('input', {type:'checkbox', required:true, 'aria-label':'I approve these outgoing sentences'});
  const submit = el('button', {type:'submit', class:'primary'}, 'Create draft');
  const form = el('form', {class:'email-draft-form'},
    el('label', {}, 'Incoming email', incoming),
    el('label', {}, 'Approved facts', facts),
    el('details', {class:'reply-commitments', open:Boolean(commitments.value)},
      el('summary', {}, 'Authorized commitments (optional)'), commitments),
    el('label', {class:'reply-consent'}, confirm, 'I approve these sentences for this reply.'),
    submit);
  const layout = el('div', {class:'reply-layout'}, form);
  panel.append(layout);

  let updateDraftState = () => {};
  for (const field of [incoming, facts, commitments]) {
    field.addEventListener('input', () => { confirm.checked = false; updateDraftState(); });
  }
  panel.recoverRun = () => { submit.disabled = false; updateDraftState(); };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!confirm.checked) { onError('Approve the outgoing sentences before drafting.'); return; }
    submit.disabled = true;
    try {
      const job = await api.post(`/api/tools/${tool.id}/run`, {
        incoming:incoming.value.trim(), facts:facts.value.trim(), commitments:commitments.value.trim(), confirmOutgoing:true
      });
      await onJob(job);
    } catch (error) { submit.disabled = false; onError(error.message); }
  });

  if (result) {
    const title = el('h2', {}, result.draft ? 'Reply draft' : 'Clarification needed');
    const answer = el('section', {class:'tool-answer reply-result'}, title);
    if (result.needsReview) {
      answer.append(el('p', {role:'status'}, result.reviewReason || 'The approved facts need clarification.'));
      if (result.reviewSentences?.length) answer.append(el('ul', {'aria-label':'Approved sentences to clarify'},
        ...result.reviewSentences.map(text => el('li', {}, text))));
      if (result.clarification === 'missing-detail') {
        answer.append(el('button', {type:'button', class:'secondary', onClick:()=>facts.focus()}, 'Add the missing detail'));
      }
    }
    // Always rendered; its text appears only while the draft is stale.
    const staleNote = el('p', {role:'status', class:'reply-stale-note'});
    answer.append(staleNote);
    let copy;
    if (result.draft) {
      const editor = el('textarea', {'aria-label':'Email draft', rows:7});
      editor.value = result.draft;
      copy = el('button', {type:'button', class:'secondary'}, 'Copy draft');
      copy.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(editor.value); copy.textContent = 'Copied'; }
        catch { onError('Clipboard unavailable. The draft can be copied from the text field.'); }
      });
      editor.addEventListener('input', () => { copy.textContent = 'Copy draft'; });
      answer.append(editor, copy);
    }
    updateDraftState = () => {
      const stale = !result.input || incoming.value.trim() !== (input.incoming || '').trim() ||
        facts.value.trim() !== (input.facts || '').trim() || commitments.value.trim() !== (input.commitments || '').trim();
      answer.dataset.stale = String(stale);
      const note = stale ? 'Saved for previous inputs. A new draft is required to copy these changes.' : '';
      if (staleNote.textContent !== note) staleNote.textContent = note;
      if (copy) { copy.disabled = stale; if (stale) copy.textContent = 'Copy draft'; }
    };
    updateDraftState();
    if (result.checks?.unsupportedNumbers?.length || result.checks?.commitmentNeedsReview || result.checks?.lengthReasonable === false) {
      answer.append(el('p', {role:'status'}, 'Review required. A number, commitment or draft length was flagged.'));
    }
    const runtime = Number.isFinite(result.elapsedMs) ? `${number(result.elapsedMs/1000)} s on this Mac` : 'Timing unavailable';
    answer.append(el('details', {class:'reply-evidence'}, el('summary', {}, 'Draft details'),
      el('p', {}, runtime + ' · Human review required. Facts are unverified.'), el('pre', {}, JSON.stringify(result, null, 2))));
    layout.append(answer);
  }

  const comparison = tool.evaluation?.strategy === 'approved-sentences' ? 'Base model · No tuning performed.' :
    `Earlier synthetic checks: base ${tool.evaluation?.baseline?.score ?? '—'}/${tool.evaluation?.total ?? '—'}, candidate ${tool.evaluation?.adapted?.score ?? '—'}/${tool.evaluation?.total ?? '—'}.`;
  panel.append(el('details', {class:'tool-setup-details'}, el('summary', {}, 'Reply rules and saved setup'),
    tool.request ? el('p', {}, tool.request) : null,
    el('p', {}, 'Approved sentences are used verbatim. Outgoing fact and commitment lines marked PRIVATE, INTERNAL or CONFIDENTIAL are excluded from model input. No inbox connection or sending.'),
    el('p', {}, comparison), el('details', {}, el('summary', {}, 'Model and evaluation evidence'),
      el('pre', {}, JSON.stringify({binding:tool.binding,evaluation:tool.evaluation}, null, 2)))));
  return panel;
}
