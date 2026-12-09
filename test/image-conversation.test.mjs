import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import {
  whiteBackdropGuide,
  wantsWhiteBackdrop,
  imageMetrics,
  imagePrompt,
  guideRecolor,
  hueCoverage,
  subjectColor,
  splitImageExclusions,
  weights,
} from '../lib/image-recipe.mjs';
import { savedImage } from '../lib/image-conversation.mjs';
import { verifiedWeights } from '../lib/verified-download.mjs';

function swatch(background = [169, 184, 201]) {
  // A saturated red center against cool gray reproduces a failed calibration image.
  const size = 512,
    stride = size * 3 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const offset = stride * y + 1 + x * 3;
      const inside = x >= 128 && x < 384 && y >= 128 && y < 384;
      raw.set(inside ? [225, 18, 30] : background, offset);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  function chunk(name, data) {
    const type = Buffer.from(name),
      length = Buffer.alloc(4),
      crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(data, crc32(type)));
    return Buffer.concat([length, type, data, crc]);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('a cool neutral backdrop cannot pass the blue subject check', () => {
  const bytes = swatch(),
    previous = 'A red teapot on a gray table',
    request = 'Change the teapot to blue. Keep the table.';
  const prompt = imagePrompt(request, previous);
  assert.equal(prompt, 'A blue teapot on a gray table');
  const { red, blue } = imageMetrics(bytes);
  assert.equal(red, 0.25);
  assert.equal(blue, 0);
  const guide = guideRecolor(bytes, previous, prompt, request);
  assert.equal(hueCoverage(guide, 'blue'), 0.25);
  assert.equal(imageMetrics(guide).red, 0);
  const wood = swatch([153, 75, 32]);
  assert.equal(hueCoverage(guideRecolor(wood, previous, prompt, request), 'blue'), 0.25);
  assert.equal(subjectColor(prompt).color, 'blue');
  assert.equal(subjectColor('A red stripe on a white mug'), null);
  assert.throws(() => imageMetrics(bytes.subarray(0, bytes.length - 10)), /PNG/);
});

test('the plain studio backdrop check preserves a colored subject', () => {
  const source = swatch([137, 135, 141]);
  assert.equal(wantsWhiteBackdrop('a red teapot on a plain white background'), true);
  assert.equal(wantsWhiteBackdrop('a white teapot in a kitchen'), false);
  assert.equal(imageMetrics(source).brightBorder, 0);
  const corrected = imageMetrics(whiteBackdropGuide(source));
  assert.equal(corrected.brightBorder, 1);
  assert.equal(corrected.red, 0.25);
});

test('season and time revisions retain the scene and medium', () => {
  const initial = imagePrompt('Draw a watercolor of a cabin by a lake, midday sun, pine trees.');
  const snow = imagePrompt('Make it a snowy winter scene. Keep the cabin by the lake.', initial);
  assert.match(snow, /watercolor of a cabin by a lake/);
  assert.match(snow, /snow-covered/);
  const dusk = imagePrompt('Make it dusk, keep the composition.', snow);
  assert.match(dusk, /dusk/);
  assert.doesNotMatch(dusk, /midday sun/);
});

test('an image read needs a saved turn in the correct recipe and weights require a pinned origin', async () => {
  await assert.rejects(savedImage({ recipeKind: 'image', turns: [] }, 'missing'), /not found/);
  await assert.rejects(savedImage({ recipeKind: 'email', turns: [] }, 'missing'), /not found/);
  for (const url of [
    weights.url.replace('https:', 'http:'),
    weights.url.replace(/resolve\/[^/]+/, 'resolve/main'),
    weights.url.replace('.safetensors', '.bin'),
  ]) {
    assert.throws(() => verifiedWeights({ ...weights, url }, 'unused'), /Invalid image model pin/);
  }
});

test('move only explicit, unscoped picture exclusions out of positive conditioning', () => {
  assert.deepEqual(splitImageExclusions('A yellow umbrella on a blue bench. No people, no text'),{
    text:'A yellow umbrella on a blue bench',omit:['people, person, human figure','text, letters, captions'],
  });
  const scoped='Paint a sign, no text on the wall';
  assert.deepEqual(splitImageExclusions(scoped),{text:scoped,omit:[]});
  const quoted='Draw an empty box labeled "no people, no text"';
  assert.deepEqual(splitImageExclusions(quoted),{text:quoted,omit:[]});
  assert.deepEqual(splitImageExclusions('a cloud over a lake. Without cars'),{text:'a cloud over a lake',omit:['cars, vehicles']});
});
