import {canonical, frame, hash, prepare, timing, VERSION} from './engine.mjs';

export const MAX_ASSETS = 24;
export const MAX_SOURCE_BYTES = 8 * 1024 ** 2;
export const MAX_PROJECT_MEDIA = 48 * 1024 ** 2;
export const MAX_EXPORT = 100 * 1024 ** 2;
const MAX_PIXELS = 12_000_000;
const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const ascii = new TextEncoder();
const read = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const tag = (bytes, offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const valid = (condition, message = 'Malformed or unsupported image') => {
  if (!condition) throw Error(message);
};
export const pause = () => new Promise(resolve => setTimeout(resolve, 0));

function* pngParts(bytes, checkCRC = true) {
  valid(equal(bytes.subarray(0, 8), SIGNATURE));
  const view = read(bytes);
  let p = 8, count = 0;
  while (p + 12 <= bytes.length && ++count <= 8192) {
    const length = view.getUint32(p);
    const next = p + 12 + length;
    valid(next <= bytes.length);
    if (checkCRC) valid(crc(bytes.subarray(p + 4, next - 4)) === view.getUint32(next - 4), 'Invalid PNG checksum');
    const name = tag(bytes, p + 4);
    yield {name, data: bytes.subarray(p + 8, next - 4), raw: bytes.subarray(p, next)};
    if (name === 'IEND') {
      valid(length === 0 && next === bytes.length);
      return;
    }
    p = next;
  }
  throw Error('Invalid PNG chunks');
}

function jpegSize(bytes) {
  const view = read(bytes);
  for (let p = 2; p + 4 <= bytes.length;) {
    valid(bytes[p++] === 255);
    while (bytes[p] === 255) p++;
    const code = bytes[p++];
    valid(p + 2 <= bytes.length && code !== 0xda && code !== 0xd9);
    const length = view.getUint16(p);
    valid(length >= 2 && p + length <= bytes.length);
    if ([0xc0, 0xc1, 0xc2].includes(code)) {
      valid(length >= 8 && bytes[p + 2] === 8);
      return [view.getUint16(p + 5), view.getUint16(p + 3)];
    }
    p += length;
  }
  throw Error('JPEG frame header missing');
}

function webpSize(bytes) {
  const view = read(bytes);
  valid(bytes.length >= 20 && view.getUint32(4, true) + 8 === bytes.length);
  let canvas, image, chunks = 0;
  for (let p = 12; p < bytes.length;) {
    valid(p + 8 <= bytes.length && ++chunks <= 8192);
    const name = tag(bytes, p);
    const length = view.getUint32(p + 4, true);
    const at = p + 8;
    p = at + length + (length & 1);
    valid(p <= bytes.length);
    valid(name !== 'ANIM' && name !== 'ANMF', 'Choose a static WebP image');
    if (name === 'VP8X') {
      valid(length === 10 && at === 20 && !canvas);
      valid(!(bytes[at] & 2), 'Choose a static WebP image');
      const side = i => 1 + bytes[i] + 256 * bytes[i + 1] + 65536 * bytes[i + 2];
      canvas = [side(at + 4), side(at + 7)];
    } else if (name === 'VP8 ') {
      valid(!image && length >= 10 && bytes[at + 3] === 157 && bytes[at + 4] === 1 && bytes[at + 5] === 42);
      image = [view.getUint16(at + 6, true) & 16383, view.getUint16(at + 8, true) & 16383];
    } else if (name === 'VP8L') {
      valid(!image && length >= 5 && bytes[at] === 47);
      const packed = view.getUint32(at + 1, true);
      image = [1 + (packed & 16383), 1 + ((packed >>> 14) & 16383)];
    }
  }
  valid(image && (!canvas || equal(canvas, image)));
  return image;
}

export function inspectImage(bytes) {
  valid(bytes.length > 12 && bytes.length <= MAX_SOURCE_BYTES, 'Image is empty, too short, or exceeds 8 MiB');
  let dimensions, mime;
  if (equal(bytes.subarray(0, 8), SIGNATURE)) {
    mime = 'image/png';
    let imageData = false;
    for (const part of pngParts(bytes)) {
      if (!dimensions) {
        valid(part.name === 'IHDR' && part.data.length === 13);
        dimensions = [read(part.data).getUint32(0), read(part.data).getUint32(4)];
      } else {
        valid(part.name !== 'IHDR');
      }
      valid(!['acTL', 'fcTL', 'fdAT'].includes(part.name), 'Choose a static PNG image');
      imageData ||= part.name === 'IDAT';
    }
    valid(imageData);
  } else if (bytes[0] === 255 && bytes[1] === 216) {
    mime = 'image/jpeg';
    valid(bytes.at(-2) === 255 && bytes.at(-1) === 217, 'JPEG end marker missing');
    dimensions = jpegSize(bytes);
  } else if (tag(bytes, 0) === 'RIFF' && tag(bytes, 8) === 'WEBP') {
    mime = 'image/webp';
    dimensions = webpSize(bytes);
  } else {
    throw Error('Only static PNG, JPEG and WebP are supported. SVG is rejected.');
  }
  const [width, height] = dimensions;
  valid(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= MAX_PIXELS,
    'Image exceeds the 12-megapixel or 8192-pixel side limit');
  return {mime, width, height};
}

function pngScanlineBytes(header) {
  valid(header.length === 13 && header[10] === 0 && header[11] === 0 && header[12] <= 1);
  const [width, height] = [read(header).getUint32(0), read(header).getUint32(4)];
  const depth = header[8], type = header[9];
  const channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[type];
  const permitted = {0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16]}[type];
  valid(permitted?.includes(depth), 'Unsupported PNG channel layout');
  const passes = header[12] ? [
    [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
    [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
  ] : [[0, 0, 1, 1]];
  return passes.reduce((n, [x, y, dx, dy]) => {
    if (width <= x || height <= y) return n;
    const rowWidth = Math.ceil((width - x) / dx);
    return n + Math.ceil((height - y) / dy) * (Math.ceil(rowWidth * depth * channels / 8) + 1);
  }, 0);
}

async function boundedInflate(parts, limit) {
  const stream = new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let length = 0;
  try {
    while (true) {
      const {done, value} = await stream.read();
      if (done) return length;
      length += value.length;
      valid(length <= limit, 'PNG data expands beyond the declared image or colour profile limit');
    }
  } finally {
    await stream.cancel();
  }
}

async function pngDecodeView(bytes) {
  let expected, haveProfile = false;
  const parts = [SIGNATURE], compressed = [];
  for (const {name, data, raw} of pngParts(bytes, false)) {
    if (name === 'IHDR') expected = pngScanlineBytes(data);
    if (name === 'IDAT') compressed.push(data);
    if (name === 'iCCP') {
      const terminator = data.indexOf(0);
      valid(!haveProfile && terminator > 0 && terminator <= 79 && data[terminator + 1] === 0);
      haveProfile = true;
      await boundedInflate([data.subarray(terminator + 2)], 1024 ** 2);
    }
    // Ancillary text can contain unrelated compressed payloads. Keep it only in the original.
    if (!['iTXt', 'zTXt', 'tEXt', 'eXIf'].includes(name)) parts.push(raw);
  }
  valid(await boundedInflate(compressed, expected) === expected, 'PNG scanline length disagrees with IHDR');
  return new Blob(parts, {type: 'image/png'});
}

export async function openImage(blob) {
  valid(blob.size <= MAX_SOURCE_BYTES, 'Image exceeds 8 MiB');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const metadata = inspectImage(bytes);
  const typed = new Blob([blob], {type: metadata.mime});
  const view = metadata.mime === 'image/png' ? await pngDecodeView(bytes) : typed;
  const bitmap = await createImageBitmap(view);
  const {width, height} = bitmap;
  if (width * height > MAX_PIXELS || width > 8192 || height > 8192 ||
      !((width === metadata.width && height === metadata.height) ||
        (metadata.mime === 'image/jpeg' && height === metadata.width && width === metadata.height))) {
    bitmap.close();
    throw Error('Decoded dimensions disagree with the image header');
  }
  return {bitmap, mime: metadata.mime, id: await hash(bytes), width, height, blob: typed};
}

export function fit(bitmap, size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d', {willReadFrequently: true, colorSpace: 'srgb'});
  const available = Math.max(1, Math.floor(size * .81));
  const scale = Math.min(available / bitmap.width, available / bitmap.height);
  const w = bitmap.width * scale, h = bitmap.height * scale;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h);
  const rgba = ctx.getImageData(0, 0, size, size).data;
  return prepare(rgba, size);
}

export async function rasterAsset(asset, size) {
  const decoded = await openImage(asset.blob);
  try {
    valid(decoded.id === asset.id, 'Original asset checksum mismatch');
    return fit(decoded.bitmap, size);
  } finally {
    decoded.bitmap.close();
  }
}

const crcTable = Uint32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});
function crc(bytes) {
  let value = 0xffffffff;
  for (const b of bytes) value = (value >>> 8) ^ crcTable[(value ^ b) & 255];
  return (value ^ 0xffffffff) >>> 0;
}
function chunk(name, data) {
  const bytes = new Uint8Array(data.length + 12);
  const view = read(bytes);
  view.setUint32(0, data.length);
  bytes.set(ascii.encode(name), 4);
  bytes.set(data, 8);
  view.setUint32(bytes.length - 4, crc(bytes.subarray(4, -4)));
  return bytes;
}
function header(size) {
  const data = new Uint8Array(13), view = read(data);
  view.setUint32(0, size); view.setUint32(4, size);
  data[8] = 8; data[9] = 6;
  return [SIGNATURE, chunk('IHDR', data), chunk('sRGB', Uint8Array.of(0))];
}
function control(frameIndex, size, delay) {
  const data = new Uint8Array(26), view = read(data);
  view.setUint32(0, frameIndex ? 2 * frameIndex - 1 : 0);
  view.setUint32(4, size); view.setUint32(8, size);
  view.setUint16(20, delay[0]); view.setUint16(22, delay[1]);
  // Full canvas at (0,0), dispose none, blend source.
  return chunk('fcTL', data);
}
function rows(rgba, size) {
  const stride = size * 4, raw = new Uint8Array((stride + 1) * size);
  for (let y = 0; y < size; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return raw;
}
async function deflate(raw) {
  return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}
async function inflateDigest(data, size) {
  // This verifier consumes one frame at a time and rejects expansion beyond one raster.
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const raw = new Uint8Array(size * (size * 4 + 1));
  let offset = 0;
  try {
    while (true) {
      const {value, done} = await stream.read();
      if (done) break;
      valid(offset + value.length <= raw.length, 'Encoded frame exceeded the expected raster');
      raw.set(value, offset);
      offset += value.length;
    }
  } finally {
    await stream.cancel();
  }
  valid(offset === raw.length, 'Incorrect decoded frame byte count');
  return await hash(raw);
}
async function verify(bytes, size, expected, delay, signal) {
  let frames = 0, sequence = 0, controlPending = false, animated = false, headerSeen = false;
  const animation = delay !== null;
  for (const {name, data} of pngParts(bytes)) {
    signal?.throwIfAborted();
    const view = read(data);
    if (name === 'IHDR') {
      valid(!headerSeen && data.length === 13 && view.getUint32(0) === size && view.getUint32(4) === size &&
        equal(data.subarray(8), Uint8Array.of(8, 6, 0, 0, 0)), 'Incorrect PNG dimensions or colour type');
      headerSeen = true;
    }
    if (name === 'acTL') {
      valid(animation && !animated && !frames && data.length === 8 &&
        view.getUint32(0) === expected.length && view.getUint32(4) === 0, 'Incorrect APNG looping or frame count');
      animated = true;
    }
    if (name === 'fcTL') {
      valid(animated && !controlPending && data.length === 26 && view.getUint32(0) === sequence++ &&
        view.getUint32(4) === size && view.getUint32(8) === size && equal(data.subarray(12, 20), new Uint8Array(8)) &&
        view.getUint16(20) === delay[0] && view.getUint16(22) === delay[1] && data[24] === 0 && data[25] === 0,
      'Incorrect APNG frame control');
      controlPending = true;
    }
    if (name === 'IDAT' || name === 'fdAT') {
      valid(headerSeen && (animation ? controlPending : frames === 0) &&
        (frames === 0 ? name === 'IDAT' : name === 'fdAT'), 'Unexpected PNG frame data');
      if (frames > 0) valid(data.length > 4 && view.getUint32(0) === sequence++, 'Incorrect APNG sequence number');
      const digest = await inflateDigest(frames ? data.subarray(4) : data, size);
      valid(digest === expected[frames++], 'Decoded pixels differ from the evaluated frame');
      controlPending = false;
    }
  }
  valid(animation === animated && !controlPending && frames === expected.length, 'Incorrect decoded frame count');
}

export function exportEstimate(count, config) {
  const {count: frames} = timing(config);
  const raw = config.size * (config.size * 4 + 1);
  // Stored deflate upper allowance includes zlib headers and per-block overhead.
  const worst = count * ((raw + Math.ceil(raw / 16384) * 12 + 256) * (frames + 1) + 8192) + 65536;
  return {frames, worst, frameBytes: config.size ** 2 * 4};
}

export async function encodeRaster(raster, recipe, config, signal) {
  const {count, delay} = timing(config), {size} = raster;
  const act = new Uint8Array(8);
  read(act).setUint32(0, count);
  const apng = [...header(size), chunk('acTL', act)], end = chunk('IEND', new Uint8Array());
  const expected = [];
  let fallback;
  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted();
    const raw = rows(frame(raster, recipe, i / count), size);
    expected.push(await hash(raw));
    const compressed = await deflate(raw);
    apng.push(control(i, size, delay));
    if (i === 0) {
      const pngData = chunk('IDAT', compressed);
      apng.push(pngData);
      fallback = new Blob([...header(size), pngData, end], {type: 'image/png'});
    } else {
      const data = new Uint8Array(compressed.length + 4);
      read(data).setUint32(0, i * 2);
      data.set(compressed, 4);
      apng.push(chunk('fdAT', data));
    }
    await pause();
  }
  const animation = new Blob([...apng, end], {type: 'image/png'});
  await verify(new Uint8Array(await animation.arrayBuffer()), size, expected, delay, signal);
  await verify(new Uint8Array(await fallback.arrayBuffer()), size, expected.slice(0, 1), null, signal);
  return {animation, fallback, frameHashes: expected};
}

const fileName = (asset, index) => {
  const safe = asset.name.replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || 'logo';
  return `${String(index + 1).padStart(2, '0')}-${safe}-${asset.id.slice(0, 8)}`;
};
async function receipt(blob, path) {
  return {path, bytes: blob.size, sha256: await hash(await blob.arrayBuffer())};
}
async function zip(entries, signal) {
  const parts = [], central = [];
  let offset = 0, centralSize = 0;
  for (const [path, blob] of entries) {
    signal?.throwIfAborted();
    const name = ascii.encode(path), checksum = crc(new Uint8Array(await blob.arrayBuffer()));
    const local = new Uint8Array(30 + name.length), l = read(local);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(12, 33, true);
    l.setUint32(14, checksum, true); l.setUint32(18, blob.size, true); l.setUint32(22, blob.size, true);
    l.setUint16(26, name.length, true); local.set(name, 30);
    const index = new Uint8Array(46 + name.length), v = read(index);
    v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true);
    index.set(local.subarray(10, 28), 12);
    v.setUint32(42, offset, true); index.set(name, 46);
    parts.push(local, blob); central.push(index);
    offset += local.length + blob.size;
    centralSize += index.length;
    valid(offset + centralSize + 22 <= MAX_EXPORT, 'ZIP exceeds the export byte limit');
    await pause();
  }
  const end = new Uint8Array(22), view = read(end);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.length, true); view.setUint16(10, entries.length, true);
  view.setUint32(12, centralSize, true); view.setUint32(16, offset, true);
  signal?.throwIfAborted();
  return new Blob([...parts, ...central, end], {type: 'application/zip'});
}

export async function exportBatch(project, assets, signal, progress) {
  valid(typeof CompressionStream === 'function' && typeof DecompressionStream === 'function',
    'This browser lacks the required deflate streams. Try a current Edge, Chrome or Firefox.');
  const config = project.output, estimate = exportEstimate(assets.length, config);
  valid(assets.length && assets.length <= MAX_ASSETS && estimate.worst <= MAX_EXPORT, 'Reduce the selection, size, duration or frame rate to fit the export budget.');
  const {count, delay, duration} = timing(config);
  const manifest = {
    schema: 1, renderer: VERSION, codec: 'PNG/APNG RGBA8, sRGB, source blend, filter 0',
    verification: 'Chunk CRC, frame controls and inflated scanline SHA-256 verified before packaging',
    timing: {frames: count, delayNumerator: delay[0], delayDenominator: delay[1], seconds: duration, repeat: 'infinite'},
    dimensions: [config.size, config.size], fit: 'centered, proportional, 81% safe area',
    samples: 'frame n at n / frames; decoded scanline tolerance 0 bytes', files: [],
  };
  const recipe = {schema: 1, output: config, shared: project.shared, overrides: {}, comparisons: project.comparisons};
  const entries = [];
  for (const [index, asset] of assets.entries()) {
    signal?.throwIfAborted();
    progress(index + 1, assets.length, asset.name);
    const raster = await rasterAsset(asset, config.size);
    valid(raster.bounds, `${asset.name} has no visible pixels at this export size`);
    const realized = project.overrides[asset.id] ?? project.shared;
    if (project.overrides[asset.id]) recipe.overrides[asset.id] = realized;
    const basename = fileName(asset, index);
    const {animation, fallback, frameHashes} = await encodeRaster(raster, realized, config, signal);
    const apngPath = `icons/${basename}.apng`, pngPath = `fallbacks/${basename}.png`;
    entries.push([apngPath, animation], [pngPath, fallback]);
    manifest.files.push({
      asset: asset.id, sourceName: asset.name, sourceSize: [asset.width, asset.height],
      recipeSha256: await hash(canonical(realized)), analysis: raster.observation,
      animation: await receipt(animation, apngPath), fallback: await receipt(fallback, pngPath),
      frameScanlineSha256: frameHashes,
    });
  }
  const recipeBlob = new Blob([JSON.stringify(recipe, null, 2)], {type: 'application/json'});
  manifest.recipe = await receipt(recipeBlob, 'recipe.json');
  entries.push(['recipe.json', recipeBlob], ['manifest.json', new Blob([JSON.stringify(manifest, null, 2)])]);
  return zip(entries, signal);
}
