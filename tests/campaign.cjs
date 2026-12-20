const {chromium} = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');

const folder = path.resolve(process.argv[2]);
const names = [
  'offset-ellipses.png', 'angled-slit.png', 'stacked-tabs.png', 'pinwheel.png',
  'split-arches.png', 'broken-chevron.png', 'trailing-dots.jpg', 'crescent-notches.png',
  'skew-squares.webp', 'translucent-steps.png',
];

async function campaign(inputs) {
  const {defaultRecipe, layer, prepare, sample} = await import('/engine.mjs');
  const {encodeRaster, fit, openImage} = await import('/media.mjs');
  const {feature, featureReport, measureCandidate, primitives, SAMPLE_SIZE, SAMPLE_TIMES} = await import('/analysis.mjs');
  const config = {size: SAMPLE_SIZE, fps: 6, seconds: .5};
  const make = layers => ({...defaultRecipe(), layers});
  const policies = {
    static: Array.from({length: 12}, () => make([])),
    authored: ['highlight', 'outline', 'recolour', 'bevel'].flatMap(mapping =>
      [.3, .5, .7].map(gain => make([layer(mapping, {
        envelope: mapping === 'highlight' ? 'band' : 'pulse', gain,
        field: mapping === 'outline' || mapping === 'bevel' ? 'edge' : 'diagonal',
      })]))),
    generated: [...sample(41, 12)],
  };
  const rasters = {};
  for (const [name, bytes] of inputs) {
    const {bitmap} = await openImage(new Blob([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))]));
    rasters[name] = fit(bitmap, SAMPLE_SIZE);
    bitmap.close();
  }
  const synthetic = predicate => {
    const size = SAMPLE_SIZE, data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const alpha = predicate(x, y);
      if (alpha) data.set([115, 77, 162, alpha], (y * size + x) * 4);
    }
    return prepare(data, size);
  };
  rasters.empty = synthetic(() => 0);
  rasters['low-alpha-mark'] = synthetic((x, y) => x > 14 && x < 48 && Math.abs(y - x) < 7 ? 30 : 0);

  const rows = [];
  const aggregates = {};
  for (const [policy, candidates] of Object.entries(policies)) {
    const seen = new Map(), uniqueAcrossAssets = Array.from(candidates, () => []);
    const aggregate = {slots: 0, admissible: 0, rejectionReasons: {}, scanlineBytes: 0,
      encodedMediaBytes: 0, samplingMs: 0, encodingMs: 0, meanExteriorFraction: 0,
      meanChangedFraction: 0, sampledCollisions: 0};
    for (const [name, raster] of Object.entries(rasters)) {
      for (const [slot, recipe] of candidates.entries()) {
        const observation = await measureCandidate(raster, recipe);
        const key = `${name}/${observation.render}`;
        const witness = seen.get(key) ?? null;
        if (!witness) seen.set(key, {slot, recipe: observation.recipe});
        uniqueAcrossAssets[slot].push(observation.render);
        const before = performance.now();
        const {animation, fallback} = await encodeRaster(raster, recipe, config);
        const encodeMs = performance.now() - before;
        aggregate.slots++;
        aggregate.admissible += Number(!observation.failures.length);
        for (const failure of observation.failures) {
          aggregate.rejectionReasons[failure] = (aggregate.rejectionReasons[failure] ?? 0) + 1;
        }
        aggregate.scanlineBytes += config.size * (config.size * 4 + 1) * 4;
        aggregate.encodedMediaBytes += animation.size + fallback.size;
        aggregate.samplingMs += observation.measures.sampleMs;
        aggregate.encodingMs += encodeMs;
        aggregate.meanExteriorFraction += observation.measures.exteriorFraction;
        aggregate.meanChangedFraction += observation.measures.changedFraction;
        aggregate.sampledCollisions += Number(Boolean(witness));
        rows.push({policy, name, slot, ...observation, witness, encoded: animation.size + fallback.size, encodeMs});
      }
    }
    aggregate.distinctCorpusSignatures = new Set(uniqueAcrossAssets.map(values => values.join('/'))).size;
    aggregate.meanExteriorFraction /= aggregate.slots;
    aggregate.meanChangedFraction /= aggregate.slots;
    aggregates[policy] = aggregate;
  }

  const ink = value => value ? 255 : 0;
  const calibration = [
    synthetic((x, y) => ink(x > 21 && x < 38 && y > 22 && y < 37)),
    synthetic((x, y) => ink(x > 9 && x < 54 && y > 9 && y < 53)),
    synthetic((x, y) => ink((x >= 12 && x <= 48 && y >= 11 && y <= 49) && (x < 17 || x > 43 || y < 16 || y > 44))),
    synthetic((x, y) => ink((x - 30) ** 2 + (y - 30) ** 2 < 140)),
    synthetic((x, y) => ink(x > 6 && x < 56 && (y === 18 || y === 32 || y === 47))),
    synthetic((x, y) => ink(x % 11 === 6 && y % 11 === 6)),
  ];
  const labelRecipe = make([layer('outline', {envelope: 'pulse', radius: .045, gain: .6})]);
  async function label(rasters) {
    const result = [];
    for (const raster of rasters) {
      const outcome = await measureCandidate(raster, labelRecipe);
      result.push({observation: raster.observation, label: outcome.measures.exteriorFraction >= .03});
    }
    return result;
  }
  const train = await label(calibration), holdout = await label(Object.values(rasters));
  const calibrationReport = featureReport(train.map(row => row.observation), holdout.map(row => row.observation));
  const get = (row, expression) => feature(expression, primitives(row.observation));
  function classify(rows, model) {
    const counts = {tp: 0, tn: 0, fp: 0, fn: 0, missing: 0};
    for (const row of rows) {
      const value = get(row, model.expression);
      const predicted = value !== null && (model.above ? value > model.threshold : value <= model.threshold);
      counts.missing += Number(value === null);
      counts[predicted ? row.label ? 'tp' : 'fp' : row.label ? 'fn' : 'tn']++;
    }
    return {...counts, accuracy: (counts.tp + counts.tn) / rows.length};
  }
  function fitModel(expressions) {
    let best;
    for (const expression of expressions) {
      const values = [...new Set(train.map(row => get(row, expression)).filter(v => v !== null))].sort((a, b) => a - b);
      for (const threshold of [-.001, ...values]) for (const above of [true, false]) {
        const model = {expression, threshold, above};
        const training = classify(train, model);
        if (!best || training.accuracy > best.train.accuracy) best = {model, train: training};
      }
    }
    return {...best, heldOut: classify(holdout, best.model)};
  }
  const simple = Object.keys(primitives(train[0].observation));
  const prospective = {
    label: 'pulse outline exterior footprint >= .03',
    simple: fitModel(simple),
    generated: fitModel([...simple, ...calibrationReport.rows.map(row => row.expression)]),
    constants: calibrationReport.rows.filter(row => row.constant).length,
    aliases: calibrationReport.groups.length,
    splits: calibrationReport.groups.filter(group =>
      new Set(group.map(row => JSON.stringify(row.future))).size > 1).map(group =>
      group.map(row => ({expression: row.expression, heldOut: row.future}))),
    heldOutLabels: Object.fromEntries(Object.keys(rasters).map((name, i) => [name, holdout[i].label])),
  };
  return {trainingRasters: train.length, families: Object.keys(rasters), times: SAMPLE_TIMES, config, aggregates, prospective, rows};
}

async function main() {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox']});
  try {
    const page = await browser.newPage();
    await page.goto(process.env.STUDIO_URL || 'http://127.0.0.1:8765');
    const inputs = await Promise.all(names.map(async name => [name, (await fs.readFile(path.join(folder, name))).toString('base64')]));
    const evaluated = await page.evaluate(campaign, inputs);
    await fs.writeFile(path.join(folder, 'experiment.json'), JSON.stringify(evaluated, null, 2) + '\n');
    const {rows, prospective, ...summary} = evaluated;
    const {splits, ...metrics} = prospective;
    console.log(JSON.stringify({...summary, prospective: {...metrics, splitCount: splits.length}}, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
