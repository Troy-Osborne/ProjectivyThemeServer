const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const folder = path.resolve(process.argv[2]);
const base = process.env.STUDIO_URL || 'http://127.0.0.1:8765';
const fixture = name => path.join(folder, name);
const timeout = {timeout: 120000};
const ready = (page, text) => page.waitForFunction(needle => document.getElementById('status').textContent.includes(needle), text, timeout);

async function change(page, selector, value) {
  await page.locator(selector).fill(value);
  await page.locator(selector).dispatchEvent('change');
}
async function main() {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox']});
  try {
    const page = await browser.newPage({acceptDownloads: true});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.locator('#images').setInputFiles([fixture('external.svg'), fixture('malformed.png')]);
    await ready(page, 'Added 0 logos.');
    assert.match(await page.locator('#status').textContent(), /SVG is rejected.*Invalid PNG checksum/);
    const names = (await fs.readdir(folder)).filter(name => /\.(png|jpg|webp)$/.test(name) && !['malformed.png', 'editor.png'].includes(name)).sort();
    assert.equal(names.length, 10);
    const started = Date.now();
    await page.locator('#images').setInputFiles(names.map(fixture));
    await ready(page, 'Added 10 logos.');
    await page.click('#select-none');
    await page.click('#select-all');
    assert.equal(await page.locator('#selection-count').textContent(), '10 of 10 selected');
    await page.selectOption('#composition', 'sequential');
    await page.selectOption('#mapping', 'bevel');
    await page.click('#add-layer');
    await page.getByRole('button', {name: 'Move effect 3 up'}).click();
    await page.getByRole('checkbox', {name: 'Enable effect 2'}).uncheck();
    await page.getByRole('checkbox', {name: 'Enable effect 2'}).check();
    await change(page, '#layers input[aria-label="Peak"]:visible >> nth=0', '0.42');
    await change(page, '#palette input[aria-label="Accent"]', '#ff7044');
    await change(page, '#seconds', '1.2');
    await page.getByRole('button', {name: `Inspect ${names[0]}`, exact: true}).click();
    await page.click('#individual');
    await change(page, '#palette input[aria-label="Accent"]', '#59a0ff');
    assert.match(await page.locator('#scope-note').textContent(), /Override for/);
    await page.click('#reset-override');
    assert.match(await page.locator('#scope-note').textContent(), /Inherits shared/);
    await page.click('#undo');
    assert.equal(await page.locator('#palette input[aria-label="Accent"]').inputValue(), '#59a0ff');
    await page.click('#redo');
    assert.equal(await page.locator('#palette input[aria-label="Accent"]').inputValue(), '#ff7044');
    await page.click('#undo');
    const recipeDownload = page.waitForEvent('download');
    await page.click('#save-recipe');
    const sharedRecipe = await recipeDownload;
    await sharedRecipe.saveAs(fixture('override-recipe.json'));
    let recipe = JSON.parse(await fs.readFile(fixture('override-recipe.json')));
    assert.equal(recipe.palette.accent, '#59a0ff');
    recipe.palette.accent = '#18fe63';
    await page.locator('#recipe-file').setInputFiles({
      name: 'edited.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(recipe)),
    });
    await ready(page, 'Recipe loaded');
    assert.equal(await page.locator('#palette input[aria-label="Accent"]').inputValue(), '#18fe63');
    await page.click('#undo');
    await page.click('#palettes');
    assert.equal(await page.locator('#swatches article').count(), 2);
    await page.click('#generate');
    await ready(page, 'admissible of 12 suggestions');
    assert.equal(await page.locator('#candidates article').count(), 12);
    await page.getByRole('button', {name: 'Keep comparing', exact: true}).first().click();
    const saving = page.waitForEvent('download');
    await page.click('#save');
    await (await saving).saveAs(fixture('batch.pstudio'));
    await ready(page, 'browser checkpoint saved');
    await change(page, '#palette input[aria-label="Accent"]', '#ff0000');
    const second = page.waitForEvent('download');
    await page.click('#save');
    await (await second).delete();
    await ready(page, 'browser checkpoint saved');
    await page.reload();
    await page.click('#recover-previous');
    await ready(page, 'Previous checkpoint reopened');
    await page.locator('#project-file').setInputFiles(fixture('batch.pstudio'));
    await ready(page, 'Project reopened');
    const damaged = Buffer.from(await fs.readFile(fixture('batch.pstudio')));
    damaged[damaged.length - 1] ^= 1;
    await page.locator('#project-file').setInputFiles({name: 'damaged.pstudio', mimeType: 'application/octet-stream', buffer: damaged});
    await page.waitForFunction(() => document.getElementById('status').classList.contains('error'));
    assert.equal(await page.locator('#grid .tile').count(), 10);
    await page.getByRole('button', {name: `Inspect ${names[0]}`, exact: true}).click();
    await page.click('#individual');
    assert.equal(await page.locator('#palette input[aria-label="Accent"]').inputValue(), '#59a0ff');
    await page.check('#simulate');
    await page.getByRole('button', {name: 'Move right'}).click();
    assert.equal(await page.locator('#grid .focused').count(), 1);
    assert.equal(await page.locator('#active-name').textContent(), names[1]);
    await page.waitForFunction(() => document.querySelector('#scrub').value === '0' && document.querySelector('#play').textContent === 'Play');
    await page.getByRole('button', {name: `Inspect ${names[0]}`, exact: true}).click();
    await page.uncheck('#simulate');
    await page.uncheck('#low-motion');
    await page.selectOption('#quality', 'exact');
    const golden = await page.evaluate(async url => {
      const {openProject} = await import('/project.mjs');
      const {rasterAsset} = await import('/media.mjs');
      const {frame, timing} = await import('/engine.mjs');
      const input = document.querySelector('#scrub');
      const {project, originals} = await openProject(new Blob([Uint8Array.from(url)]));
      const asset = project.assets[0];
      const config = project.output;
      const raster = await rasterAsset(originals.get(asset.id), config.size);
      const {count} = timing(config);
      const samples = [];
      for (const index of [0, 3, 10, count - 1]) {
        input.value = (index + .25) / count;
        input.dispatchEvent(new Event('input', {bubbles: true}));
        await new Promise(resolve => setTimeout(resolve, 160));
        const canvas = document.querySelector('#output');
        const output = canvas.getContext('2d').getImageData(0, 0, config.size, config.size).data;
        const raw = frame(raster, project.overrides[asset.id] ?? project.shared, index / count);
        let alphaDelta = 0, premultipliedDelta = 0;
        for (let i = 0; i < output.length; i += 4) {
          alphaDelta = Math.max(alphaDelta, Math.abs(output[i + 3] - raw[i + 3]));
          for (let c = 0; c < 3; c++) {
            premultipliedDelta = Math.max(premultipliedDelta,
              Math.abs(Math.round(output[i + c] * output[i + 3] / 255) - Math.round(raw[i + c] * raw[i + 3] / 255)));
          }
        }
        samples.push({index, alphaDelta, premultipliedDelta, raw: Array.from(raw)});
      }
      return {asset: asset.id, samples};
    }, Array.from(await fs.readFile(fixture('batch.pstudio'))));
    for (const sample of golden.samples) {
      assert.equal(sample.alphaDelta, 0);
      assert.ok(sample.premultipliedDelta <= 1, JSON.stringify({...sample, raw: undefined}));
    }
    await fs.writeFile(fixture('golden.json'), JSON.stringify(golden));
    const download = page.waitForEvent('download', timeout);
    await page.click('#export');
    await (await download).saveAs(fixture('batch.zip'));
    await ready(page, 'Exported 10 verified APNG animations and PNG fallbacks');
    await page.selectOption('#preset', 'standard');
    await page.click('#export');
    await ready(page, 'Rendering and verifying');
    await page.click('#cancel');
    await ready(page, 'Job cancelled');
    await page.setViewportSize({width: 390, height: 844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.setViewportSize({width: 1366, height: 900});
    await page.screenshot({path: fixture('editor.png'), fullPage: true});
    assert.deepEqual(errors, []);
    console.log(`Chromium ${browser.version()} · upload/edit/undo/redo/reload/recovery/focus/suggestions/export/cancel · ${Date.now() - started} ms`);
    console.log('Preview samples canvas vs evaluator: alpha delta 0, premultiplied RGB delta <= 1');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
