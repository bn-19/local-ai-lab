// Public synthetic conversations, disjoint from the qualification prompts.
// Only request strings go to the app. Score the final saved answer independently.
import { isDeepStrictEqual } from 'node:util';

export const everydayVersion = 'everyday-conversations-v2';
const rule = (label, test) => ({ label, test });
const exact = expected => rule('Only the requested value ' + JSON.stringify(expected), text => text === expected);
const json = expected => rule('JSON matching ' + JSON.stringify(expected), text => {
  try { return isDeepStrictEqual(JSON.parse(text), expected); } catch { return false; }
});
const turn = (request, ...rules) => ({ request, rules });
// A trailing space or Markdown hard break does not change a displayed line's
// words. Preserve internal spacing, extra lines, order, case and punctuation.
const lines = text => text.split('\n').map(line => line.trimEnd());
const words = text => text.trim().split(/\s+/).length;
const invitation = (day, place, container, withdrawn) => [
  rule('Two lines headed SEED EXCHANGE', text => lines(text).length === 2 && lines(text)[0] === 'SEED EXCHANGE'),
  rule('Invitation line has at most 12 words', text => Boolean(lines(text)[1]) && words(lines(text)[1]) <= 12),
  rule('Invitation asks visitors to bring ' + container, text => new RegExp('\\bbring\\b.*\\b' + container + '\\b', 'i').test(lines(text)[1] || '')),
  rule(day + ' and ' + place + ' on the invitation line', text => [day, place].every(fact => lines(text)[1]?.toLowerCase().includes(fact.toLowerCase()))),
  rule('Withdrawn details omitted', text => withdrawn.every(term => !text.toLowerCase().includes(term))),
];
const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const sentences = text => Array.from(segmenter.segment(text), part => part.segment.trim());
const itemUpdates = (place, status) => [
  rule('Two sentences within 20 words total', text => sentences(text).length === 2 && words(text) <= 20),
  rule('First sentence reports the tent arrived and names ' + place, text => {
    const first = sentences(text)[0] || '';
    return /\btent\b/i.test(first) && /\barrived\b/i.test(first) && first.toLowerCase().includes(place.toLowerCase());
  }),
  rule('Second sentence reports the stove ' + status, text => {
    const second = sentences(text)[1] || '';
    return /\bstove\b/i.test(second) && new RegExp('\\b' + status + '\\b', 'i').test(second);
  }),
  rule('No negated arrival or contradictory update', text => !/\b(?:not|never|hasn't|hasn’t|didn't|didn’t)\b/i.test(text) &&
    (status === 'delayed' ? !/\barrived\b/i.test(sentences(text)[1] || '') : !/\b(?:delayed|maple)\b/i.test(text))),
];
const nameRules = starts => [
  rule('Three plain two-word names with distinct second words', text => {
    const names = lines(text);
    return names.length === 3 && names.every(name => /^[A-Za-z]+ [A-Za-z]+$/.test(name)) &&
      new Set(names.map(name => name.split(' ')[1].toLowerCase())).size === 3;
  }),
  rule('Required first words ' + starts.join(', '), text =>
    isDeepStrictEqual(lines(text).map(line => line.split(' ')[0]).sort(), [...starts].sort())),
];

export const everydayCases = [
  { id: 'errand-order', turns: [
    turn('Sort my errand stops by closing time, earliest first. The post office closes at 17:00, the bakery at 13:00, and the tailor at 16:00. Give only a JSON array of the lowercase stop names: post office, bakery, tailor.',
      json(['bakery', 'tailor', 'post office'])),
    turn('The bakery will stay open until 18:00 after all. Keep the other closing times and update the list in the same format.',
      json(['tailor', 'post office', 'bakery'])),
  ] },
  { id: 'seed-exchange', turns: [
    turn('For our event sign, give me two lines. The first line must be exactly SEED EXCHANGE. On the second line ask visitors to bring a jar to Alder Hall on Saturday. Use the word bring and at most 12 words on that line.',
      ...invitation('Saturday', 'Alder Hall', 'jar', [])),
    turn('It has moved to Sunday at Birch Hall. Leave the first line unchanged. Keep asking for a jar with the word bring, in at most 12 words on line two.',
      ...invitation('Sunday', 'Birch Hall', 'jar', ['saturday', 'alder'])),
    turn('Replace the jar with an envelope. Keep the corrected day and location, the heading, and the same limit on the invitation line.',
      ...invitation('Sunday', 'Birch Hall', 'envelope', ['jar', 'saturday', 'alder'])),
  ] },
  { id: 'craft-change', turns: [
    turn('I am buying three spools at $4 each and two clasps at $3 each. I pay with $25. How many dollars in change should I get? Return only the whole number.', exact('7')),
    turn('Before paying, I put one spool back and add one more clasp. Same prices and payment. Return just my new change in whole dollars.', exact('8')),
  ] },
  { id: 'reservation-slip', turns: [
    turn('Use only this slip: "Craft table reserved for Robin for Thursday." Fill in a JSON object with keys guest, day, room. Copy the known values exactly and use null for a missing value. Give only the object.',
      json({ guest: 'Robin', day: 'Thursday', room: null })),
    turn('The room is Fern. Also transfer the reservation to Noor. Give the complete updated object, keeping the unchanged detail.',
      json({ guest: 'Noor', day: 'Thursday', room: 'Fern' })),
  ] },
  { id: 'equipment-handoff', turns: [
    turn('Our tent arrived for pickup at Maple Dock. Our stove is delayed. Summarize this in two short sentences, tent first and stove second. Use the exact status words arrived and delayed for the respective items. Include the pickup place with the tent. Use at most 20 words total and omit a heading.',
      ...itemUpdates('Maple Dock', 'delayed')),
    turn('Pickup moves to Pine Shed and the stove has arrived too. Update the same two sentences with the new facts. Use arrived for each item and keep the same word limit.',
      ...itemUpdates('Pine Shed', 'arrived')),
  ] },
  { id: 'parcel-locker', turns: [
    turn('Choose the cheapest locker long enough for my 41 cm parcel. Elm is 35 cm and costs $3, Ash is 50 cm and costs $6, and Bay is 45 cm and costs $5. Give just the locker name.', exact('Bay')),
    turn('My parcel actually measures 47 cm. Apply the same rule to the same options. Again, just the name.', exact('Ash')),
  ] },
  { id: 'puzzle-names', turns: [
    turn('Give me three possible two-word names for a puzzle night. Start one with Maze, one with Riddle, and one with Cipher, exactly capitalized as shown. End each with a different single English word of your choice. Use plain letters, one name per line, without bullets or a heading.',
      ...nameRules(['Maze', 'Riddle', 'Cipher'])),
    turn('Replace only the Riddle name with a two-word name starting with Lantern. Keep both other names exactly as you wrote them, in their original positions. Keep the same plain three-line format and distinct second words.',
      ...nameRules(['Maze', 'Lantern', 'Cipher']),
      rule('Both retained names and the replacement position match the delivered first answer', (text, previous) => {
        const original = lines(previous);
        return original.length === 3 && original.some(name => name.startsWith('Riddle ')) &&
          original.every((name, index) => name.startsWith('Riddle ') ? lines(text)[index]?.startsWith('Lantern ') : lines(text)[index] === name);
      })),
  ] },
  { id: 'laundry-timing', turns: [
    turn('My wash starts at 08:15. Washing takes 35 minutes and drying takes 50 minutes. If I switch immediately, when can I fold? Give only a 24-hour HH:MM time.', exact('09:40')),
    turn('The dryer is occupied until 09:05. Washing and drying times are unchanged. Give just my new earliest folding time in the same format.', exact('09:55')),
  ] },
];

export function scoreEverydayTurn(spec, answer, previous = '') {
  const text = answer.replace(/\r\n?/g, '\n').trim();
  const checks = spec.rules.map(({ label, test }) => ({ label, passed: Boolean(test(text, previous.replace(/\r\n?/g, '\n').trim())) }));
  return { passed: checks.every(check => check.passed), checks };
}
