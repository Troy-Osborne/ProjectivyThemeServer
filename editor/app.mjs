import {
  canonical, defaultRecipe, easings, envelopes, fields, frame, layer, mappings, MAX_LAYERS, presets,
  roles, sample, shape, targets, timing, validateRecipe,
} from './engine.mjs';
import {
  exportBatch, exportEstimate, fit, MAX_ASSETS, MAX_PROJECT_MEDIA, openImage, rasterAsset,
} from './media.mjs';
import {checkpoint, cleanName, newProject, openProject, projectFile, recover, validateProject} from './project.mjs';
import {
  featureReport, measureCandidate, paletteOptions, paletteRelations, primitives, SAMPLE_SIZE, SAMPLE_TIMES,
} from './analysis.mjs';

const $ = id => document.getElementById(id);
const elements = (tag, text, attributes = {}) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  return el;
};
const option = (value, label = value) => elements('option', label, {value});
const pretty = name => name[0].toUpperCase() + name.slice(1).replaceAll('-', ' ');
const mib = bytes => (bytes / 1024 ** 2).toFixed(1);
let project = newProject(), originals = new Map();
let chosen = new Set(), activeId = null, scope = 'shared';
let past = [], future = [], job = null;
let t = 0, playing = false, started = 0, lastPaint = 0, transient = null;
let lastGrid = '', paintEpoch = 0, sampleReceipt = null;
const cards = new Map(), rasters = new Map(), pending = new Map();
let rasterQueue = Promise.resolve();

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function safe(callback) {
  return async event => {
    try {
      await callback(event);
    } catch (error) {
      status(error.name === 'AbortError' ? 'Job cancelled.' : error.message, error.name !== 'AbortError');
    }
  };
}
function on(id, event, callback) {
  $(id).addEventListener(event, safe(callback));
}
function recipe() {
  return scope === 'individual' && activeId ? project.overrides[activeId] ?? project.shared : project.shared;
}
function clearSuggestions() {
  transient = null;
  $('swatches').replaceChildren();
  $('candidates').replaceChildren();
  $('candidate-receipt').hidden = true;
  sampleReceipt = null;
}
function ready() {
  if (job) throw Error('Finish or cancel the current job first');
}
function commit(next, preserveSuggestions = false) {
  ready();
  validateProject(next);
  past.push(project);
  if (past.length > 40) past.shift();
  future = [];
  project = next;
  if (!preserveSuggestions) clearSuggestions();
  refresh();
}
function editRecipe(change, preserveSuggestions = false) {
  const next = structuredClone(project), updated = structuredClone(recipe());
  change(updated);
  validateRecipe(updated);
  if (scope === 'individual' && activeId) next.overrides[activeId] = updated;
  else next.shared = updated;
  commit(next, preserveSuggestions);
}
function captureRecipe(updated, comparison) {
  const next = structuredClone(project);
  if (scope === 'individual' && activeId) next.overrides[activeId] = structuredClone(updated);
  else next.shared = structuredClone(updated);
  next.comparisons = [...next.comparisons, comparison].slice(-80);
  transient = null;
  commit(next, true);
}
function currentAssets() {
  return project.assets.filter(asset => chosen.has(asset.id)).map(asset => originals.get(asset.id));
}
function gridSize() {
  return $('quality').value === '128' ? 128 : 64;
}
function inspectSize() {
  return $('quality').value === 'exact' ? project.output.size : Math.max(128, gridSize());
}
function byId(id) {
  return project.assets.find(a => a.id === id);
}
function ensureActive() {
  const ids = new Set(project.assets.map(a => a.id));
  chosen = new Set([...chosen].filter(id => ids.has(id)));
  if (!ids.has(activeId)) {
    activeId = chosen.values().next().value ?? project.assets[0]?.id ?? null;
  }
  if (!activeId) scope = 'shared';
}
function blank(canvas) {
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
}
function draw(canvas, pixels, size) {
  if (canvas.width !== size) canvas.width = canvas.height = size;
  canvas.getContext('2d').putImageData(new ImageData(pixels, size, size), 0, 0);
}
function cachedRaster(id, size) {
  const key = `${id}/${size}`;
  if (rasters.has(key)) return Promise.resolve(rasters.get(key));
  if (pending.has(key)) return pending.get(key);
  const asset = originals.get(id);
  const work = rasterQueue.then(() => rasterAsset(asset, size)).then(raster => {
    rasters.set(key, raster);
    // Keep small previews for one full collection and retain only two large inspection rasters.
    const group = [...rasters.keys()].filter(k => (Number(k.split('/')[1]) > 128) === (size > 128));
    if (group.length > (size > 128 ? 2 : 48)) rasters.delete(group[0]);
    return raster;
  }).finally(() => pending.delete(key));
  pending.set(key, work);
  rasterQueue = work.catch(() => {});
  return work;
}
function drawWhenReady(id, size, canvas, effect, time, epoch) {
  const key = `${id}/${size}`;
  const apply = raster => draw(canvas, effect ? frame(raster, effect, time) : raster.rgba, size);
  if (rasters.has(key)) {
    apply(rasters.get(key));
  } else {
    cachedRaster(id, size).then(raster => {
      if (epoch === paintEpoch) apply(raster);
    }).catch(error => status(error.message, true));
  }
}
function previewTime(local) {
  if ($('low-motion').checked) return 0;
  if ($('quality').value !== 'exact' || local === 1) return local;
  const {count} = timing(project.output);
  return Math.floor((local + 1e-10) * count) / count;
}
function repaint() {
  const epoch = ++paintEpoch;
  const sim = $('simulate').checked, preview = previewTime(t);
  for (const asset of project.assets) {
    const card = cards.get(asset.id);
    const output = $('grid-view').value === 'output' && chosen.has(asset.id) && (!sim || activeId === asset.id);
    card.tile.classList.toggle('active', asset.id === activeId);
    card.tile.classList.toggle('focused', sim && asset.id === activeId);
    const time = output ? preview : 0;
    // An unselected or unfocused tile displays its immutable first frame.
    if (card.time !== time || card.recipe !== (project.overrides[asset.id] ?? project.shared) ||
        card.size !== gridSize() || !card.painted) {
      card.time = time;
      card.recipe = project.overrides[asset.id] ?? project.shared;
      card.size = gridSize();
      card.painted = rasters.has(`${asset.id}/${card.size}`);
      drawWhenReady(asset.id, card.size, card.canvas, card.recipe, time, epoch);
    }
  }
  if (activeId) {
    drawWhenReady(activeId, inspectSize(), $('original'), null, 0, epoch);
    const shownRecipe = transient ?? project.overrides[activeId] ?? project.shared;
    drawWhenReady(activeId, inspectSize(), $('output'), shownRecipe, preview, epoch);
  } else {
    blank($('original')); blank($('output'));
  }
  $('scrub').value = t;
  $('time').value = `${(preview * timing(project.output).duration).toFixed(2)} s`;
}
function buildGrid() {
  const signature = project.assets.map(a => a.id).join();
  if (lastGrid === signature) return;
  lastGrid = signature;
  cards.clear();
  $('grid').replaceChildren();
  for (const asset of project.assets) {
    const tile = elements('div', null, {class: 'tile'});
    const inspect = elements('button', null, {title: asset.name, 'aria-label': `Inspect ${asset.name}`});
    const canvas = elements('canvas', null, {width: 64, height: 64, 'aria-hidden': 'true'});
    const checked = elements('input', null, {type: 'checkbox', 'aria-label': `Select ${asset.name}`});
    const label = elements('label');
    label.append(checked, elements('span', asset.name, {title: asset.name}));
    inspect.append(canvas);
    tile.append(inspect, label);
    $('grid').append(tile);
    cards.set(asset.id, {tile, checked, canvas});
    inspect.addEventListener('click', safe(() => activate(asset.id)));
    checked.addEventListener('change', () => {
      if (checked.checked) chosen.add(asset.id);
      else chosen.delete(asset.id);
      refreshSelection();
      repaint();
    });
  }
}
function refreshSelection() {
  for (const [id, card] of cards) card.checked.checked = chosen.has(id);
  $('selection-count').textContent = `${chosen.size} of ${project.assets.length} selected`;
  const estimate = exportEstimate(chosen.size, project.output);
  $('export').disabled = !chosen.size || Boolean(job);
  $('estimate').textContent = `${estimate.frames} frames per logo · ${mib(estimate.frameBytes)} MiB RGBA per frame · up to ${mib(estimate.worst)} MiB batch envelope`;
}
function selectControl(label, value, choices, edit, id) {
  const wrapper = elements('label', label);
  const select = elements('select', null, {'aria-label': id ?? label});
  for (const key of choices) select.append(option(key, pretty(key)));
  select.value = value;
  select.addEventListener('change', safe(() => edit(select.value)));
  wrapper.append(select);
  return wrapper;
}
function numericControl(label, value, min, max, edit) {
  const wrapper = elements('label', label);
  const input = elements('input', null, {type: 'number', min, max, step: '.01', value, 'aria-label': label});
  input.addEventListener('change', safe(() => {
    try { edit(input.valueAsNumber); }
    catch (error) { input.value = value; throw error; }
  }));
  wrapper.append(input);
  return wrapper;
}
function button(text, callback, label = text) {
  const node = elements('button', text, {'aria-label': label});
  node.addEventListener('click', safe(callback));
  return node;
}
const expandedLayers = new Set([0]);
function refreshRecipe() {
  const current = recipe();
  $('shared').setAttribute('aria-pressed', String(scope === 'shared'));
  $('individual').setAttribute('aria-pressed', String(scope === 'individual'));
  $('individual').disabled = !activeId;
  $('reset-override').hidden = scope !== 'individual' || !project.overrides[activeId];
  $('scope-note').textContent = scope === 'individual'
    ? project.overrides[activeId] ? `Override for ${byId(activeId).name}` : 'Inherits shared recipe until edited'
    : 'Shared recipe for all logos without overrides';
  $('composition').value = current.composition;
  $('add-layer').disabled = current.layers.length >= MAX_LAYERS;
  $('layers').replaceChildren();
  current.layers.forEach((step, i) => {
    const details = elements('details', null, {class: 'layer'});
    details.open = expandedLayers.has(i);
    const summary = elements('summary', `${i + 1}. ${pretty(step.mapping)}${step.enabled ? '' : ' · disabled'}`);
    summary.className = 'layer-head';
    details.append(summary);
    details.addEventListener('toggle', () => {
      if (!details.isConnected) return;
      if (details.open) expandedLayers.add(i);
      else expandedLayers.delete(i);
    });
    const actions = elements('div', null, {class: 'layer-head'});
    const toggle = elements('input', null, {type: 'checkbox', 'aria-label': `Enable effect ${i + 1}`});
    toggle.checked = step.enabled;
    const label = elements('label', 'Enabled ', {class: 'check'});
    label.append(toggle);
    toggle.addEventListener('change', safe(() => editRecipe(r => { r.layers[i].enabled = toggle.checked; })));
    const move = direction => editRecipe(r => {
      const target = i + direction;
      [r.layers[i], r.layers[target]] = [r.layers[target], r.layers[i]];
      expandedLayers.delete(i);
      expandedLayers.add(target);
    });
    const up = button('↑', () => move(-1), `Move effect ${i + 1} up`);
    const down = button('↓', () => move(1), `Move effect ${i + 1} down`);
    up.disabled = i === 0; down.disabled = i === current.layers.length - 1;
    actions.append(label, up, down, button('Remove', () => editRecipe(r => { r.layers.splice(i, 1); }), `Remove effect ${i + 1}`));
    details.append(actions);
    const controls = elements('div', null, {class: 'layer-grid'});
    const set = key => value => editRecipe(r => { r.layers[i][key] = value; });
    controls.append(
      selectControl('Effect', step.mapping, mappings, value => editRecipe(r => {
        r.layers[i].mapping = value;
        r.layers[i].target = targets[value];
      })),
      selectControl('Field', step.field, fields, set('field')),
      selectControl('Envelope', step.envelope, envelopes, set('envelope')),
      selectControl('Colour role', step.role, roles, set('role')),
      selectControl('Easing', step.easing, easings, set('easing')),
      numericControl('Gain', step.gain, 0, .85, set('gain')),
      numericControl('Start', step.start, 0, .98, set('start')),
      numericControl('Peak', step.peak, .01, .99, set('peak')),
      numericControl('End', step.end, .02, 1, set('end')),
    );
    if (step.envelope !== 'pulse') controls.append(numericControl('Band width', step.width, .05, 1, set('width')));
    if (step.field === 'edge' || ['outline', 'glow', 'bevel'].includes(step.mapping)) {
      controls.append(numericControl('Radius / canvas', step.radius, .005, .08, set('radius')));
    }
    details.append(controls);
    $('layers').append(details);
  });
  $('palette').replaceChildren();
  for (const role of roles) {
    const label = elements('label', pretty(role));
    const input = elements('input', null, {type: 'color', value: current.palette[role], 'aria-label': pretty(role)});
    input.addEventListener('change', safe(() => editRecipe(r => { r.palette[role] = input.value; })));
    label.append(input);
    $('palette').append(label);
  }
  $('protect').disabled = current.palette.protected.length >= 4;
  $('protected').replaceChildren(...current.palette.protected.map((colour, i) =>
    button(`${colour} ×`, () => editRecipe(r => { r.palette.protected.splice(i, 1); }), `Unprotect ${colour}`)));
}

async function observation() {
  const id = activeId;
  $('active-name').textContent = id ? byId(id).name : 'Choose a logo to compare.';
  $('observation').textContent = '';
  $('feature-data').textContent = 'Choose a logo.';
  if (!id) return;
  const result = (await cachedRaster(id, 128)).observation;
  if (id !== activeId) return;
  if (!result.colours.length) {
    $('observation').textContent = 'No visible pixels.';
    return;
  }
  const leading = result.colours[0];
  $('observation').textContent = `${result.quality} · ${byId(id).width} × ${byId(id).height} original · ${result.density.toFixed(2)} occupied density · ${leading.colour} dominant`;
  const report = featureReport([result]), fields = primitives(result);
  const value = v => v === null ? 'missing' : v.toFixed(3);
  $('feature-data').textContent = Object.entries(fields).map(([key, v]) => `${key} ${value(v)}`).join(' · ') +
    `. Example derived expression: ${report.rows[5].expression.join(' ')} = ${value(report.rows[5].values[0])}. ` +
    `${report.groups.length} sampled alias groups at this raster. One logo cannot establish predictive value.`;
}
function refresh() {
  ensureActive();
  buildGrid();
  $('empty').hidden = Boolean(project.assets.length);
  $('undo').disabled = !past.length || Boolean(job);
  $('redo').disabled = !future.length || Boolean(job);
  for (const key of ['size', 'fps', 'seconds']) $(key).value = project.output[key];
  $('preset').value = Object.keys(presets).find(key => canonical(presets[key]) === canonical(project.output)) ?? 'custom';
  refreshSelection();
  refreshRecipe();
  repaint();
  observation().catch(error => status(error.message, true));
}
function activate(id) {
  if (activeId !== id) clearSuggestions();
  activeId = id;
  if ($('simulate').checked) start(true);
  refresh();
}
function moveFocus(direction) {
  const active = project.assets.findIndex(asset => asset.id === activeId);
  if (active < 0) return;
  const columns = getComputedStyle($('grid')).gridTemplateColumns.split(' ').length;
  const shift = {left: -1, right: 1, up: -columns, down: columns}[direction];
  const next = project.assets[active + shift];
  if (next) activate(next.id);
}
function playLabel() { $('play').textContent = playing ? 'Pause' : 'Play'; }
function stop() { playing = false; playLabel(); }
function start(reset = false) {
  if (reset || t === 1) t = 0;
  started = performance.now() - t * timing(project.output).duration * 1000;
  if (!playing) {
    playing = true;
    requestAnimationFrame(tick);
  }
  playLabel();
  repaint();
}
function tick(now) {
  if (!playing) return;
  const {duration} = timing(project.output);
  const elapsed = Math.max(0, (now - started) / 1000 / duration);
  if (elapsed >= 1 && $('simulate').checked) {
    t = 0; stop(); repaint();
    return;
  }
  if (now - lastPaint >= 100) {
    t = elapsed % 1;
    lastPaint = now;
    repaint();
  }
  requestAnimationFrame(tick);
}
async function runJob(callback) {
  ready();
  const controller = new AbortController();
  job = controller;
  $('cancel').hidden = false;
  for (const id of ['upload', 'example', 'open', 'save', 'recover', 'recover-previous', 'generate', 'palettes']) $(id).disabled = true;
  refreshSelection();
  stop();
  try {
    return await callback(controller.signal);
  } finally {
    job = null;
    $('cancel').hidden = true;
    for (const id of ['upload', 'example', 'open', 'save', 'recover', 'recover-previous', 'generate', 'palettes']) $(id).disabled = false;
    refreshSelection();
  }
}
function download(blob, name) {
  const a = elements('a', null, {download: name, href: URL.createObjectURL(blob)});
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function importImages(files) {
  const added = [], errors = [];
  await runJob(async signal => {
    const available = new Map(originals);
    let total = [...available.values()].reduce((n, a) => n + a.bytes, 0);
    for (const blob of files.slice(0, MAX_ASSETS)) {
      signal.throwIfAborted();
      status(`Checking ${blob.name}…`);
      try {
        if (available.size >= MAX_ASSETS || total + blob.size > MAX_PROJECT_MEDIA) {
          throw Error('Collection memory quota is full');
        }
        const image = await openImage(blob);
        try {
          if (available.has(image.id)) {
            // An undone upload may still be present for redo.
            if (project.assets.some(asset => asset.id === image.id) || added.some(asset => asset.id === image.id)) {
              throw Error('Original already in collection');
            }
          }
          const asset = {id: image.id, name: cleanName(blob.name) || 'Logo', mime: image.mime,
            width: image.width, height: image.height, bytes: blob.size};
          rasters.set(`${asset.id}/64`, fit(image.bitmap, 64));
          if (!available.has(asset.id)) total += blob.size;
          available.set(asset.id, {...asset, blob: image.blob});
          added.push(asset);
        } finally {
          image.bitmap.close();
        }
      } catch (error) {
        errors.push(`${blob.name}: ${error.message}`);
      }
    }
    signal.throwIfAborted();
    originals = available;
  });
  if (added.length) {
    for (const asset of added) chosen.add(asset.id);
    commit({...project, assets: [...project.assets, ...added]});
  }
  if (files.length > MAX_ASSETS) errors.push('Only the first 24 files were processed.');
  status(`Added ${added.length} logo${added.length === 1 ? '' : 's'}.${errors.length ? ' ' + errors.join(' · ') : ''}`, Boolean(errors.length));
}

async function exampleFiles() {
  const names = ['Crescent', 'Transit', 'Cascade', 'Twin moons', 'Signal', 'Kite', 'Orbits', 'Harbour', 'Lantern', 'Tessera'];
  const files = [];
  for (const [i, name] of names.entries()) {
    const c = elements('canvas');
    c.width = [112, 190, 94][i % 3];
    c.height = [126, 88, 172][i % 3];
    const ctx = c.getContext('2d');
    ctx.scale(c.width / 100, c.height / 100);
    ctx.fillStyle = ['#f09c69', '#7ccad9', '#f2d77a', '#b9a6f7', '#a7deab'][i % 5];
    ctx.beginPath();
    if (i % 4 === 0) {
      ctx.arc(50, 49, 36, 0, Math.PI * 2);
      ctx.moveTo(70, 46);
      ctx.arc(52, 46, 18, 0, Math.PI * 2);
      ctx.fill('evenodd');
    } else if (i % 4 === 1) {
      ctx.roundRect(9, 22, 82, 17, 8);
      ctx.roundRect(23, 42, 54, 14, 7);
      ctx.roundRect(8 + i, 66, 84 - i, 13, 6);
      ctx.fill();
    } else if (i % 4 === 2) {
      ctx.moveTo(50, 7); ctx.lineTo(88, 58); ctx.lineTo(52, 93); ctx.lineTo(13, 55); ctx.closePath();
      ctx.fill();
    } else {
      ctx.arc(33, 47, 23, 0, Math.PI * 2);
      ctx.moveTo(89, 63); ctx.arc(73, 63, 16, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = .78;
    ctx.fillStyle = '#fff1dc';
    ctx.fillRect(46, 84 - i, 8 + i, 5);
    const blob = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
    files.push(new File([blob], `${name}.png`, {type: 'image/png'}));
  }
  return files;
}
function install(snapshot) {
  stop();
  project = snapshot.project;
  originals = snapshot.originals;
  chosen = new Set(project.assets.map(asset => asset.id));
  activeId = null;
  scope = 'shared';
  t = 0;
  past = []; future = [];
  clearSuggestions();
  refresh();
}

async function options() {
  ready();
  if (!activeId) throw Error('Inspect a logo first');
  const asset = activeId;
  const {observation: info} = await cachedRaster(asset, 128);
  if (asset !== activeId) return;
  const base = info.colours[0]?.colour;
  if (!base) throw Error('The logo has no visible colour');
  const stage = $('background').value === 'light' ? '#ebf0ed' : '#222c30';
  $('swatches').replaceChildren();
  for (const result of paletteOptions(base, $('relationship').value, stage)) {
    const card = elements('article', null, {class: 'suggestion'});
    card.append(elements('h3', result.space));
    result.swatches.forEach(({colour, mapped}, i) => {
      const c = elements('canvas', null, {class: 'swatch', width: 64, height: 64, 'aria-label': colour});
      const ctx = c.getContext('2d'); ctx.fillStyle = colour; ctx.fillRect(0, 0, 64, 64);
      card.append(c, elements('p', `${colour} · ${result.contrasts[i].toFixed(2)}:1 swatch contrast${mapped ? ' · chroma reduced to sRGB' : ''}`));
    });
    if (result.neutral) card.append(elements('p', 'Neutral base; hue chosen for comparison.'));
    card.append(button(`Use ${result.space} palette`, () => editRecipe(r => {
      r.palette.accent = result.swatches[0].colour;
      r.palette.secondary = result.swatches[1].colour;
    })));
    $('swatches').append(card);
  }
}
async function generate() {
  if (!activeId) throw Error('Inspect a logo first');
  const asset = activeId, seed = $('seed').valueAsNumber, budget = Number($('budget').value);
  const palette = structuredClone(recipe().palette);
  $('candidates').replaceChildren();
  $('candidate-receipt').hidden = true;
  sampleReceipt = null;
  const candidates = await runJob(async signal => {
    const raster = await cachedRaster(asset, SAMPLE_SIZE), output = [], seen = new Map();
    for (const proposal of sample(seed, budget, palette)) {
      status(`Sampling suggestion ${output.length + 1} of ${budget}…`);
      const result = await measureCandidate(raster, proposal, signal);
      const witness = seen.get(result.render) ?? null;
      if (!witness) seen.set(result.render, result.recipe);
      output.push({proposal, result, witness});
    }
    return output;
  });
  if (asset !== activeId) return;
  // Interleave first-layer mechanisms among admissible distinct samples, then retain all witnesses.
  const groups = new Map(), remaining = [];
  for (const candidate of candidates) {
    if (candidate.witness || candidate.result.failures.length) {
      remaining.push(candidate);
    } else {
      const key = candidate.proposal.layers[0].mapping;
      const group = groups.get(key) ?? [];
      group.push(candidate);
      groups.set(key, group);
    }
  }
  const ordered = [];
  while (groups.size) for (const [key, group] of groups) {
    ordered.push(group.shift());
    if (!group.length) groups.delete(key);
  }
  sampleReceipt = {
    schema: 1, grammar: 'studio-recipe/1', coverage: 'immutable original core alpha',
    seed, budget, asset, grid: [SAMPLE_SIZE, SAMPLE_SIZE], times: SAMPLE_TIMES,
    constraints: ['visible', 'original rest', 'unchanged core alpha'],
    candidates: candidates.map(({proposal, result, witness}) => ({proposal, ...result, witness})),
  };
  $('candidate-receipt').hidden = false;
  for (const {proposal, result, witness} of [...ordered, ...remaining]) {
    const card = elements('article', null, {class: 'suggestion'});
    const canvas = elements('canvas', null, {width: SAMPLE_SIZE, height: SAMPLE_SIZE, 'aria-label': 'Suggestion sample'});
    const raster = await cachedRaster(asset, SAMPLE_SIZE);
    const sampleTime = proposal.composition === 'sequential' ? .25 : .5;
    draw(canvas, frame(raster, proposal, sampleTime), SAMPLE_SIZE);
    const record = decision => ({
      version: 1, asset, seed, budget, recipe: result.recipe, render: result.render, decision, witness, measures: result.measures,
      realized: proposal, context: {scope, background: $('background').value},
    });
    card.append(canvas, elements('h3', proposal.layers.map(step => pretty(step.mapping)).join(' + ')),
      elements('p', `${proposal.composition} · ${(100 * result.measures.changedFraction).toFixed(1)}% changed · ${result.measures.sampleMs.toFixed(0)} ms sampled`),
      elements('p', witness ? `Sample collision with ${witness.slice(0, 8)}` : `Recipe ${result.recipe.slice(0, 8)}`));
    if (result.failures.length) card.append(elements('p', result.failures.join(', ')));
    else card.append(button('Preview', () => {
      transient = proposal;
      start(true);
      $('output').scrollIntoView({block: 'nearest'});
    }), button('Apply', () => {
      captureRecipe(proposal, record('applied'));
      status('Suggestion applied. You can undo this change.');
    }), button('Keep comparing', () => {
      const next = structuredClone(project);
      next.comparisons = [...next.comparisons, record('keep comparing')].slice(-80);
      commit(next, true);
      status('Comparison saved in project history.');
    }));
    $('candidates').append(card);
  }
  status(`${candidates.filter(c => !c.result.failures.length).length} admissible of ${candidates.length} suggestions · ${SAMPLE_SIZE} px at ${SAMPLE_TIMES.join(', ')} normalized time.`);
}

$('mapping').append(...mappings.map(key => option(key, pretty(key))));
$('relationship').append(...paletteRelations.map(key => option(key, pretty(key))));
$('low-motion').checked = matchMedia('(prefers-reduced-motion: reduce)').matches;
on('example', 'click', async () => { ready(); await importImages(await exampleFiles()); });
on('upload', 'click', () => $('images').click());
on('images', 'change', async () => {
  const files = [...$('images').files]; $('images').value = '';
  if (files.length) await importImages(files);
});
on('select-all', 'click', () => { chosen = new Set(project.assets.map(a => a.id)); refreshSelection(); repaint(); });
on('select-none', 'click', () => { chosen.clear(); refreshSelection(); repaint(); });
on('quality', 'change', repaint);
on('grid-view', 'change', repaint);
on('background', 'change', () => {
  $('board').className = 'board ' + $('background').value;
  for (const node of document.querySelectorAll('.compare-grid figure')) node.className = $('background').value;
});
on('low-motion', 'change', repaint);
on('play', 'click', () => { if (playing) stop(); else start(); });
on('replay', 'click', () => start(true));
on('simulate', 'change', () => {
  $('dpad').hidden = !$('simulate').checked;
  stop(); t = 0; repaint();
});
on('dpad', 'click', event => { if (event.target.dataset.direction) moveFocus(event.target.dataset.direction); });
document.addEventListener('keydown', event => {
  if (!$('simulate').checked || ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return;
  const direction = {ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down'}[event.key];
  if (direction) { event.preventDefault(); moveFocus(direction); }
});
on('scrub', 'input', () => { stop(); t = $('scrub').valueAsNumber; repaint(); });
on('shared', 'click', () => { scope = 'shared'; clearSuggestions(); refreshRecipe(); repaint(); });
on('individual', 'click', () => { scope = 'individual'; clearSuggestions(); refreshRecipe(); repaint(); });
on('reset-override', 'click', () => {
  const next = structuredClone(project);
  delete next.overrides[activeId];
  commit(next);
});
on('save-recipe', 'click', () => download(
  new Blob([JSON.stringify(recipe(), null, 2)], {type: 'application/json'}), 'studio-recipe.json'));
on('open-recipe', 'click', () => { ready(); $('recipe-file').click(); });
on('recipe-file', 'change', async () => {
  ready();
  const file = $('recipe-file').files[0];
  $('recipe-file').value = '';
  if (!file) return;
  if (file.size > 64 * 1024) throw Error('Recipe JSON exceeds 64 KiB');
  const data = JSON.parse(await file.text());
  if (data && Object.hasOwn(data, 'shared')) {
    shape(data, ['schema', 'output', 'shared', 'overrides', 'comparisons']);
    if (data.schema !== 1) throw Error('Unsupported batch recipe version');
  }
  const loaded = data?.shared ?? data;
  validateRecipe(loaded);
  editRecipe(current => Object.assign(current, loaded));
  status('Recipe loaded into the current scope.');
});
on('composition', 'change', () => editRecipe(r => { r.composition = $('composition').value; }));
on('defaults', 'change', () => {
  const selected = $('defaults').value;
  $('defaults').value = '';
  if (!selected) return;
  editRecipe(r => {
    r.layers = {
      sweep: defaultRecipe().layers,
      reveal: [layer('recolour', {envelope: 'reveal', gain: .7})],
      glow: [layer('glow', {field: 'edge', envelope: 'pulse', radius: .07})],
      static: [],
    }[selected];
    expandedLayers.add(0);
  });
});
on('add-layer', 'click', () => editRecipe(r => {
  expandedLayers.add(r.layers.length);
  r.layers.push(layer($('mapping').value));
}));
on('protect', 'click', () => editRecipe(r => {
  if (!r.palette.protected.includes($('brand-colour').value)) r.palette.protected.push($('brand-colour').value);
}));
on('undo', 'click', () => {
  ready();
  if (!past.length) return;
  future.push(project); project = past.pop(); clearSuggestions(); refresh();
});
on('redo', 'click', () => {
  ready();
  if (!future.length) return;
  past.push(project); project = future.pop(); clearSuggestions(); refresh();
});
for (const key of ['size', 'fps', 'seconds']) on(key, 'change', () => {
  try { commit({...project, output: {...project.output, [key]: $(key).valueAsNumber}}); }
  catch (error) { $(key).value = project.output[key]; throw error; }
});
on('preset', 'change', () => {
  if (presets[$('preset').value]) commit({...project, output: {...presets[$('preset').value]}});
});
on('save', 'click', async () => {
  const blob = projectFile(project, originals);
  download(blob, 'projectivy.pstudio');
  try {
    await checkpoint(blob);
    status('Project downloaded and browser checkpoint saved.');
  } catch (error) {
    status(`Project downloaded. Browser checkpoint failed: ${error.message}.`, true);
  }
});
on('open', 'click', () => $('project-file').click());
on('project-file', 'change', async () => {
  const file = $('project-file').files[0]; $('project-file').value = '';
  if (!file) return;
  const snapshot = await runJob(signal => openProject(file, signal));
  install(snapshot);
  status('Project reopened. Originals verified.');
});
for (const [id, key] of [['recover', 'current'], ['recover-previous', 'previous']]) on(id, 'click', async () => {
  const snapshot = await runJob(signal => recover(key, signal));
  install(snapshot);
  status(`${pretty(key)} checkpoint reopened. Originals verified.`);
});
on('export', 'click', async () => {
  const snapshot = project, assets = currentAssets();
  const blob = await runJob((signal) => exportBatch(snapshot, assets, signal, (i, total, name) =>
    status(`Rendering and verifying ${i}/${total} · ${name}`)));
  download(blob, 'projectivy-icons.zip');
  status(`Exported ${assets.length} verified APNG animations and PNG fallbacks · ${mib(blob.size)} MiB.`);
});
on('cancel', 'click', () => job?.abort());
on('palettes', 'click', options);
on('generate', 'click', generate);
on('candidate-receipt', 'click', () => {
  if (sampleReceipt) download(new Blob([JSON.stringify(sampleReceipt, null, 2)], {type: 'application/json'}), 'studio-sampling.json');
});
refresh();
