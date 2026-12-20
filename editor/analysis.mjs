import {canonical, encoded, frame, hash, hex, linear, number, oneOf, rgb} from './engine.mjs';
import {pause} from './media.mjs';

const relations = {
  analogous: [-30, 30], complementary: [180, 0], 'split-complementary': [150, 210],
  triadic: [120, 240], monochromatic: [0, 0],
};
export const paletteRelations = Object.keys(relations);
const modulo = (v, n) => ((v % n) + n) % n;
const finiteGamut = values => values.every(value => value >= 0 && value <= 1);

export function lab(colour) {
  const [r, g, b] = rgb(colour).map(v => linear(v / 255));
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return [
    .2104542553 * l + .7936177850 * m - .0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + .4505937099 * s,
    .0259040371 * l + .7827717662 * m - .8086757660 * s,
  ];
}
function labRGB(l, c, hue) {
  const a = c * Math.cos(hue), b = c * Math.sin(hue);
  const x = (l + .3963377774 * a + .2158037573 * b) ** 3;
  const y = (l - .1055613458 * a - .0638541728 * b) ** 3;
  const z = (l - .0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    4.0767416621 * x - 3.3077115913 * y + .2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - .3413193965 * z,
    -.0041960863 * x - .7034186147 * y + 1.7076147010 * z,
  ];
}
function mapped(l, c, hue) {
  if (finiteGamut(labRGB(l, c, hue))) return {colour: hex(labRGB(l, c, hue).map(encoded)), mapped: false};
  let lower = 0, upper = c;
  for (let i = 0; i < 18; i++) {
    const mid = (lower + upper) / 2;
    if (finiteGamut(labRGB(l, mid, hue))) lower = mid;
    else upper = mid;
  }
  return {colour: hex(labRGB(l, lower, hue).map(encoded)), mapped: true};
}
function hsl(colour) {
  const [r, g, b] = rgb(colour).map(v => v / 255);
  const high = Math.max(r, g, b), low = Math.min(r, g, b), delta = high - low;
  const light = (high + low) / 2;
  if (delta === 0) return [175, 0, light];
  const segment = r === high ? (g - b) / delta : g === high ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return [modulo(segment * 60, 360), delta / (1 - Math.abs(2 * light - 1)), light];
}
function hueRGB(h, s, l) {
  const k = n => modulo(n + h / 30, 12);
  return [0, 8, 4].map(n => l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
}
const luminance = colour => rgb(colour).map(v => linear(v / 255)).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
export function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + .05) / (values[1] + .05);
}

export function paletteOptions(base, relation, background) {
  oneOf(relation, paletteRelations, 'palette relationship');
  const [l, a, b] = lab(base);
  const chroma = Math.hypot(a, b);
  const hue = chroma < .015 ? 175 : Math.atan2(b, a) * 180 / Math.PI;
  const [h, s, light] = hsl(base);
  const neutral = chroma < .015;
  return ['OKLCH', 'HSL'].map(space => {
    const swatches = relations[relation].map((offset, i) => {
      const shift = relation === 'monochromatic' ? [-.14, .14][i] : 0;
      const clamp = value => Math.max(.18, Math.min(.86, value + shift));
      if (space === 'OKLCH') return mapped(clamp(l), Math.max(.065, chroma), (hue + offset) * Math.PI / 180);
      return {colour: hex(hueRGB(h + offset, Math.max(.35, s), clamp(light))), mapped: false};
    });
    return {space, neutral, swatches, contrasts: swatches.map(v => contrast(v.colour, background))};
  });
}

export const featurePrimitives = {
  aspectBalance: {units: 'px/px', normalization: 'min(aspect, 1/aspect)'},
  density: {units: 'alpha-weighted px / bbox px', normalization: 'area ratio'},
  opacity: {units: 'alpha-weighted px / raster px', normalization: 'area ratio'},
  lightness: {units: 'linear relative luminance', normalization: 'cube root of leading bin luminance'},
  dominance: {units: 'alpha-weight', normalization: 'leading bin / total weight'},
};
export const featureOps = ['min', 'max', 'product', 'difference', 'complement', 'ratio'];
export function feature(expression, observations) {
  let nodes = 0;
  function evaluate(node, depth) {
    if (++nodes > 15 || depth > 4) throw Error('Feature expression exceeds node or depth limit');
    if (typeof node === 'string') {
      if (!Object.hasOwn(featurePrimitives, node)) throw Error('Unknown feature primitive');
      return observations[node] == null ? null : number(observations[node], 0, 1, node);
    }
    if (!Array.isArray(node)) throw Error('Feature node must be a primitive or operation array');
    const [op, left, right] = node;
    oneOf(op, featureOps, 'feature operation');
    if (node.length !== (op === 'complement' ? 2 : 3)) throw Error('Invalid feature arity');
    const a = evaluate(left, depth + 1);
    if (op === 'complement') return a === null ? null : 1 - a;
    const b = evaluate(right, depth + 1);
    if (a === null || b === null) return null;
    switch (op) {
      case 'min': return Math.min(a, b);
      case 'max': return Math.max(a, b);
      case 'product': return a * b;
      case 'difference': return Math.abs(a - b);
      case 'ratio': return a + b >= .02 ? a / (a + b) : null;
    }
  }
  return evaluate(expression, 1);
}
export function primitives(observation) {
  const colour = observation.colours[0];
  return {
    aspectBalance: observation.aspect ? Math.min(observation.aspect, 1 / observation.aspect) : null,
    density: observation.density ?? null, opacity: observation.opacity ?? null,
    lightness: colour?.lightness ?? null, dominance: colour?.fraction ?? null,
  };
}
export function* expressions() {
  const fields = Object.keys(featurePrimitives);
  for (const left of fields) yield ['complement', left];
  for (const [i, left] of fields.entries()) for (const right of fields.slice(i + 1)) {
    for (const op of featureOps.filter(v => v !== 'complement')) yield [op, left, right];
  }
}
export function featureReport(observations, transfer = []) {
  const buckets = new Map();
  const rows = [...expressions()].map(expression => {
    const values = observations.map(o => feature(expression, primitives(o)));
    const future = transfer.map(o => feature(expression, primitives(o)));
    const signature = canonical(values.map(v => v === null ? null : Math.round(v * 1e6)));
    const record = {version: 1, expression, values, future, constant: new Set(values).size <= 1,
      quality: observations.map(o => o.quality), applicability: values.map(v => v !== null)};
    const group = buckets.get(signature) ?? [];
    group.push(record);
    buckets.set(signature, group);
    return record;
  });
  return {rows, groups: [...buckets.values()].filter(group => group.length > 1)};
}

export const SAMPLE_SIZE = 64;
export const SAMPLE_TIMES = [0, .25, .5, .75, 1];
export async function measureCandidate(raster, recipe, signal) {
  const started = performance.now();
  const type = new Uint8Array(raster.rgba.length * SAMPLE_TIMES.length);
  let changedFraction = 0, exteriorFraction = 0, maxDelta = 0;
  const failures = new Set();
  for (const [index, time] of SAMPLE_TIMES.entries()) {
    signal?.throwIfAborted();
    const pixels = frame(raster, recipe, time);
    type.set(pixels, index * pixels.length);
    let changed = 0, exterior = 0, visible = false;
    for (let i = 0; i < pixels.length; i += 4) {
      let delta = 0;
      for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(raster.rgba[i + c] - pixels[i + c]));
      if (delta) changed++;
      maxDelta = Math.max(maxDelta, delta);
      if (raster.rgba[i + 3] && pixels[i + 3] !== raster.rgba[i + 3]) failures.add('logo alpha changed');
      if (!raster.rgba[i + 3] && pixels[i + 3]) exterior++;
      visible ||= pixels[i + 3] > 0;
    }
    if (!visible) failures.add('no visible pixels');
    if ((time === 0 || time === 1) && changed > 0) failures.add('rest differs from original');
    changedFraction = Math.max(changedFraction, changed / (pixels.length / 4));
    exteriorFraction = Math.max(exteriorFraction, exterior / (pixels.length / 4));
    await pause();
  }
  return {
    recipe: await hash(canonical(recipe)), render: await hash(type), failures: [...failures],
    measures: {sampleMs: performance.now() - started, changedFraction, exteriorFraction, maxDelta, rawBytes: type.length},
  };
}
