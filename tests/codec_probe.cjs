const {chromium} = require('playwright');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const path = require('node:path');

async function main() {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox']});
  try {
    const page = await browser.newPage();
    await page.goto(process.env.STUDIO_URL || 'http://127.0.0.1:8765');
    const inputs = await Promise.all(process.argv.slice(2).map(async file =>
      [path.extname(file).slice(1), (await fs.readFile(file)).toString('base64')]));
    const reports = await page.evaluate(async inputs => {
      const rows = [];
      for (const [extension, base64] of inputs) {
        const type = 'image/' + extension;
        const data = Uint8Array.from(atob(base64), value => value.charCodeAt(0));
        if (extension === 'png') {
          const {openImage, fit} = await import('/media.mjs');
          const {encodeRaster} = await import('/media.mjs');
          const {defaultRecipe} = await import('/engine.mjs');
          const decoded = await openImage(new Blob([data]));
          const raster = fit(decoded.bitmap, 128);
          decoded.bitmap.close();
          const {animation, fallback} = await encodeRaster(raster, defaultRecipe(), {size: 128, fps: 10, seconds: 1});
          rows.push({type, source: [decoded.width, decoded.height], animation: animation.size, fallback: fallback.size});
          continue;
        }
        if (!globalThis.ImageDecoder || !await ImageDecoder.isTypeSupported(type)) {
          rows.push({type, supported: false});
          continue;
        }
        const decoder = new ImageDecoder({data, type});
        await decoder.tracks.ready;
        const track = decoder.tracks.selectedTrack;
        const report = {type, frames: track.frameCount, repeat: String(track.repetitionCount), samples: []};
        for (let index = 0; index < track.frameCount; index++) {
          const {image} = await decoder.decode({frameIndex: index});
          const canvas = document.createElement('canvas');
          canvas.width = image.displayWidth;
          canvas.height = image.displayHeight;
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          report.samples.push({duration: image.duration, alpha: context.getImageData(3, 3, 1, 1).data[3]});
          image.close();
        }
        decoder.close();
        rows.push(report);
      }
      return rows;
    }, inputs);
    for (const report of reports) if (report.frames) assert.equal(report.frames, 2);
    console.log(JSON.stringify(reports, null, 2));
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
