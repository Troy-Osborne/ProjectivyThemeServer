import {canonical, defaultRecipe, hash, number, settings, shape, validateRecipe} from './engine.mjs';
import {MAX_ASSETS, MAX_PROJECT_MEDIA, MAX_SOURCE_BYTES, openImage} from './media.mjs';

const MAGIC = 'PROJECTIVY-STUDIO/1\n';
const prefix = new TextEncoder().encode(MAGIC);
const MAX_METADATA = 1024 * 1024;
const MAX_FILE = MAX_PROJECT_MEDIA + MAX_METADATA + prefix.length + 4;
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const cleanName = name => name.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069/\\]/gu, '_').slice(0, 160);

export function newProject() {
  return {
    schema: 1, output: {size: 256, fps: 15, seconds: 1},
    shared: defaultRecipe(), overrides: {}, comparisons: [], assets: [],
  };
}
export function validateProject(project) {
  shape(project, ['schema', 'output', 'shared', 'overrides', 'comparisons', 'assets']);
  if (project.schema !== 1) throw Error('Unsupported project version');
  settings(project.output);
  validateRecipe(project.shared);
  if (!Array.isArray(project.assets) || project.assets.length > MAX_ASSETS) throw Error('Too many assets');
  const ids = new Set();
  let total = 0;
  for (const asset of project.assets) {
    shape(asset, ['id', 'name', 'mime', 'width', 'height', 'bytes']);
    if (!digest(asset.id) || ids.has(asset.id) || typeof asset.name !== 'string' ||
        !asset.name || asset.name !== cleanName(asset.name) ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime)) throw Error('Invalid asset metadata');
    number(asset.width, 1, 8192, 'Width', true);
    number(asset.height, 1, 8192, 'Height', true);
    if (asset.width * asset.height > 12_000_000) throw Error('Asset exceeds pixel quota');
    total += number(asset.bytes, 13, MAX_SOURCE_BYTES, 'Original bytes', true);
    ids.add(asset.id);
  }
  if (total > MAX_PROJECT_MEDIA) throw Error('Project originals exceed 48 MiB');
  if (!project.overrides || Object.getPrototypeOf(project.overrides) !== Object.prototype ||
      Object.keys(project.overrides).length > MAX_ASSETS) throw Error('Invalid overrides');
  for (const [id, recipe] of Object.entries(project.overrides)) {
    if (!ids.has(id)) throw Error('Override references a missing asset');
    validateRecipe(recipe);
  }
  if (!Array.isArray(project.comparisons) || project.comparisons.length > 80) throw Error('Too many comparisons');
  for (const record of project.comparisons) {
    shape(record, ['version', 'asset', 'seed', 'budget', 'recipe', 'render', 'decision', 'witness', 'measures', 'realized', 'context']);
    if (record.version !== 1 || !ids.has(record.asset) || !digest(record.recipe) ||
        !digest(record.render) || !['applied', 'keep comparing', 'dismissed'].includes(record.decision) ||
        !(record.witness === null || digest(record.witness))) throw Error('Invalid comparison receipt');
    validateRecipe(record.realized);
    shape(record.context, ['scope', 'background']);
    if (!['shared', 'individual'].includes(record.context.scope) ||
        !['transparent', 'dark', 'light'].includes(record.context.background)) throw Error('Invalid comparison context');
    shape(record.measures, ['sampleMs', 'changedFraction', 'exteriorFraction', 'maxDelta', 'rawBytes']);
    number(record.measures.sampleMs, 0, 3_600_000, 'Sample time');
    number(record.measures.changedFraction, 0, 1, 'Changed fraction');
    number(record.measures.exteriorFraction, 0, 1, 'Exterior fraction');
    number(record.measures.maxDelta, 0, 255, 'Largest channel delta');
    number(record.measures.rawBytes, 1, 1_000_000, 'Sample raw bytes', true);
    number(record.seed, 0, 0xffffffff, 'Seed', true);
    number(record.budget, 1, 24, 'Budget', true);
  }
  return project;
}

export function projectFile(project, originals) {
  validateProject(project);
  const metadata = new TextEncoder().encode(JSON.stringify(project));
  if (metadata.length > MAX_METADATA) throw Error('Project metadata quota exceeded');
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, metadata.length);
  const blobs = project.assets.map(asset => {
    const blob = originals.get(asset.id)?.blob;
    if (!(blob instanceof Blob) || blob.size !== asset.bytes) throw Error('Missing original asset');
    return blob;
  });
  return new Blob([prefix, length, metadata, ...blobs], {type: 'application/octet-stream'});
}

export async function openProject(blob, signal) {
  signal?.throwIfAborted();
  if (blob.size > MAX_FILE || blob.size < prefix.length + 5) throw Error('Project file outside the size limit');
  const header = new Uint8Array(await blob.slice(0, prefix.length + 4).arrayBuffer());
  if (!prefix.every((v, i) => header[i] === v)) throw Error('Unsupported project file signature');
  const length = new DataView(header.buffer).getUint32(prefix.length);
  let offset = header.length + length;
  if (length > MAX_METADATA || offset > blob.size) throw Error('Invalid project metadata length');
  const metadata = new TextDecoder('utf-8', {fatal: true}).decode(await blob.slice(header.length, offset).arrayBuffer());
  const project = validateProject(JSON.parse(metadata));
  for (const comparison of project.comparisons) {
    if (await hash(canonical(comparison.realized)) !== comparison.recipe) throw Error('Comparison recipe checksum mismatch');
  }
  if (project.assets.reduce((sum, asset) => sum + asset.bytes, offset) !== blob.size) throw Error('Project media length mismatch');
  const originals = new Map();
  for (const asset of project.assets) {
    signal?.throwIfAborted();
    const source = blob.slice(offset, offset + asset.bytes, asset.mime);
    const decoded = await openImage(source);
    decoded.bitmap.close();
    if (decoded.id !== asset.id || decoded.mime !== asset.mime ||
        decoded.width !== asset.width || decoded.height !== asset.height) throw Error('Project original failed verification');
    originals.set(asset.id, {...asset, blob: source});
    offset += asset.bytes;
  }
  signal?.throwIfAborted();
  return {project, originals};
}

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('projectivy-local-editor', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('checkpoints');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('Checkpoint storage is blocked by another tab'));
  });
}
export async function checkpoint(blob) {
  const db = await openDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('checkpoints', 'readwrite', {durability: 'strict'});
      const store = tx.objectStore('checkpoints');
      const get = store.get('current');
      get.onsuccess = () => {
        if (get.result) store.put(get.result, 'previous');
        store.put(blob, 'current');
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error ?? Error('Checkpoint transaction aborted'));
    });
  } finally {
    db.close();
  }
}
export async function recover(key, signal) {
  const db = await openDB();
  try {
    const blob = await new Promise((resolve, reject) => {
      const request = db.transaction('checkpoints').objectStore('checkpoints').get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!blob) throw Error('No saved checkpoint in this browser');
    return await openProject(blob, signal);
  } finally {
    db.close();
  }
}
