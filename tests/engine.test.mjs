import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonical, defaultRecipe, frame, hash, layer, prepare, sample, timing, validateRecipe,
} from '../editor/engine.mjs';
import {feature, featureReport, paletteOptions} from '../editor/analysis.mjs';
import {exportEstimate, inspectImage, MAX_EXPORT} from '../editor/media.mjs';
import {newProject, openProject, projectFile, validateProject} from '../editor/project.mjs';

function rings() {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  for (let y = 14; y < 49; y++) for (let x = 8; x < 56; x++) {
    const d = Math.hypot(x - 26, y - 32);
    if ((d >= 9 && d < 18) || (x > 45 && y < 25)) {
      data.set([180, 65, 120, x === 46 ? 120 : 255], (y * 64 + x) * 4);
    }
  }
  return prepare(data, 64);
}

test('recipe shape, arity, units, nonfinite values, wrong targets and depth', () => {
  assert.throws(() => JSON.parse('{"schema":NaN}'));
  for (const mutate of [
    r => { r.schema = 2; },
    r => { r.layers = Array.from({length: 7}, () => layer()); },
    r => { r.layers[0].gain = Infinity; },
    r => { r.layers[0].gain = '0.5'; },
    r => { r.layers[0].field = ['field', ['nested']]; },
    r => { r.layers[0].role = 'url(https://example.invalid)'; },
    r => { r.layers[0].target = 'exterior'; },
    r => { r.layers[0].peak = r.layers[0].end; },
    r => { r.layers[0].enabled = 1; },
    r => { delete r.layers[0].width; },
    r => { r.palette.unknown = '#ffffff'; },
  ]) {
    const recipe = defaultRecipe();
    mutate(recipe);
    assert.throws(() => validateRecipe(recipe));
  }
});

test('seeded structural identity uses canonical keys and honours the budget', async () => {
  const a = [...sample(419, 24)], b = [...sample(419, 24)], c = [...sample(420, 24)];
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.equal(new Set(a.map(canonical)).size, 24);
  const r = a[0];
  const reordered = {layers: r.layers, palette: r.palette, schema: r.schema, composition: r.composition};
  assert.equal(await hash(canonical(r)), await hash(canonical(reordered)));
  assert.throws(() => [...sample(0, 25)]);
});

test('rest closes visibly and every sampled logo pixel retains alpha', () => {
  const raster = rings();
  for (const recipe of [...sample(251, 24), defaultRecipe()]) {
    assert.equal(frame(raster, recipe, 0), raster.rgba);
    assert.equal(frame(raster, recipe, 1), raster.rgba);
    for (const t of [.03, .22, .5, .77, .94]) {
      const rgba = frame(raster, recipe, t);
      for (let i = 3; i < rgba.length; i += 4) {
        if (raster.rgba[i]) assert.equal(rgba[i], raster.rgba[i]);
      }
    }
  }
  const blank = new Uint8ClampedArray(raster.rgba.length);
  // A destructive visibility pulse would pass endpoint equality while erasing both rest frames.
  const visibilityPulse = t => t === 0 || t === 1 ? blank : raster.rgba;
  assert.deepEqual(visibilityPulse(0), visibilityPulse(1));
  assert.ok(!visibilityPulse(0).some(Boolean));
  assert.notDeepEqual(visibilityPulse(0), raster.rgba);
});

test('interior-only recipes and protected brand colours preserve coverage and pixels respectively', () => {
  const raster = rings();
  const recipe = defaultRecipe();
  recipe.layers = [layer('recolour', {envelope: 'pulse'})];
  const tinted = frame(raster, recipe, .5);
  assert.notDeepEqual(tinted, raster.rgba);
  for (let i = 3; i < tinted.length; i += 4) assert.equal(tinted[i], raster.rgba[i]);
  recipe.palette.protected.push('#b44178');
  assert.deepEqual(frame(raster, recipe, .5), raster.rgba);
});

test('feature expressions validate raw units through the primitive registry, bound depth and preserve missing', () => {
  const values = {density: .5, opacity: .2};
  assert.equal(feature(['difference', 'density', 'opacity'], values), .3);
  assert.equal(feature(['min', 'density', 'lightness'], values), null);
  assert.equal(feature(['ratio', 'density', 'opacity'], {density: .003, opacity: .002}), null);
  assert.throws(() => feature(['max', 'density'], values));
  assert.throws(() => feature(['product', 'unscaledArea', 'opacity'], values));
  assert.throws(() => feature(['complement', ['complement', ['complement', ['complement', 'opacity']]]], values));
  assert.throws(() => feature(['max', 'density', 'opacity'], {density: NaN, opacity: .1}));
  const report = featureReport([rings().observation], [prepare(new Uint8ClampedArray(4), 1).observation]);
  assert.equal(report.rows.length, 55);
  assert.ok(report.rows.every(row => row.future[0] === null));
});

test('both palette models produce bounded swatches and contrast for every supported relationship', () => {
  for (const group of ['analogous', 'complementary', 'split-complementary', 'triadic', 'monochromatic']) {
    for (const result of paletteOptions('#f90212', group, '#191e20')) {
      assert.equal(result.swatches.length, 2);
      assert.ok(result.swatches.every(v => /^#[a-f0-9]{6}$/.test(v.colour)));
      assert.ok(result.contrasts.every(v => v >= 1 && v <= 21));
    }
  }
});

test('unsupported and unsafe image headers, looping timing and export quota', () => {
  const encoder = new TextEncoder();
  assert.throws(() => inspectImage(encoder.encode('<svg width="12345" />')), /SVG is rejected/);
  assert.throws(() => inspectImage(Uint8Array.from([255, 216, 255, 192, 0, 11, 8, 255, 255, 255, 255, 1, 1, 0, 0, 255, 217])), /12-megapixel/);
  assert.throws(() => inspectImage(new Uint8Array(8 * 1024 ** 2 + 1)), /8 MiB/);
  assert.deepEqual(timing({size: 256, fps: 15, seconds: 1}), {count: 15, delay: [1, 15], duration: 1});
  assert.ok(exportEstimate(10, {size: 256, fps: 15, seconds: 1}).worst < MAX_EXPORT);
  assert.ok(exportEstimate(24, {size: 384, fps: 24, seconds: 2}).worst > MAX_EXPORT);
});

test('project round-trip, header corruption, metadata injection and abort', async () => {
  const project = newProject();
  const data = projectFile(project, new Map());
  assert.deepEqual((await openProject(data)).project, project);
  await assert.rejects(openProject(new Blob([data, 'x'])), /length mismatch/);
  await assert.rejects(openProject(new Blob(['Projectivy but not the magic header'])), /signature/);
  await assert.rejects(openProject(data, AbortSignal.abort()), {name: 'AbortError'});
  project.overrides['f'.repeat(64)] = defaultRecipe();
  assert.throws(() => validateProject(project), /missing asset/);
});
