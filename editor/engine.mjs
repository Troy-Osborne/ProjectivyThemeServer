export const VERSION = 'studio-frame/1';
export const fields = ['horizontal', 'vertical', 'diagonal', 'radial', 'edge'];
export const envelopes = ['pulse', 'band', 'reveal'];
export const mappings = ['recolour', 'gradient', 'highlight', 'bevel', 'glow', 'outline'];
export const roles = ['accent', 'secondary', 'light'];
export const easings = ['linear', 'smooth', 'in-out'];
export const targets = {
  recolour: 'interior', gradient: 'interior', highlight: 'interior',
  bevel: 'interior', glow: 'exterior', outline: 'exterior',
};
export const MAX_LAYERS = 6;
export const presets = {
  draft: {size: 128, fps: 10, seconds: 1},
  standard: {size: 256, fps: 15, seconds: 1},
  detail: {size: 384, fps: 20, seconds: 1},
};
const clamp = value => Math.min(1, Math.max(0, value));
export const linear = value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
export const encoded = value => value <= .0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - .055;
const byte = value => Math.round(clamp(encoded(value)) * 255);
export const isColour = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
export const rgb = hex => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
export const hex = values => '#' + values.map(v => Math.round(clamp(v) * 255).toString(16).padStart(2, '0')).join('');
const lookup = Array.from({length: 256}, (_, i) => linear(i / 255));
export const defaultPalette = {accent: '#64e3c0', secondary: '#8796ff', light: '#ffffff', protected: []};

export function shape(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    throw Error('Unexpected or missing recipe/project fields');
  }
}
export function number(value, min, max, name, integer = false) {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw Error(`${name} must be ${integer ? 'an integer' : 'a number'} from ${min} to ${max}`);
  }
  return value;
}
export function oneOf(value, options, name) {
  if (!options.includes(value)) throw Error(`Unknown ${name}`);
  return value;
}
export function layer(mapping = 'highlight', options = {}) {
  return {
    mapping, target: targets[mapping], field: 'horizontal', envelope: 'band', role: 'accent',
    easing: 'smooth', enabled: true, gain: .55, width: .25, radius: .035,
    start: 0, peak: .5, end: 1, ...options,
  };
}
export function defaultRecipe() {
  return {
    schema: 1, composition: 'parallel', palette: structuredClone(defaultPalette),
    layers: [layer(), layer('outline', {field: 'radial', envelope: 'pulse', role: 'secondary', gain: .42})],
  };
}
export function validateRecipe(recipe) {
  shape(recipe, ['schema', 'composition', 'palette', 'layers']);
  oneOf(recipe.schema, [1], 'recipe schema');
  oneOf(recipe.composition, ['parallel', 'sequential'], 'composition');
  shape(recipe.palette, [...roles, 'protected']);
  if (!roles.every(role => isColour(recipe.palette[role])) ||
      !Array.isArray(recipe.palette.protected) || recipe.palette.protected.length > 4 ||
      !recipe.palette.protected.every(isColour)) throw Error('Invalid palette or protected colours');
  if (!Array.isArray(recipe.layers) || recipe.layers.length > MAX_LAYERS) throw Error('Use at most six layers');
  for (const step of recipe.layers) {
    shape(step, Object.keys(layer()));
    oneOf(step.mapping, mappings, 'mapping');
    oneOf(step.target, [targets[step.mapping]], 'layer target');
    oneOf(step.field, fields, 'field');
    oneOf(step.envelope, envelopes, 'envelope');
    oneOf(step.role, roles, 'colour role');
    oneOf(step.easing, easings, 'easing');
    oneOf(step.enabled, [true, false], 'enabled setting');
    number(step.gain, 0, .85, 'Gain');
    number(step.width, .05, 1, 'Band width');
    number(step.radius, .005, .08, 'Radius');
    number(step.start, 0, .98, 'Start');
    number(step.end, step.start + .019999, 1, 'End');
    number(step.peak, step.start + .009999, step.end - .009999, 'Peak');
  }
  return recipe;
}
export function settings(value) {
  shape(value, ['size', 'fps', 'seconds']);
  number(value.size, 64, 384, 'Size', true);
  number(value.fps, 6, 24, 'FPS', true);
  number(value.seconds, .5, 2, 'Duration');
  return value;
}
export function timing(value) {
  settings(value);
  const count = Math.round(value.fps * value.seconds);
  return {count, delay: [1, value.fps], duration: count / value.fps};
}
const within = (x, y, w, h) => x >= 0 && x < w && y >= 0 && y < h;
function distance(mask, size, site) {
  const d = Float32Array.from(mask, value => value === site ? 0 : 2 * size);
  const diagonals = Math.SQRT2;
  for (const sign of [1, -1]) {
    for (let y = sign === 1 ? 0 : size - 1; y >= 0 && y < size; y += sign) {
      for (let x = sign === 1 ? 0 : size - 1; x >= 0 && x < size; x += sign) {
        const i = y * size + x;
        if (within(x - sign, y, size, size)) d[i] = Math.min(d[i], d[i - sign] + 1);
        if (within(x, y - sign, size, size)) d[i] = Math.min(d[i], d[i - sign * size] + 1);
        if (within(x - sign, y - sign, size, size)) d[i] = Math.min(d[i], d[i - sign * (size + 1)] + diagonals);
        if (within(x + sign, y - sign, size, size)) d[i] = Math.min(d[i], d[i - sign * (size - 1)] + diagonals);
      }
    }
  }
  return d;
}
export function prepare(rgba, size) {
  number(size, 1, 384, 'Raster size', true);
  if (!(rgba instanceof Uint8ClampedArray) || rgba.length !== size * size * 4) throw Error('Invalid raster');
  let left = size, right = -1, top = size, bottom = -1;
  const mask = new Uint8Array(size * size);
  let covered = 0, weight = 0;
  const bins = new Map();
  for (let i = 0; i < mask.length; i++) {
    const pos = i * 4;
    const alpha = rgba[pos + 3] / 255;
    if (alpha === 0) continue;
    const x = i % size, y = Math.floor(i / size);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    weight += alpha;
    const key = ((rgba[pos] >> 5) << 6) | ((rgba[pos + 1] >> 5) << 3) | (rgba[pos + 2] >> 5);
    const bin = bins.get(key) ?? [0, 0, 0, 0];
    for (let channel = 0; channel < 3; channel++) bin[channel] += alpha * lookup[rgba[pos + channel]];
    bin[3] += alpha;
    bins.set(key, bin);
    if (alpha >= .5) { mask[i] = 1; covered++; }
  }
  if (right === -1) {
    return {rgba, size, bounds: null, sdf: null, observation: {quality: 'empty', colours: []}};
  }
  const bounds = {left, top, right, bottom};
  const width = right - left + 1, height = bottom - top + 1;
  const colours = [...bins.values()].sort((a, b) => b[3] - a[3]).slice(0, 5).map(b => ({
    colour: hex(b.slice(0, 3).map(v => encoded(v / b[3]))),
    fraction: b[3] / weight,
    lightness: Math.cbrt((.2126 * b[0] + .7152 * b[1] + .0722 * b[2]) / b[3]),
  }));
  let sdf = null;
  if (covered > 0 && covered < mask.length) {
    const outside = distance(mask, size, 1), inside = distance(mask, size, 0);
    sdf = outside.map((d, i) => mask[i] ? .5 - inside[i] : d - .5);
  }
  const observation = {
    bounds, colours, aspect: width / height, opacity: weight / mask.length,
    density: weight / (width * height), geometry: sdf ? 'alpha boundary at 0.5' : 'no resolved alpha boundary',
    quality: covered === 0 ? 'low alpha' : weight / (width * height) > .98 ? 'opaque rectangle; segmentation uncertain' : 'alpha coverage',
  };
  return {rgba, size, bounds, sdf, observation};
}

function fieldValue(field, u, v, distanceValue, radius) {
  switch (field) {
    case 'horizontal': return clamp(u);
    case 'vertical': return clamp(v);
    case 'diagonal': return clamp((u + v) / 2);
    case 'radial': return clamp(Math.hypot(u - .5, v - .5) * Math.SQRT2);
    case 'edge': return distanceValue === null ? 0 : 1 - clamp(Math.abs(distanceValue) / radius);
  }
}
function ease(t, kind) {
  if (kind === 'smooth') return t * t * (3 - 2 * t);
  if (kind === 'in-out') return .5 - .5 * Math.cos(t * Math.PI);
  return t;
}
function compile(recipe, t, size) {
  const active = recipe.layers.filter(step => step.enabled);
  const colours = Object.fromEntries(roles.map(role => [role, rgb(recipe.palette[role]).map(v => lookup[v])]));
  return active.flatMap((step, index) => {
    const local = recipe.composition === 'sequential' ? t * active.length - index : t;
    if (local <= step.start || local >= step.end || step.gain === 0) return [];
    const rise = local <= step.peak;
    const position = (local - step.start) / (step.end - step.start);
    const ramp = rise ? (local - step.start) / (step.peak - step.start) : (step.end - local) / (step.end - step.peak);
    return [{
      ...step, gain: step.gain * ease(clamp(ramp), step.easing),
      phase: ease(position, step.easing), colour: colours[step.role], secondary: colours.secondary,
      radiusPx: step.radius * size,
    }];
  });
}

// RGB is mixed in linear light. Interior layers leave every input alpha byte intact.
// Exterior layers operate on zero-alpha pixels only, with their own separate alpha.
export function frame(raster, recipe, t) {
  number(t, 0, 1, 'Time');
  const {rgba, size, bounds, sdf} = raster;
  const steps = bounds && t !== 0 && t !== 1 ? compile(recipe, t, size) : [];
  if (!steps.length) return rgba;
  const result = new Uint8ClampedArray(rgba);
  const {left, top, right, bottom} = bounds;
  const protectedColours = recipe.palette.protected.map(rgb);
  const margin = Math.ceil(size * .08);
  for (let y = Math.max(0, top - margin); y <= Math.min(size - 1, bottom + margin); y++) {
    for (let x = Math.max(0, left - margin); x <= Math.min(size - 1, right + margin); x++) {
      const i = y * size + x, p = i * 4;
      const coreAlpha = rgba[p + 3];
      if (coreAlpha && protectedColours.some(c => c.every((v, k) => Math.abs(v - rgba[p + k]) <= 4))) continue;
      let r = lookup[rgba[p]], g = lookup[rgba[p + 1]], b = lookup[rgba[p + 2]], alpha = coreAlpha / 255;
      const d = sdf ? sdf[i] : null;
      for (const step of steps) {
        const interior = step.target === 'interior';
        if (interior !== (coreAlpha > 0) || (!interior && (d === null || d > step.radiusPx))) continue;
        const u = (x - left) / Math.max(1, right - left);
        const v = (y - top) / Math.max(1, bottom - top);
        const f = fieldValue(step.field, u, v, d, step.radiusPx);
        let amount = step.gain;
        if (step.envelope === 'band') amount *= clamp(1 - Math.abs(f - step.phase) / step.width);
        if (step.envelope === 'reveal') amount *= clamp((step.phase - f) / step.width);
        if (step.mapping === 'highlight') amount *= .35 + .65 * f;
        if (step.mapping === 'bevel') {
          if (!sdf || Math.abs(d) > step.radiusPx || y === 0 || y === size - 1) continue;
          amount *= clamp(.5 + (sdf[i + size] - sdf[i - size]) / 4) * (1 - clamp(Math.abs(d) / step.radiusPx));
        }
        if (step.mapping === 'glow') amount *= (1 - clamp(d / step.radiusPx)) ** 2;
        const [cr, cg, cb] = step.colour;
        if (interior) {
          const shade = step.mapping === 'gradient' ? f : 0;
          r += amount * (cr + (step.secondary[0] - cr) * shade - r);
          g += amount * (cg + (step.secondary[1] - cg) * shade - g);
          b += amount * (cb + (step.secondary[2] - cb) * shade - b);
        } else if (amount > 0) {
          const next = amount + alpha * (1 - amount);
          const blend = amount / next;
          r += blend * (cr - r); g += blend * (cg - g); b += blend * (cb - b);
          alpha = next;
        }
      }
      if (alpha > 0) {
        result[p] = byte(r); result[p + 1] = byte(g); result[p + 2] = byte(b);
        result[p + 3] = Math.round(alpha * 255);
        if (result[p + 3] === 0) result.fill(0, p, p + 3);
      }
    }
  }
  return result;
}

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
export async function hash(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(n => n.toString(16).padStart(2, '0')).join('');
}
export function* sample(seed, budget, palette = defaultPalette) {
  number(seed, 0, 0xffffffff, 'Seed', true);
  number(budget, 1, 24, 'Budget', true);
  let state = seed;
  const next = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const choose = options => options[Math.floor(next() * options.length)];
  const seen = new Set();
  for (let draws = 0; seen.size < budget && draws < budget * 8; draws++) {
    const count = choose([1, 2, 3]);
    const recipe = validateRecipe({
      schema: 1, composition: choose(['sequential', 'parallel']), palette: structuredClone(palette),
      layers: Array.from({length: count}, () => layer(choose(mappings), {
        field: choose(fields), envelope: choose(envelopes), role: choose(roles),
        easing: choose(easings), gain: choose([.35, .5, .65]), width: choose([.18, .28, .4]),
      })),
    });
    const key = canonical(recipe);
    if (seen.has(key)) continue;
    seen.add(key);
    yield recipe;
  }
}
