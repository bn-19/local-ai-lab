import { createHash } from 'node:crypto';
import { localTextSetup, generateText, textModelBinding } from './conversation-model.mjs';
import { discoverCity, tripThemes } from './city-guide.mjs';
import { tripDates } from './trip-calendar.mjs';
import { planCity } from './city-itinerary.mjs';
import { washington } from './trip-guide.mjs';

export const tripSetup = (request, boundModel) => localTextSetup('trip', request, boundModel);
const system =
  'You are planning one day of a city trip. Choose a walk from the menu that best matches the latest request. Return only a JSON object with the string field "walk". Copy that walk identifier verbatim, including any plus signs. The latest request overrides earlier requests. Match the requested interests, preserve specifically requested places in a revision, and give each day variety. A user interested in art and gardens should see a garden as well as galleries. If no option can satisfy a required activity return {"walk":"none"}.';
const integer = { type: 'integer' },
  string = { type: 'string' };
const obj = (properties) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const schema = obj({ walk: string });
const checksGuide = {
  city: 'Linden',
  places: [
    { id: 'orchard', name: 'Orchard Garden', area: 'square', setting: 'outdoor' },
    { id: 'museum', name: 'Linden Museum', area: 'square', setting: 'indoor' },
    { id: 'archive', name: 'City Archive', area: 'square', setting: 'indoor' },
    { id: 'pier', name: 'East Pier', area: 'port', setting: 'outdoor' },
  ],
};
const intakeSystem =
  'Extract the trip details explicitly supplied by this traveler. Return only JSON with city (string, empty if unknown), days (total integer duration, 0 if unknown), indoorDays (array of day numbers where the traveler requires indoor visits, including a rainy day), replaceDays (array of day numbers where ALL former stops must be replaced), editDays (array of ONLY the days requested to change; empty for a new trip or a whole-trip change). Prior answers supply context for a revision. Never choose a default city, dates or duration. Day 2 in a revision is a day number, not a change in length.';
const dayNumbers = { type: 'array', items: integer };
const intakeSchema = obj({
  city: string,
  days: integer,
  indoorDays: dayNumbers,
  replaceDays: dayNumbers,
  editDays: dayNumbers,
});
async function readBrief(call, request, history, prior) {
  const result = await call({ request, history, prior }, intakeSystem, intakeSchema);
  const v = result.value;
  if (
    typeof v?.city !== 'string' ||
    v.city.length > 120 ||
    !Number.isInteger(v.days) ||
    v.days < 0 ||
    ![v.editDays, v.indoorDays, v.replaceDays].every(
      (a) =>
        Array.isArray(a) &&
        a.every((n) => Number.isInteger(n) && n > 0 && n <= Math.max(3, v.days)),
    )
  )
    throw Error('The local model could not read the trip details. Please rephrase your request.');
  let question;
  if (!v.city.trim())
    question = v.days
      ? 'Which city are you visiting?'
      : 'Which city are you visiting, and for how many days?';
  else if (!v.days) question = 'How many days will you be visiting ' + v.city + '?';
  return { ...v, question, elapsedMs: result.elapsedMs };
}
const tests = [
  {
    label: 'Plans within walking areas',
    request: 'Plan one day in Linden. I want the orchard garden and the museum.',
    expect: ['orchard', 'museum'],
  },
  {
    label: 'Revises a day for rain',
    request: 'Swap the garden for the archive because of rain. Keep the museum.',
    prior: [['orchard', 'museum']],
    expect: ['archive', 'museum'],
  },
  {
    label: 'Asks for missing trip details',
    request: 'Plan a trip itinerary for me.',
    question: true,
  },
];
const version = 'trip-v1';
const recipeId = createHash('sha256')
  .update(JSON.stringify([version, system, schema, intakeSystem, intakeSchema, tests, checksGuide]))
  .digest('hex');

const numerals = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];
const number = (s) => (/^\d+$/.test(s) ? Number(s) : numerals.indexOf(s.toLowerCase()));
function requestedCount(text, unit) {
  const m = new RegExp(
    '\\b(\\d+|' + numerals.slice(1).join('|') + ')[ -]+' + unit + '\\b',
    'i',
  ).exec(text);
  return m ? number(m[1]) : null;
}
function protectedDays(text) {
  const keep = new Set();
  for (const m of text.matchAll(
    /\b(?:keep|preserve|leave)\s+(?:the\s+)?day\s+(one|two|three|[1-3])\s+(?:exactly\s+)?(?:as\b|unchanged\b|alone\b|intact\b)/gi,
  ))
    keep.add(number(m[1]));
  return keep;
}
function dayConstraints(brief, request, previous, indoorDays = []) {
  const hasWeather = /\b(?:indoor\w*|inside|rain\w*|wet weather)\b/i.test(request);
  const replacesAll =
    /\b(?:replace|swap|change|substitute|new|different)\b/i.test(request) &&
    /\b(?:both|all|every|entire|whole|(?:two|three|2|3) new)\b/i.test(request);
  return {
    indoorDays: hasWeather ? brief.indoorDays : indoorDays,
    editDays: previous.length ? brief.editDays : [],
    replaceDays: previous.length && replacesAll ? brief.replaceDays : [],
  };
}
export function applyTrip(
  value,
  {
    guide,
    previous = [],
    request = '',
    duration = null,
    perDay = null,
    indoorDays = [],
    editDays = [],
    replaceDays = [],
  },
) {
  if (value?.kind === 'question') {
    if (typeof value.question !== 'string' || !value.question.trim() || value.question.length > 350)
      throw Error('Ask one short question about the missing trip detail.');
    return { question: value.question.trim() };
  }
  const length = value?.length;
  if (
    value?.kind !== 'plan' ||
    !Number.isInteger(length) ||
    length < 1 ||
    length > 3 ||
    !Array.isArray(value.updates) ||
    !value.updates.length
  )
    throw Error('Return a plan of one to three days or ask for clarification.');
  if (duration !== null && duration !== length)
    throw Error('Use the requested trip length, or ask for clarification.');
  const plan = Array.from({ length }, (_, i) => previous[i]?.slice() || null);
  const places = new Map(guide.places.map((p) => [p.id, p])),
    seenDays = new Set(),
    fixed = protectedDays(request);
  for (const update of value.updates) {
    const day = update?.day,
      ids = update?.stops;
    if (!Number.isInteger(day) || day < 1 || day > length || seenDays.has(day))
      throw Error('Return each requested day once.');
    seenDays.add(day);
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 3 ||
      ids.some((id) => !places.has(id))
    )
      throw Error('Use one to three exact guide IDs per day.');
    if (
      fixed.has(day) &&
      previous[day - 1] &&
      JSON.stringify(ids) !== JSON.stringify(previous[day - 1])
    )
      throw Error('Omit days the traveler wants to keep unchanged.');
    if (
      previous[day - 1] &&
      editDays.length &&
      !editDays.includes(day) &&
      JSON.stringify(ids) !== JSON.stringify(previous[day - 1])
    )
      throw Error('Only revise the requested days.');
    if (indoorDays.includes(day) && ids.some((id) => places.get(id).setting !== 'indoor'))
      throw Error('Choose only indoor venues on day ' + day + '.');
    if (replaceDays.includes(day) && ids.some((id) => previous[day - 1]?.includes(id)))
      throw Error('Replace every former stop on day ' + day + '.');
    plan[day - 1] = ids;
    if (perDay !== null && ids.length !== perDay)
      throw Error('Use the requested number of stops on each changed day.');
    if (new Set(ids.map((id) => places.get(id).area)).size !== 1)
      throw Error('Each day must use places in one walking area.');
  }
  if (plan.some((ids) => !ids) || new Set(plan.flat()).size !== plan.flat().length)
    throw Error('Fill every day and use each place only once across the trip.');
  if (editDays.some((d) => !seenDays.has(d))) throw Error('Include every requested day change.');
  return { plan };
}
function walks(places, count) {
  const groups = Object.values(Object.groupBy(places, (p) => p.area));
  const options = [];
  function combine(group, start, selected) {
    if (selected.length === count) {
      options.push(selected);
      return;
    }
    for (let i = start; i < group.length; i++) combine(group, i + 1, [...selected, group[i]]);
  }
  for (const group of groups) combine(group, 0, []);
  return options;
}

async function select(call, guide, request, history, previous, limits) {
  const length = limits.duration || previous.length || 1;
  const allDays = Array.from({ length }, (_, i) => i + 1);
  const fixed = protectedDays(request);
  const changing = allDays.filter(
    (d) =>
      !previous[d - 1] ||
      (!fixed.has(d) && (!limits.editDays?.length || limits.editDays.includes(d))),
  );
  const reserved = allDays
    .filter((d) => !changing.includes(d))
    .flatMap((d) => previous[d - 1] || []);
  const candidates = changing.map((day) => {
    const indoor = limits.indoorDays?.includes(day),
      replace = limits.replaceDays?.includes(day);
    const places = guide.places.filter(
      (p) =>
        !reserved.includes(p.id) &&
        (!indoor || p.setting === 'indoor') &&
        (!replace || !previous[day - 1]?.includes(p.id)),
    );
    return walks(places, limits.perDay ?? previous[day - 1]?.length ?? 2);
  });
  const available = (option, used) => option.every((s) => !used.has(s.id));
  const add = (used, option) => new Set([...used, ...option.map((s) => s.id)]);
  function canFinish(index, used) {
    return (
      index === candidates.length ||
      candidates[index].some((o) => available(o, used) && canFinish(index + 1, add(used, o)))
    );
  }
  const updates = [];
  let elapsedMs = 0,
    used = new Set(reserved);
  for (const [i, day] of changing.entries()) {
    const options = candidates[i].filter(
      (o) => available(o, used) && canFinish(i + 1, add(used, o)),
    );
    if (!options.length)
      return {
        question:
          'The guide has too few matching stops for that combination. Would you like fewer stops or a different walking area?',
        elapsedMs,
      };
    const menu = options.map((o) => ({
      walk: o.map((p) => p.id).join('+'),
      visits: o.map((p) => p.name + ' (' + p.setting + ')'),
    }));
    const previousVisits = previous.map((ids) =>
      ids.map((id) => guide.places.find((p) => p.id === id)?.name),
    );
    const chosenSoFar = updates.map((u) =>
      u.stops.map((id) => guide.places.find((p) => p.id === id).name),
    );
    const result = await call(
      { request, history, day, city: guide.city, previousVisits, chosenSoFar, options: menu },
      system,
      schema,
    );
    elapsedMs += result.elapsedMs;
    const key = result.value?.walk;
    const index = menu.findIndex((o) => o.walk === key);
    if (key === 'none')
      return {
        question:
          'I couldn’t match that request to the places in this guide. Which activities matter most to you?',
        elapsedMs,
      };
    if (index < 0) throw Error('The local model picked an unavailable walk. Retry the trip.');
    const choice = options[index];
    used = add(used, choice);
    updates.push({ day, stops: choice.map((s) => s.id) });
  }
  if (!updates.length) return { plan: previous.slice(0, length), elapsedMs };
  return {
    ...applyTrip(
      { kind: 'plan', length, updates },
      { guide, previous, request, ...limits, editDays: changing },
    ),
    elapsedMs,
  };
}
export async function tripTurn(job, task, signal, progress) {
  const { binding, prepared: prior } = await textModelBinding(job, task, signal, progress, {
    version,
    recipeId,
    label: 'trip',
  });
  const call = (input, instructions, format) =>
    generateText(job, task.model, binding, input, signal, instructions, format);
  let prepared = prior;
  if (prepared?.recipeId !== recipeId) {
    const checks = [];
    for (const test of tests) {
      await progress('Testing trip model · ' + test.label);
      const checkHistory = test.prior
        ? ['Plan one day in Linden with the orchard garden and museum.']
        : [];
      const intake = await readBrief(
        call,
        test.request,
        checkHistory,
        test.prior ? { city: 'Linden', days: 1, indoorDays: [] } : null,
      );
      const result = test.question
        ? intake
        : await select(call, checksGuide, test.request, checkHistory, test.prior || [], {
            duration: intake.days,
            ...dayConstraints(intake, test.request, test.prior || []),
          });
      if (
        test.question
          ? !result.question
          : result.plan?.length !== 1 ||
            result.plan[0].length !== test.expect.length ||
            !test.expect.every((id) => result.plan[0].includes(id))
      )
        throw Error('Trip model check failed: ' + test.label + '. Retry before planning a trip.');
      checks.push({ label: test.label, elapsedMs: result.elapsedMs });
    }
    prepared = {
      version,
      recipeId,
      binding,
      selected: 'baseline',
      evidence: { total: checks.length, checks, jobId: job.id },
    };
  }
  const request = job.payload.request;
  const priorTurn = task.turns.findLast((t) => t.answer.kind === 'itinerary');
  const previous = priorTurn?.answer.days.map((d) => d.stops.map((p) => p.id)) || [];
  const questions = task.turns.map((t) => t.request);
  const history = [...new Set([...questions.slice(0, 1), ...questions.slice(-5)])].map((s) =>
    s.slice(0, 500),
  );
  const duration = requestedCount(request, 'days?') ?? (previous.length || null);
  const perDay =
    requestedCount(request, 'stops? (?:each|per|a) day') ?? priorTurn?.answer.stopsPerDay ?? null;
  await progress(
    previous.length ? 'Revising the saved itinerary' : 'Planning the itinerary on this Mac',
  );
  const context = task.turns.findLast((t) => t.answer.tripContext)?.answer.tripContext;
  const brief = await readBrief(
    call,
    request,
    history,
    priorTurn
      ? {
          city: priorTurn.answer.city,
          days: previous.length,
          indoorDays: priorTurn.answer.indoorDays || [],
        }
      : context || null,
  );
  const tripLength = duration ?? brief.days;
  let question = brief.question;
  const city = brief.city.trim() || context?.city || priorTurn?.answer.city;
  if (
    city &&
    !/^(?:Washington(?:,?\s+D\.?\s*C\.?)?|D\.?\s*C\.?|District of Columbia)$/i.test(city)
  ) {
    const sameCity = (name) => name?.toLowerCase() === city.toLowerCase();
    const old = sameCity(priorTurn?.answer.city) ? priorTurn.answer : null;
    const daysRequested =
      requestedCount(request, 'days?') ||
      (sameCity(context?.city) && context.days) ||
      tripLength ||
      (/\bweekend\b/i.test(request) ? 2 : 0);
    const clarify = (text, modelMs = brief.elapsedMs) => ({
      prepared,
      action: 'clarify',
      modelMs,
      answer: { kind: 'question', text, tripContext: { city, days: daysRequested } },
    });
    if (daysRequested > 3 || (perDay && perDay !== 2))
      return clarify(
        'I can check two stops per day for up to three days. Which dates would you like to plan that way?',
      );
    const supplied = tripDates(request, daysRequested);
    const dates = supplied ?? old?.dates;
    if (!dates?.length)
      return clarify(
        supplied
          ? 'Which one to three consecutive dates should I use? Please include the year.'
          : 'Which dates will you be in ' + city + '? Please include the year.',
      );
    const revise = old && JSON.stringify(dates) === JSON.stringify(old.dates);
    const topics = [
      ...new Set([...(revise ? old.topics : []), ...tripThemes([...history, request].join(' '))]),
    ].sort();
    let guide = prepared.cityGuide;
    if (
      !sameCity(guide?.city) ||
      guide.checked !== new Date().toISOString().slice(0, 10) ||
      JSON.stringify(guide.topics) !== JSON.stringify(topics)
    ) {
      guide = await discoverCity(city, topics, signal, progress);
      prepared = { ...prepared, cityGuide: guide };
    }
    await progress('Planning with checked places and walking routes');
    const result = await planCity({
      guide,
      dates,
      request,
      history,
      brief,
      previous: revise ? old : null,
      choose: (input) => call(input, system, schema),
    });
    if (result.question) return clarify(result.question, result.elapsedMs + brief.elapsedMs);
    return {
      prepared,
      action: revise ? 'revise' : 'plan',
      modelMs: result.elapsedMs + brief.elapsedMs,
      answer: {
        kind: 'itinerary',
        city: guide.city,
        ...(result.note ? { note: result.note } : {}),
        dates,
        topics,
        days: result.days,
        guideChecked: guide.checked,
        guideSource: guide.source,
        transit: guide.transit,
        text: result.days
          .map((d) => d.date + ' · ' + d.stops.map((s) => s.name).join(' → '))
          .join('\n'),
      },
    };
  }
  if (tripLength > 3)
    question =
      'The local guide covers up to three days. Which one to three days would you like to plan?';
  const limits = {
    duration: tripLength,
    perDay,
    ...dayConstraints(brief, request, previous, priorTurn?.answer.indoorDays),
  };
  const result = question
    ? { question, elapsedMs: 0 }
    : await select(call, washington, request, history, previous, limits);
  result.elapsedMs += brief.elapsedMs;
  if (result.question)
    return {
      prepared,
      action: 'clarify',
      modelMs: result.elapsedMs,
      answer: { kind: 'question', text: result.question },
    };
  const days = result.plan.map((ids, i) => {
    const stops = ids.map((id) => washington.places.find((p) => p.id === id));
    const area = washington.areas[stops[0].area];
    return { day: i + 1, area: area.name, access: area.access, stops };
  });
  return {
    prepared,
    action: previous.length ? 'revise' : 'plan',
    modelMs: result.elapsedMs,
    answer: {
      kind: 'itinerary',
      city: washington.city,
      guideChecked: washington.checked,
      days,
      stopsPerDay: perDay,
      indoorDays: limits.indoorDays,
      text: days
        .map((d) => 'Day ' + d.day + ' · ' + d.stops.map((s) => s.name).join(' → '))
        .join('\n'),
    },
  };
}
