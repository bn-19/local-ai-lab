// A source-preserving writing recipe. The model chooses sections, never facts.
export const weeklySections = ['Shipped', 'Risks', 'Next'];
const missingDate = /\b(?:no\s+(?:(?:agreed|firm|replacement|confirmed|fixed)\s+)?(?:deadline|(?:due\s+)?date)(?=\s*(?:[.;,!]|$)|\s+(?:(?:has been|is|was)\s+)?(?:agreed|set|decided|specified|confirmed|yet)\b)|(?:deadline|(?:due\s+)?date)\s*(?::\s*)?(?:(?:is|has been|remains|was)\s+)?(?:not\s+(?:yet\s+)?(?:set|agreed|decided|confirmed)|unset|unknown|tbd)\b|without\s+(?:an?\s+)?(?:deadline|date)(?=\s*(?:[.;,!]|$)))/i;
// Only an explicit instruction changes a preference. A phrase inside project notes is data.
export function deadlinePreference(request) {
  if (typeof request !== 'string' || request.length > 600 || /\n/.test(request)) return null;
  const text = request.trim().replace(/^please\s+/i, '');
  if (/^(?:stop|do not|don't|don’t|never|no longer)\s+(?:adding|using|writing|including|appending|add|use|write|include|append)\b[^.!?]*(?:date not set|that phrase)/i.test(text) ||
      /^(?:disable|turn off|remove)\b[^.!?]*(?:missing.deadline|date not set)\b/i.test(text)) return false;
  if (/^(?:(?:for|when)\b[^.!?]{0,180}?[,;]\s*)?(?:write|use|say|add|append|include)\b[^.!?]*\bdate not set\b/i.test(text)) return true;
  return null;
}
export function weeklyGuide(teaching, previous) {
  const sources = teaching.filter(x => typeof x === 'string' && x.trim());
  const text = sources.join('\n\n');
  if (!previous?.version?.startsWith('weekly-source-') && (!/weekly\s+(?:project\s+)?update/i.test(text) ||
      !/Shipped[\s\S]*Risks[\s\S]*Next/i.test(text))) return null;
  const limits = [...text.matchAll(/(?:at most|under|no more than|maximum(?: of)?|max)\s+(\d{2,3})\s+words/gi)];
  const maxWords = limits.length ? Number(limits.at(-1)[1]) : previous?.maxWords || 150;
  if (maxWords < 40 || maxWords > 500) return null;
  // Preserve the exact teaching alongside the small supported format. No lossy summary.
  let missingDeadline = previous?.missingDeadline ?? false;
  for (const source of sources) { const choice = deadlinePreference(source); if (choice !== null) missingDeadline = choice; }
  return { version: 'weekly-source-v1', headings: [...weeklySections], maxWords,
    missingDeadline, teaching: sources, text: `Weekly update: one headline; Shipped / Risks / Next; concise bullets; at most ${maxWords} words. Keep the supplied wording and facts.${missingDeadline ? ' For an explicitly missing deadline, append “date not set” to that same note.' : ''}` };
}
export function readWeeklyNotes(request) {
  const clean = request.trim().replace(/^(?:write|draft|make)\s+(?:my\s+|a\s+)?weekly\s+(?:project\s+)?update\s+(?:from|using)\s+(?:these\s+|the\s+)?notes:\s*/i, '');
  const lines = clean.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (/\b(?:teach|learn|examples|style)\b/i.test(lines[0] || '') || lines.length < 2 || lines.length > 17 || lines[0].length > 140 || /^[-*•]\s/.test(lines[0]))
    return null;
  const title = lines.shift().replace(/^title:\s*/i, '');
  const notes = lines.map(x => x.replace(/^(?:[-*•]|\d+[.)])\s+/, ''));
  if (!title || notes.some(x => !x || x.length > 1000)) return null;
  return { title, notes };
}
export function weeklyLabels(value, count) {
  const sections = Array.isArray(value) ? value : value?.sections;
  if (!Array.isArray(sections) || sections.length !== count || sections.some(x => !weeklySections.includes(x)))
    throw Error('The local model could not organize every note. Retry; your notes are unchanged.');
  return sections;
}
export function renderWeekly(notes, sections, guide) {
  weeklyLabels(sections, notes.notes.length);
  const items = notes.notes.map((source, i) => ({ source, section: sections[i],
    text: guide.missingDeadline && missingDate.test(source) && !/\bdate not set\b/i.test(source)
      ? source.replace(/[.!?]$/, '') + ' — date not set.' : source }));
  const text = [notes.title, ...guide.headings.flatMap(section => [section,
    ...items.filter(x => x.section === section).map(x => '- ' + x.text)])].join('\n');
  const words = text.trim().split(/\s+/).length;
  if (words > guide.maxWords)
    throw Error(`These notes make a ${words}-word update; your saved limit is ${guide.maxWords}. Shorten the notes and retry. No facts were removed.`);
  return { kind: 'text', text, sourceNotes: notes, items, writingMethod: 'source-preserving', wordCount: words };
}
export const weeklyClassificationInstructions = [
  'Organize weekly project notes. Do not rewrite or invent text. Return only JSON {"sections":["Shipped","Risks","Next"]}, with exactly one section label for EACH input note, in input order. The example array is illustrative, not a fixed answer.',
  'Shipped: completed work, obtained approvals, finished documentation, successful tests. Risks: current blockers, failing tests, incomplete dependencies, withdrawn dates, unresolved problems. Next: future actions, planned releases, tentative targets, tasks without agreed deadlines.',
  'If a note has both completed and outstanding work, choose the section for its outstanding action or blocker. A target conditional on an approval belongs in Next. A note saying a release has NOT shipped must not be labeled Shipped. Fixed failures are completed work, not current failures. Do not infer missing information.',
].join(' ');
export const weeklyClassificationFormat = { type: 'object', required: ['sections'], additionalProperties: false,
  properties: { sections: { type: 'array', items: { type: 'string', enum: weeklySections }, minItems: 1, maxItems: 16 } } };
export async function draftWeekly(job, model, binding, notes, guide, signal, progress, generateText) {
  await progress('Organizing your notes without rewriting facts');
  let elapsedMs = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await generateText(job, model, binding, {
      notes: notes.notes.map((text, index) => ({ id: index + 1, text })),
      ...(attempt ? { correction: `Return exactly ${notes.notes.length} section labels, one for each note. Use only Shipped, Risks, Next.` } : {}),
    }, signal, weeklyClassificationInstructions, weeklyClassificationFormat);
    elapsedMs += result.elapsedMs;
    let labels;
    try { labels = weeklyLabels(result.value, notes.notes.length); }
    catch (error) { if (attempt) throw error; else continue; }
    signal.throwIfAborted();
    return { answer: renderWeekly(notes, labels, guide), modelMs: elapsedMs };
  }
}
