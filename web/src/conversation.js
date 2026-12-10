import {personalProfiles} from './personal-profiles.js';
import { chatHistory } from './chat-history.js';
import { element as el } from './dashboard.js';
import { chatFactCheck, conversationKind } from './task-routing.js';
import { chatSettings } from './chat-settings.js';
import { taskExamples } from './task-examples.js';
import { modelCheckPanel } from './model-checks.js';
import { shareResponseAction } from './share-response.js';

const titles = new Map([
  ['general', 'Local conversation'], ['email', 'Email replies'], ['image', 'Pictures'],
  ['trip', 'Trip itinerary'], ['research', 'Online research'],
]);
export function conversationTitle(kind) {
  return kind == null ? 'CSV conversation' : titles.get(kind) ?? 'Conversation';
}

function progressLabel(job) {
  const stage = (job.stage || job.status).trim();
  if (/^(?:queued|queued locally)$/i.test(stage)) return 'Waiting for this Mac…';
  if (stage.startsWith('Preparing ') && / · \d+ of \d+ MB$/.test(stage))
    return 'Downloading local model · ' + stage.match(/\d+ of \d+ MB$/)[0];
  if (stage === 'Responding on this Mac') return 'Writing a reply…';
  if (stage === 'Understanding the task and configuring the local model') return 'Getting the model ready…';
  const evaluation = /^Evaluating (?:the )?(unchanged base model|trained candidate)/i.exec(stage);
  if (evaluation) {
    const model = evaluation[1] === 'trained candidate' ? 'tuned' : 'original';
    const count = stage.match(/\d+\/\d+$/)?.[0];
    return `Testing the ${model} model` + (count ? ' · ' + count : '…');
  }
  if (
    /^(?:iter\s+train_loss|train\s+█|Adapting weights|Training task-specific adapter)/i.test(stage)
  )
    return 'Tuning the local model…';
  return stage;
}

function pictureView(api, taskId, turn) {
  const frame = el('figure', { class: 'chat-picture' }),
    status = el('span', { role: 'status' }, 'Loading picture…');
  frame.append(status);
  const load = async () => {
    try {
      const { preview } = await api.get('/api/conversations/' + taskId + '/images/' + turn.id);
      if (typeof preview !== 'string' || !preview.startsWith('data:image/png;base64,'))
        throw Error('Invalid picture');
      const image = el('img', {
        src: preview,
        alt: turn.answer.prompt,
        width: turn.answer.width,
        height: turn.answer.height,
      });
      frame.replaceChildren(image);
    } catch {
      const retry = el('button', { type: 'button', class: 'secondary' }, 'Load picture again');
      retry.addEventListener('click', () => {
        frame.replaceChildren(status);
        void load();
      });
      frame.replaceChildren(retry);
    }
  };
  void load();
  return frame;
}

function tripLink(label, href) {
  const url = URL.canParse(href) ? new URL(href) : null;
  if (url?.protocol !== 'https:' || url.username || url.password || url.port)
    return el('span', {}, label);
  return el('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, label);
}
function tripView(answer) {
  const block = el('div', { class: 'trip-answer' });
  if (answer.kind !== 'itinerary') {
    block.append(el('p', {}, answer.text));
    return block;
  }
  if (answer.note) block.append(el('p', {}, answer.note));
  for (const day of answer.days) {
    const section = el(
      'section',
      { class: 'trip-day' },
      el(
        'h3',
        {},
        (day.date
          ? new Date(day.date).toLocaleDateString('en-US', {
              weekday: 'long',
              month: 'short',
              day: 'numeric',
              timeZone: 'UTC',
            })
          : 'Day ' + day.day) +
          ' · ' +
          day.area,
      ),
    );
    const list = el('ol', {});
    for (const stop of day.stops) {
      const item = el('li', {}, el('strong', {}, stop.name), el('p', {}, stop.activity));
      if (stop.slot) {
        item.prepend(el('small', { class: 'muted' }, stop.slot + ' · ' + stop.address));
        item.append(el('p', { class: 'muted' }, stop.hoursLabel));
      }
      if (URL.canParse(stop.url) && new URL(stop.url).protocol === 'https:')
        item.append(
          el(
            'a',
            {
              href: stop.url,
              target: '_blank',
              rel: 'noopener noreferrer',
              'aria-label': stop.name + ' visitor information',
            },
            'Visitor information ↗',
          ),
        );
      if (stop.hoursURL && stop.hoursURL !== stop.url)
        item.append(' · ', tripLink('Hours & admission ↗', stop.hoursURL));
      list.append(item);
    }
    section.append(list, el('p', { class: 'muted' }, day.access));
    if (day.mapURL) section.append(tripLink('Walking directions ↗', day.mapURL));
    block.append(section);
  }
  if (answer.guideSource) {
    const sources = el(
      'details',
      { class: 'research-citation' },
      el('summary', {}, 'Sources · checked ' + answer.guideChecked),
    );
    if (answer.transit)
      sources.append(el('p', {}, tripLink(answer.transit.name, answer.transit.url)));
    const revisions = new Set([
      answer.guideSource,
      ...answer.days.flatMap((d) => d.stops.map((s) => s.wikiURL)),
    ]);
    for (const [index, href] of [...revisions].entries())
      sources.append(
        el(
          'p',
          {},
          tripLink(
            (index ? 'District guide ' + index : answer.city + ' guide') +
              ' · Wikivoyage contributors · CC BY-SA 4.0',
            href,
          ),
        ),
      );
    sources.append(
      el(
        'p',
        {},
        tripLink('© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright'),
        ' · ',
        tripLink('Fix the map', 'https://www.openstreetmap.org/fixthemap'),
      ),
    );
    block.append(sources);
    return block;
  }
  block.append(
    el(
      'small',
      { class: 'muted' },
      'Washington, DC guide · ' + answer.guideChecked + ' · Hours and availability can change.',
    ),
  );
  return block;
}
function researchView(answer) {
  const block = el('div', { class: 'research-answer' });
  if (!answer.claims.length) block.append(el('p', {}, answer.text));
  for (const claim of answer.claims) {
    const source = answer.sources[claim.source - 1];
    if (!source) continue;
    const citation = el(
      'details',
      { class: 'research-citation' },
      el('summary', {}, source.publisher + ' · ' + source.title),
      el('blockquote', {}, claim.quote),
    );
    const url = URL.canParse(source.url) ? new URL(source.url) : null;
    if (source.publisher === 'Wikipedia')
      citation.append(el('small', { class: 'muted' }, 'Wikipedia contributors · CC BY-SA 4.0'));
    if (
      url?.protocol === 'https:' &&
      ['en.wikipedia.org', 'www.nasa.gov'].includes(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password
    ) {
      citation.append(
        el(
          'p',
          { class: 'muted' },
          [
            source.published
              ? 'Published ' + new Date(source.published).toLocaleDateString()
              : null,
            'Read ' + new Date(source.accessed).toLocaleDateString(),
          ]
            .filter(Boolean)
            .join(' · '),
        ),
        el('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, url.href),
      );
      const copy = el('button', { type: 'button', class: 'text-button' }, 'Copy source link');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(url.href);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Select the link to copy it';
        }
      });
      citation.append(copy);
    }
    if (claim.inferredDate)
      block.append(el('strong', { class: 'chat-answer' }, claim.inferredDate));
    block.append(el('p', { class: 'chat-answer' }, claim.text), citation);
  }
  if (!answer.claims.length && answer.sources.length) {
    const read = el(
      'details',
      { class: 'research-citation' },
      el('summary', {}, 'Pages read · ' + answer.sources.length),
    );
    for (const page of answer.sources)
      read.append(el('p', {}, page.publisher + ' · ' + page.title));
    block.append(read);
  }
  if (answer.unavailable?.length)
    block.append(
      el(
        'p',
        { class: 'muted' },
        'Unavailable during this search · ' + answer.unavailable.join(', '),
      ),
    );
  return block;
}
export function conversationWorkspace(
  api,
  {
    onMonthlyReport,
    openCsvTrends,
    canChat = () => false,
    canUseSalesCsv = () => true,
    canReviewCsv = () => Boolean(onMonthlyReport),
    canDraftEmail = () => true,
    canMakeImage = () => false,
    canResearch = () => false,
    canFactCheck = () => false,
    canPlanTrip = () => false,
    canPlanTasks = () => false,
    chatSetupOffer = () => null,
    personalChats = () => false,
    onChatSelected = () => {},
  } = {},
) {
  const profiles=personalProfiles(api,{changed:()=>{preview=replay=null;approval=false;controls();}});
  const settings = chatSettings(api, { openChat: record => { open(record); prompt.focus(); }, deleted: () => { reset(); prompt.focus(); } });
  const openingTitle = 'What would you like to work on?';
  const title = el('h1', {}, openingTitle);
  const fresh = el(
    'button',
    { type: 'button', class: 'secondary new-chat' },
    'New chat',
  );
  const file = el('input', {
    type: 'file',
    accept: '.csv,text/csv',
    'aria-label': 'CSV file',
  });
  const fileLabel = el('span', {}, 'Attach CSV');
  const attachment = el('label', { class: 'chat-file' }, fileLabel, file);
  const incoming = el('textarea', { rows: 3, maxlength: 4000, 'aria-label': 'Original email' });
  const originalLabel = el('summary', {}, 'Original email (optional)');
  const original = el('details', { class: 'chat-original' }, originalLabel, incoming);
  const autoMode = el('button', { type: 'button', class: 'text-button', hidden: true });
  const attachments = el('div', { class: 'chat-attachments' }, autoMode, attachment, original);
  const source = el('p', { class: 'muted chat-source', hidden: true });
  const turns = el('div', {
    class: 'chat-turns',
    role: 'log',
    'aria-label': 'Conversation history',
    'aria-relevant': 'additions',
  });
  const pending = el('p', { class: 'chat-question', hidden: true });
  const privacy = el('input',{type:'checkbox', id:'private-chat'});
  const privacyLabel = el('label',{class:'checkbox-field chat-privacy',hidden:true},privacy,'Private chat · exclude from cross-chat memory');
  const firstQuestion = 'What would you like help with?';
  const prompt = el('textarea', {
    required: true,
    rows: 2,
    maxlength: 6000,
    'aria-label': 'Your question',
    placeholder: firstQuestion,
  });
  const send = el('button', { type: 'submit', class: 'primary' }, 'Send');
  const skipLookup = el('button', { type:'button', class:'secondary', hidden:true }, 'Cancel lookup');
  let lookupPending = null;
  skipLookup.addEventListener('click', () => {
    lookupPending = null;
    replay = null;
    setStatus('Lookup canceled. Nothing was sent.');
    controls();
    prompt.focus();
  });
  const stop = el('button', { type: 'button', class: 'secondary', hidden: true }, 'Stop');
  const status = el('p', { role: 'status', class: 'chat-status' });
  send.title = 'Enter to send · Shift+Enter for a new line';
  const setupMessage = el('span', {role:'status'});
  const setupAction = el('button', {type:'button',class:'text-button'});
  const setupBar = el('div', {class:'chat-preparation',hidden:true},setupMessage,setupAction);
  let backgroundSetup, setupBusy = false, setupError = '';
  setupAction.addEventListener('click', async () => {
    if (setupBusy) return;
    setupBusy = true; setupError = ''; controls();
    try {
      if (active(backgroundSetup)) {
        await api.post('/api/jobs/' + backgroundSetup.id + '/cancel');
      } else {
        await api.post('/api/chat-model/prepare', {revision:chatSetupOffer()?.revision || backgroundSetup?.payload?.revision});
      }
      observe(await api.get('/api/state'));
    } catch (error) { setupError = error.message; }
    finally { setupBusy = false; controls(); }
  });
  const planSummary = el('summary', {}, 'Local model setup');
  const planBody = el('div', {});
  const checksPanel = modelCheckPanel(api);
  const planDetails = el('details', { hidden: true, class: 'chat-setup' }, planSummary, planBody, checksPanel.element);
  let preview = null, renderedPlan = null;
  function showPlan(plan, brief) {
    const checkJob = snapshot?.jobs?.filter(j => j.kind === 'model-check' && j.taskId === task?.id)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    checksPanel.update(plan?.modelCheck, task?.id, checkJob, snapshot?.modelCheckVersion);
    const key = plan ? JSON.stringify([plan.key, brief]) : null;
    if (renderedPlan === key) return;
    renderedPlan = key;
    planDetails.hidden = !plan;
    planBody.replaceChildren();
    if (!plan) return;
    planBody.append(el('p', {}, plan.capability + ' · ' + plan.modelId), el('p', {}, plan.reason));
    if (plan.hardware) {
      const { memoryGB, availableGB, diskGB, minimumOS } = plan.hardware;
      planBody.append(el('p', {}, [minimumOS || 'Apple Silicon', memoryGB + ' GB memory', availableGB + ' GB available memory', diskGB + ' GB free disk'].join(' · ')));
    }
    if (plan.maxContextTokens) planBody.append(el('p', {}, 'Up to ' + plan.maxContextTokens + ' tokens of context. The response budget adjusts with each request.'));
    if (brief) {
      planBody.append(el('p', {}, brief.objective), el('p', {}, 'Requested output · ' + brief.deliverable));
      if (brief.constraints.length) {
        const list = el('ul', {});
        for (const constraint of brief.constraints) list.append(el('li', {}, constraint));
        planBody.append(list);
      }
    }
  }
  const details = el(
    'details',
    { hidden: true, class: 'chat-checks' },
    el('summary', {}, 'Model checks'),
  );
  const form = el(
    'form',
    { class: 'chat-composer' },
    prompt,
    el('div', { class: 'composer-toolbar' }, attachments,
      el('div', { class: 'composer-actions' }, stop, skipLookup, send)),
  );
  // Do not turn the send shortcut into approval for a model download.
  prompt.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey ||
        event.metaKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && !approval && !lookupPending && !send.disabled) form.requestSubmit();
  });
  let tuningAction = null;
  function submitTuning(mode, examples) {
    if (submitting || active(job)) return;
    tuningAction = { mode, examples };
    if (replay?.mode !== mode || JSON.stringify(replay?.examples) !== JSON.stringify(examples)) replay = null;
    // Tuning has its own validated inputs and leaves an unfinished chat draft intact.
    form.dispatchEvent(new form.ownerDocument.defaultView.Event('submit', { bubbles: true, cancelable: true }));
  }
  const tuner = taskExamples(examples => submitTuning('tune', examples), () => submitTuning('restore-base'));
  let nextFresh = false, selectedGuide = null, pendingGuideText = null, guideDirty = false;
  const guideEditor = el('textarea', { rows:3, maxlength:3000, 'aria-label':'Writing preferences', placeholder:'Reusable tone, formatting and signature instructions. Keep project facts in your message.' });
  const savePreferences = el('button', {type:'button', class:'secondary'}, 'Save preferences');
  const editGuide = el('details', {}, el('summary', {}, 'Edit writing preferences'), guideEditor, savePreferences);
  const guideButtons = new Map();
  const savedGuides = el('details', { hidden: true }, el('summary', {}, 'Use a saved writing guide'));
  const guideChoices = el('div', {});
  savedGuides.append(guideChoices);
  const selectedGuideLabel = el('p', { class: 'muted', hidden: true });
  const newWithGuide = el('button', { type: 'button', class: 'secondary' }, 'New conversation with this guide');
  const saveStyle = el('button', { type: 'button', class: 'secondary' }, 'Save writing style');
  const nextUpdate = el('button', { type: 'button', class: 'secondary' }, 'New update with this style');
  const guideText = el('p', { class: 'writing-guide-text' });
  const guide = el('details', {}, el('summary', {}, 'Saved writing guide'), guideText);
  const stylePanel = el('div', { class: 'chat-style-panel', hidden: true }, saveStyle, nextUpdate, newWithGuide, guide, editGuide);
  let chosen = null;
  const choices = [
    { kind: 'general', title: 'Brainstorm ideas', example: 'Help me brainstorm a hands-on workshop for beginners.', available: canChat },
    { kind: 'email', title: 'Draft an email', placeholder: 'Who are you writing to, and what should the email say?', available: canDraftEmail },
    { kind: 'image', title: 'Create a picture', example: 'Draw a watercolor of a lighthouse at dusk.', available: canMakeImage },
    { kind: 'trip', title: 'Plan a trip', example: 'Plan a two-day arts and gardens trip to Washington, DC.', available: canPlanTrip },
    { kind: 'research', title: 'Research a question', example: 'What causes the northern lights?', available: canResearch },
  ];
  const starters = el('div', { class: 'chat-starters', role: 'group', 'aria-label': 'Start with a task' });
  for (const choice of choices) {
    choice.button = el('button', { type: 'button', onClick: () => {
      chosen = choice;
      prompt.value = choice.example || '';
      prompt.placeholder = choice.placeholder || firstQuestion;
      original.open = false;
      setStatus('');
      controls();
      prompt.focus();
      if (prompt.value) prompt.select?.();
    } }, choice.title);
    starters.append(choice.button);
  }
  const csvStarter = el('button', { type: 'button', onClick: () => openCsvTrends?.() }, 'Monthly CSV report');
  starters.append(csvStarter);
  const content = el(
    'div',
    { class: 'chat-main' },
    el('header', {}, title),
    profiles.element,
    source,
    turns,
    stylePanel,
    savedGuides,
    selectedGuideLabel,
    pending,
    status,
    planDetails,
    tuner.element,
    form,
    setupBar,
    starters,
    details,
    privacyLabel,
    settings.element,
  );
  const element = el('section', {class:'conversation-workspace', 'data-new':'true'}, content);
  const drafts = new Map(), submissions = new Map();
  let workspaceEpoch = 0;
  const history = chatHistory({newButton:fresh, onOpen:selectChat});
  element.prepend(history.element);
  let id,
    task,
    dataset,
    job,
    submitting = false,
    approval = false,
    version = 0,
    shownCount = -1,
    snapshot,
    replay;
  const setStatus = (text) => {
    if (status.textContent !== text) status.textContent = text;
  };
  const active = (j) => j && ['running', 'queued'].includes(j.status);
  function requestKind(request) {
    request = request.trim();
    if (task) return task.recipeKind ?? null;
    if (profiles.selected())return profiles.selected().kind==='image'?'image':'general';
    if (selectedGuide) return selectedGuide.kind;
    if (dataset || file.files?.[0]) return null;
    if (chosen?.available()) return chosen.kind;
    if (canDraftEmail() && incoming.value?.trim()) return 'email';
    return conversationKind(request, {
      general: canChat(), email: canDraftEmail(), image: canMakeImage(), trip: canPlanTrip(), research: canResearch(),
    });
  }
  autoMode.addEventListener('click', () => {
    chosen = replay = null;
    prompt.placeholder = firstQuestion;
    approval = false;
    setStatus('');
    controls();
    prompt.focus();
  });
  function controls() {
    const working = Boolean(active(job)) || submitting;
    const offer = chatSetupOffer();
    const preparing = active(backgroundSetup);
    const retrySetup = ['failed','cancelled','interrupted'].includes(backgroundSetup?.status);
    setupBar.hidden = !(preparing || (!task && !job && ((offer && backgroundSetup?.status !== 'ready') || retrySetup)));
    if (!setupBar.hidden) {
      const label = preparing ? 'Preparing chat · ' + progressLabel(backgroundSetup)
        : retrySetup ? (backgroundSetup.error || 'Chat model setup stopped.')
        : 'Get the text model ready while you write.';
      if (setupMessage.textContent !== (setupError || label)) setupMessage.textContent = setupError || label;
      setupAction.textContent = preparing ? 'Stop download' : retrySetup ? 'Retry chat setup' : 'Prepare chat · ' + offer.downloadGB.toFixed(2) + ' GB';
      setupAction.disabled = setupBusy;
    }
    tuner.update(task?.personalProfile?null:task, working);
    settings.update(personalChats() ? task : null, working);
    privacyLabel.hidden = !personalChats() || Boolean(task || job); privacy.disabled = working;
    const idle = !(task || job || working || chosen || approval || prompt.value || incoming.value || file.files?.length);
    element.dataset.new = String(!task && !job);
    element.dataset.idle = String(idle);
    fileLabel.title = file.files?.[0]?.name || '';
    fileLabel.textContent = fileLabel.title || 'Attach CSV';
    csvStarter.hidden = !openCsvTrends || !canReviewCsv();
    for (const choice of choices) choice.button.hidden = !choice.available();
    starters.hidden = !idle || (csvStarter.hidden && choices.every(choice => choice.button.hidden));
    stylePanel.hidden = !['general','email'].includes(task?.recipeKind) || !task?.turns.length;
    if (!guideDirty) guideEditor.value = task?.writingStyle?.text || '';
    guideEditor.disabled = working;
    savePreferences.disabled = working || !guideEditor.value.trim();
    saveStyle.disabled = nextUpdate.disabled = newWithGuide.disabled = working;
    newWithGuide.hidden = !task?.writingStyle;
    savedGuides.hidden = Boolean(task || job) || !guideButtons.size;
    for (const button of guideButtons.values()) button.disabled = working;
    selectedGuideLabel.hidden = !selectedGuide || Boolean(task);
    selectedGuideLabel.textContent = selectedGuide ? 'Using saved guide: ' + selectedGuide.label + '. Starting with clean project context.' : '';
    guide.hidden = !task?.writingStyle;
    nextUpdate.hidden = !task?.writingStyle || task.recipeKind === 'email';
    guideText.textContent = task?.writingStyle?.text || '';
    if (task?.writingStyle?.version === 'weekly-source-v1') guideText.textContent += ' Your original teaching is saved on this Mac.';
    // Keep keyboard focus in the composer while a request is running.
    prompt.readOnly = working;
    file.disabled = incoming.disabled = working;
    send.disabled = working || !(prompt.value || '').trim();
    incoming.readOnly = Boolean(task && task.request !== '');
    const kind = requestKind(prompt.value || '');
    autoMode.hidden = !chosen || Boolean(task || job);
    autoMode.disabled = working;
    if (chosen) {
      autoMode.textContent = chosen.title + ' ×';
      autoMode.setAttribute('aria-label', 'Use automatic task selection instead of ' + chosen.title);
    }
    original.hidden = !canDraftEmail() || (task && task.request !== '' ? !task.incoming : kind !== 'email');
    attachment.hidden = Boolean(task || chosen) || !(canUseSalesCsv() || canReviewCsv());
    attachments.hidden = attachment.hidden && original.hidden && autoMode.hidden;
    stop.hidden = !active(job);
    fresh.hidden = false;
    fresh.disabled = false;
    history.update(snapshot, id, [...submissions.values()]);
    const searching = kind === 'research';
    if (!task) {
      source.hidden = !searching && kind !== 'trip';
      source.textContent = searching
        ? 'Public search terms go to Wikipedia or NASA. The model runs on this Mac.'
        : kind === 'trip'
          ? 'Local model · New cities use public guide, venue and map services'
          : '';
    }
    if (!canFactCheck()) lookupPending = null;
    const lookup = lookupPending && chatFactCheck(lookupPending);
    skipLookup.hidden = !lookup;
    skipLookup.disabled = working;
    if (lookup) {
      source.hidden = false;
      source.textContent = 'Only “' + lookup.query + '” will be sent to ' + lookup.provider + '. The draft and chat history stay on this Mac.';
    } else if (task?.recipeKind === 'general') {
      source.textContent = 'Text conversation on this Mac';
    }
    send.title = lookup ? 'Approve these public search terms' : approval ? 'Approve the download and continue' : 'Enter to send · Shift+Enter for a new line';
    send.textContent = lookup ? 'Search ' + lookup.provider : approval
      ? 'Download and prepare'
      : kind === 'trip' && !task
        ? 'Plan trip'
        : searching
          ? 'Search online'
          : 'Send';
  }
  function reset() {
    profiles.reset();
    nextFresh = false;
    tuningAction = null;
    privacy.checked = false;
    selectedGuide = null;
    pendingGuideText = null; guideDirty = false;
    version++;
    id = null;
    task = dataset = job = replay = chosen = null;
    lookupPending = null;
    approval = submitting = false;
    stop.disabled = false;
    preview = null;
    showPlan(null);
    shownCount = -1;
    file.value = '';
    prompt.value = '';
    prompt.placeholder = firstQuestion;
    incoming.value = '';
    original.open = false;
    originalLabel.textContent = 'Original email (optional)';
    title.textContent = openingTitle;
    attachment.hidden = false;
    source.hidden = true;
    turns.replaceChildren();
    pending.hidden = details.hidden = true;
    setStatus('');
    controls();
  }
  function draw(record) {
    if (task?.id !== record.id) onChatSelected(record.id);
    if (record.writingStyle?.savedAt !== task?.writingStyle?.savedAt) guideDirty = false;
    task = record;
    profiles.update(snapshot,task);
    showPlan(record.taskPlan, record.prepared?.taskBrief);
    id = record.id;
    source.hidden = false;
    const email = record.recipeKind === 'email';
    if (email && record.incoming) {
      originalLabel.textContent = 'Original email';
      incoming.value = record.incoming;
    }
    const image = record.recipeKind === 'image';
    const research = record.recipeKind === 'research';
    const trip = record.recipeKind === 'trip';
    title.textContent = conversationTitle(record.recipeKind);
    source.textContent = trip
      ? 'Local model · Public travel sources for new cities'
      : research
        ? 'Public sources · ' + record.model.id + ' on this Mac'
        : image
          ? record.model.id
          : email
            ? 'Drafts on this Mac'
            : record.recipeKind === 'general' ? 'Text conversation on this Mac' : record.filename;
    attachment.hidden = true;
    file.required = false;
    if (shownCount !== record.turns.length) {
      const addedAt = Math.max(0, shownCount);
      let hasDraft = record.turns.slice(0, addedAt).some((t) => t.answer.kind === 'draft');
      for (const turn of record.turns.slice(addedAt)) {
        const article = el('article', { 'data-answer': image ? 'image' : trip ? 'itinerary' : turn.answer.kind || 'text' }, el('h2', { class: 'chat-question' }, turn.request));
        const draft = email && turn.answer.kind === 'draft';
        if (draft)
          article.append(el('span', { class: 'muted chat-answer-label' }, hasDraft ? 'Revised draft' : 'Draft'));
        if (trip) article.append(tripView(turn.answer));
        else if (turn.answer.kind === 'research') article.append(researchView(turn.answer));
        else if (image) article.append(pictureView(api, record.id, turn));
        else {
          const answer = el('p', { class: 'chat-answer' }, turn.answer.text);
          article.append(answer);
          if (record.recipeKind === 'general' && turn.answer.kind === 'text') {
            const share = shareResponseAction({ turnId: turn.id, answerElement: answer });
            if (share) article.append(share);
          }
        }
        if (turn.memorySources?.length) {
          const list = el('details', {class:'chat-memory-sources'}, el('summary', {}, 'Earlier messages used'));
          for (const ref of turn.memorySources) {
            const sourceChat = snapshot?.tasks?.find(other=>other.id===ref.chatId);
            const sourceTurn = sourceChat?.turns?.find(other=>other.id===ref.turnId);
            if (sourceTurn) list.append(el('button', {type:'button',class:'text-button',onClick:async()=>{
              const stamp = version;
              try { const saved = await api.get('/api/tasks/'+ref.chatId); if (stamp===version) open(saved); }
              catch(error) { if (stamp===version) setStatus(error.message); }
            }}, (sourceChat.request || 'Source chat').slice(0,90)), el('p',{},sourceTurn.request.replace(/\s+/g,' ').trim().slice(ref.start,ref.start+ref.length)));
            else list.append(el('p',{},'Earlier source chat is unavailable.'));
          }
          article.append(list);
        }
        if (turn.answer.contextWindow) {
          const { used, total, sources = [] } = turn.answer.contextWindow;
          const recent = used ? `Used the latest ${used} of ${total} prior exchanges in full.`
            : 'The previous exchanges were too long to include in full.';
          if (sources.length) {
            const details = el('details', { class: 'chat-context-sources' }, el('summary', {}, 'Context from this chat'), el('p', {}, recent));
            if (turn.answer.contextWindow.expandedSearch) details.append(el('p', {}, 'A local search found an older passage with related wording.'));
            for (const ref of sources) {
              const sourceTurn = record.turns.find(item => item.id === ref.turnId);
              if (!sourceTurn) continue;
              for (const [label, content, range] of [['You', sourceTurn.request, ref.request], ['Local Lab', sourceTurn.answer.text, ref.response]]) {
                if (range?.[1]) details.append(el('strong', {}, label), el('p', { class: 'context-excerpt' }, content.slice(range[0], range[0] + range[1])));
              }
            }
            article.append(details);
          } else article.append(el('p', { class: 'muted' }, recent));
        }
        if (turn.answer.formatChecks?.length) {
          const missed = turn.answer.formatChecks.filter(check => !check.passed);
          if (missed.length) article.append(el('p', { class: 'muted' }, 'Still needs review · ' + missed.map(check => check.label).join(', ')));
        }
        if (turn.answer.sourceNotes) {
          const sources = el('details', {}, el('summary', {}, 'Notes used'));
          for (const item of turn.answer.items || []) sources.append(el('p', {}, item.section + ' · ' + item.source));
          article.append(sources);
        }
        if (draft || turn.answer.sourceNotes) {
          hasDraft ||= draft;
          const copy = el('button', { type: 'button', class: 'secondary' }, turn.answer.sourceNotes ? 'Copy update' : 'Copy draft');
          copy.addEventListener('click', async () => {
            try {
              await navigator.clipboard.writeText(turn.answer.text);
              setStatus('Draft copied.');
            } catch {
              setStatus('Select the draft text to copy it.');
            }
          });
          article.append(copy);
        }
        turns.append(article);
      }
      shownCount = record.turns.length;
      prompt.placeholder = shownCount
        ? image || email
          ? 'What would you like to change?'
          : 'Ask a follow-up…'
        : firstQuestion;
    }
    if (!record.taskPlan?.modelCheck && record.prepared?.evidence?.total && details.hidden) {
      const { base, tuned, total } = record.prepared.evidence;
      details.replaceChildren(
        el('summary', {}, 'Model checks'),
        el(
          'p',
          {},

          record.recipeKind != null
            ? `${record.model.id} · ${record.prepared.evidence.checks.map((c) => c.label).join(' · ')} · ${total}/${total} passed`
            : `${record.model.id} · Base ${base}/${total} · Tuned ${tuned}/${total} · Using ${record.prepared.selected === 'adapter' ? 'tuned weights' : 'original weights'}`,
        ),
      );
      details.hidden = false;
    }
  }
  function observe(state) {
    snapshot = state;
    profiles.update(state,task);
    for (const [key, submission] of submissions) {
      if (state.jobs?.some(j=>j.taskId === key && (j.id === submission.jobId || j.payload?.turnId === submission.payload.turnId)) || state.tasks?.some(t=>t.id === key && t.turns?.some(turn=>turn.id === submission.payload.turnId))) submissions.delete(key);
    }
    backgroundSetup = (state.jobs || []).filter(j => j.kind === 'chat-setup').sort((a,b) => b.createdAt-a.createdAt)[0];
    const available = new Map();
    for (const record of state.tasks || []) {
      if (!record.writingStyle?.text || !['general','email'].includes(record.recipeKind)) continue;
      const guideId = record.writingStyle.id || record.id;
      const old = available.get(guideId);
      if (!old || (record.writingStyle.savedAt || record.createdAt) > (old.writingStyle.savedAt || old.createdAt)) available.set(guideId, record);
    }
    for (const [guideId, record] of available) {
      let button = guideButtons.get(guideId);
      if (!button) {
        button = el('button', { type:'button', class:'secondary' });
        guideButtons.set(guideId, button); guideChoices.append(button);
        button.addEventListener('click', () => {
          const current = button.guideRecord;
          selectedGuide = { id: guideId, kind: current.recipeKind, label: current.writingStyle.text.slice(0,80) };
          chosen = replay = null; approval = false; controls(); prompt.focus();
        });
      }
      button.guideRecord = record;
      button.textContent = 'Use guide · ' + record.writingStyle.text.slice(0,80);
    }
    for (const [guideId, button] of guideButtons) if (!available.has(guideId)) { button.remove(); guideButtons.delete(guideId); }
    controls();
    if (!id) return;
    const record = state.tasks?.find((t) => t.id === id);
    const latest = state.jobs
      ?.filter((j) => j.kind === 'conversation-turn' && j.taskId === id).reverse()
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (record && (shownCount < 0 || record.turns.length >= shownCount)) draw(record);
    if (
      !latest ||
      (job?.id !== latest.id && (job?.awaiting || (job?.createdAt ?? 0) > latest.createdAt)) ||
      (job?.id === latest.id && !active(job) && active(latest))
    ) {
      controls();
      return;
    }
    const changed = !job || job.id !== latest.id || job.status !== latest.status;
    job = latest;
    if (active(job)) {
      pending.hidden = false;
      pending.textContent = job.payload?.request || '';
      setStatus(progressLabel(job));
    } else if (changed) {
      pending.hidden = true;
      setStatus(job.status === 'ready' ? '' : job.error || `Request ${job.status}.`);
      if (job.status !== 'ready' && !prompt.value && !['tune','restore-base'].includes(job.payload?.mode)) prompt.value = job.payload?.request || '';
    }
    controls();
  }
  function saveDraft() {
    if (id && !active(job) && !submitting) drafts.set(id, {prompt:prompt.value, incoming:incoming.value});
  }
  function open(record) {
    if (record.turns?.some(turn=>turn.id === submissions.get(record.id)?.payload.turnId)) submissions.delete(record.id);
    saveDraft();
    reset();
    draw(record);
    const draft = drafts.get(record.id);
    if (draft) { prompt.value = draft.prompt; incoming.value = draft.incoming; }
    if (snapshot) observe(snapshot);
    showSubmission(record.id);
    controls();
  }
  function showSubmission(chatId) {
    const item = submissions.get(chatId);
    if (!item) return;
    id = chatId;
    job = item.state === 'unknown' ? null : {id:item.jobId, status:'queued', awaiting:true};
    submitting = item.state === 'sending';
    replay = item.payload;
    pending.hidden = false; pending.textContent = item.payload.request;
    setStatus(item.state === 'unknown' ? 'Submission could not be confirmed. Check this chat before retrying.' : 'Sending to this Mac…');
    if (item.state === 'unknown') prompt.value = item.payload.request;
  }
  function selectChat(chatId) {
    const record = snapshot?.tasks?.find(t=>t.id === chatId && t.kind === 'conversation');
    if (record) open(record);
    else if (submissions.has(chatId)) { saveDraft(); reset(); showSubmission(chatId); controls(); onChatSelected(chatId); }
    else return;
    prompt.focus();
  }
  function newChat() {
    const privateChat = task ? task.useModelMemory === false : privacy.checked === true;
    saveDraft(); reset(); privacy.checked = privateChat;
    onChatSelected(null); controls(); prompt.focus();
  }
  function resetWorkspace() {
    workspaceEpoch++; profiles.reset(true); snapshot = undefined; backgroundSetup = undefined;
    drafts.clear(); submissions.clear(); history.reset();
    for (const button of guideButtons.values()) button.remove();
    guideButtons.clear(); reset();
  }
  newWithGuide.addEventListener('click', () => {
    if (!task?.writingStyle || active(job) || submitting) return;
    const picked = { id: task.writingStyle.id || task.id, kind: task.recipeKind, label: task.writingStyle.text.slice(0,80) };
    reset(); selectedGuide = picked; controls(); prompt.focus();
  });
  fresh.addEventListener('click', newChat);
  file.addEventListener('change', () => {
    dataset = replay = null;
    approval = false;
    setStatus('');
    controls();
  });
  for (const field of [prompt, incoming])
    field.addEventListener('input', () => {
      approval = false;
      replay = null;
      if (lookupPending) setStatus('');
      lookupPending = null;
      preview = null;
      if (!task) { showPlan(null); setStatus(''); }
      controls();
    });
  stop.addEventListener('click', async () => {
    if (!active(job)) return;
    const stamp = version;
    stop.disabled = true;
    try {
      await api.post('/api/jobs/' + job.id + '/cancel');
      if (stamp === version) setStatus('Stopping…');
    } catch (error) {
      if (stamp === version) setStatus(error.message);
    } finally {
      stop.disabled = false;
    }
  });
  guideEditor.addEventListener('input', () => { guideDirty = true; controls(); });
  savePreferences.addEventListener('click', () => {
    if (active(job) || submitting || !guideEditor.value.trim()) return;
    pendingGuideText = guideEditor.value.trim();
    prompt.value = 'Save my edited writing guide.';
    form.requestSubmit();
  });
  saveStyle.addEventListener('click', () => {
    if (active(job) || submitting) return;
    nextFresh = false; pendingGuideText = null;
    prompt.value = 'Save the writing style and corrections from this conversation for future updates.';
    form.requestSubmit();
  });
  nextUpdate.addEventListener('click', () => {
    nextFresh = true;
    prompt.value = '';
    prompt.placeholder = task?.writingStyle?.version === 'weekly-source-v1'
      ? 'Update title on the first line, then one complete note per line. Include each owner and any date.'
      : 'Paste the new notes. Your saved style will be reused; earlier project facts will be left out.';
    setStatus('New update · using your saved writing guide');
    controls(); prompt.focus();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const tuning = tuningAction;
    tuningAction = null;
    if (!tuning && ['tune','restore-base'].includes(replay?.mode)) replay = null;
    if (submitting || active(job) || (!tuning && !prompt.value.trim())) return;
    const stamp = version, scope = workspaceEpoch,
      request = tuning ? (tuning.mode === 'tune' ? 'Test and tune the model with my examples.' : 'Use the original model for this conversation.') : prompt.value.trim();
    submitting = true;
    let submission;
    controls();
    try {
      const kind = requestKind(request);
      const lookup = !tuning && !nextFresh && !pendingGuideText && task?.recipeKind === 'general' ? chatFactCheck(request) : null;
      if (lookup?.error) throw Error(lookup.error);
      if (lookup) {
        if (!canFactCheck()) {
          lookupPending = null;
          throw Error('Update the local companion to check public sources inside this chat.');
        }
        if (!task.prepared || task.reviewRestoredModel || task.weightsReleased)
          throw Error('A public lookup needs a network-enabled companion and your existing local model ready.');
        if (lookupPending !== request) {
          lookupPending = request;
          replay = preview = null;
          approval = false;
          setStatus('Review the public search terms before continuing.');
          return;
        }
        lookupPending = null;
      }
      if (!kind && !task && !dataset && !file.files?.[0]) {
        const available = choices.filter(choice => choice.available()).map(choice => choice.title.toLowerCase());
        if (canUseSalesCsv() || canReviewCsv()) available.push('attach a CSV');
        throw Error(available.length ? 'This companion can help you ' + new Intl.ListFormat('en', {type:'disjunction'}).format(available) + '.' : 'Connect a companion that supports conversations.');
      }
      const monthly =
        !kind &&
        !task &&
        onMonthlyReport && canReviewCsv() &&
        /\b(monthly|(?:by|each|every|per) month|month[- ](?:to|over)[- ]month)\b/i.test(request);
      if (!kind && !monthly && !task && !canUseSalesCsv())
        throw Error('This companion can use a CSV for a monthly report. Ask for totals by month.');
      if (preview && (preview.request !== request || preview.kind !== kind)) {
        preview = null; approval = false; replay = null;
      }
      if (!lookup && !monthly && (!task?.prepared || task.reviewRestoredModel || task.weightsReleased || kind === 'image' || (task.taskPlan && task.status === 'failed')) && !approval && !replay) {
        setStatus('Getting the model ready…');
        const setup = canPlanTasks()
          ? await api.post('/api/conversations/plan', { kind, request, instantReplyVersion:1, ...(!task && profiles.selected()?{profileId:profiles.selected().id}:{}), ...(task ? { taskId: task.id } : {}),
            ...(tuning || nextFresh || pendingGuideText || selectedGuide || profiles.input().report ? { allowInstant:false } : {}) })
          : await api.get('/api/conversations/setup' + (kind ? '?kind=' + kind : ''));
        if (stamp !== version) return;
        if (setup.error) throw Error(setup.error);
        if (setup.plan) { preview = { request, kind, plan: setup.plan, setupJobId:setup.setupJobId }; showPlan(setup.plan); }
        if (setup.instantReply !== true && (!setup.modelCached || !setup.runtimeReady) && !setup.setupJobId) {
          approval = true;
          const size = Number.isFinite(setup.downloadGB) ? `about ${setup.downloadGB.toFixed(2)} GB` : 'additional files';
          setStatus(`First-time setup needs ${size}. Approve the download to continue. You can stop it after it starts.`);
          return;
        }
      }
      if (!kind && !task && !dataset) {
        if (!file.files?.[0] || !/\.csv$/i.test(file.files[0].name))
          throw Error('Attach a CSV file.');
        setStatus('Reading the CSV on this Mac…');
        const imported = await api.upload(file.files[0], { trend: true });
        if (stamp !== version) return;
        dataset = imported;
      }
      if (monthly) {
        onMonthlyReport(dataset, request, file.files);
        reset();
        return;
      }
      id ??= crypto.randomUUID();
      replay ??= {
        ...profiles.input(),
        request,
        ...(['general','email'].includes(kind) ? { mode: pendingGuideText ? 'save-guide' : request === 'Save the writing style and corrections from this conversation for future updates.' ? 'save-style' : nextFresh ? 'fresh' : 'respond' } : {}),
        ...(kind
          ? { kind, ...(kind === 'email' && (!task || task.request === '') ? { incoming: incoming.value?.trim() || '' } : {}) }
          : { datasetId: task?.datasetId || dataset.id }),
        ...(pendingGuideText ? { guideText:pendingGuideText } : {}),
        ...(tuning ? { mode: tuning.mode, ...(tuning.examples ? { examples: tuning.examples } : {}) } : {}),
        ...(!task && personalChats() ? { useModelMemory:privacy.checked !== true } : {}),
        ...(!task && selectedGuide ? { guideId: selectedGuide.id } : {}),
        parent: task?.turns.at(-1)?.id ?? null,
        allowSetup: approval,
        ...(lookup ? {confirmPublicLookup:true} : {}),
        ...(preview ? { planKey: preview.plan.key } : {}),
        ...(preview?.setupJobId ? {setupJobId:preview.setupJobId} : {}),
        turnId: crypto.randomUUID(),
      };
      const submittedId = id;
      submission = {id:submittedId, payload:replay, createdAt:Date.now(), state:'sending'};
      submissions.set(submittedId, submission); controls();
      const made = await api.post('/api/conversations/' + submittedId + '/turns', replay);
      if (scope !== workspaceEpoch) return;
      submission.state = 'queued'; submission.jobId = made.jobId;
      drafts.delete(submittedId);
      if (stamp !== version) {
        if (id === submittedId) { submitting = false; showSubmission(submittedId); controls(); }
        const latest = await api.get('/api/state');
        if (scope === workspaceEpoch) observe(latest);
        return;
      }
      job = { id: made.jobId, status: 'queued', awaiting: true };
      if (!tuning) prompt.value = '';
      nextFresh = false;
      pendingGuideText = null;
      approval = false;
      preview = null;
      replay = null;
      pending.hidden = false;
      pending.textContent = request;
      setStatus('Waiting for this Mac…');
      const latest = await api.get('/api/state');
      if (stamp === version) observe(latest);
    } catch (error) {
      if (submission && scope === workspaceEpoch && submissions.has(submission.id)) {
        submission.state = 'unknown';
        if (id === submission.id) { submitting = false; showSubmission(id); }
        controls();
      }
      if (stamp === version) {
        if (error.message.includes('Local setup changed')) {
          approval = false; preview = replay = null; showPlan(null);
        }
        setStatus(error.message);
      }
    } finally {
      if (stamp === version) {
        submitting = false;
        controls();
      }
    }
  });
  controls();
  return { element, content, reset:resetWorkspace, newChat, observe, open, refreshCapabilities: controls };
}

export { conversationWorkspace as salesConversation };
