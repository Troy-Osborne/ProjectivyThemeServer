const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function candidates() {
  if (process.env.CHROMIUM) return [process.env.CHROMIUM];
  if (process.platform === 'win32') {
    return [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
      .filter(Boolean).flatMap(root => [
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(root, 'Chromium', 'Application', 'chrome.exe')
      ]);
  }
  if (process.platform === 'darwin')
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  return ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
          '/usr/bin/microsoft-edge', '/opt/google/chrome/chrome'];
}

function browserPath() {
  const paths = candidates();
  if (!process.env.CHROMIUM) paths.push(chromium.executablePath());
  for (const p of paths) {
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
    if (process.platform === 'win32') return p;
    const check = spawnSync(p, ['--version'], {timeout: 5000, windowsHide: true, encoding: 'utf8'});
    if (check.status === 0 && /(?:Chromium|Chrome|Edge)/i.test(check.stdout || ''))
      return p;
  }
  throw new Error('No installed Chromium/Chrome/Edge found. Set CHROMIUM to its executable; no browser downloaded.');
}
async function launch() {
  // Playwright starts a disposable browser profile, not the user's profile.
  return chromium.launch({executablePath: browserPath(),
    args: process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : []});
}
module.exports = {browserPath, launch};
if (require.main === module) console.log(browserPath());
