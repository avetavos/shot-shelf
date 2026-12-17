// Rasterize build/icon.svg to build/icon.png (1024) and build/icon.icns. Run: npx electron build/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false,
    useContentSize: true, webPreferences: { offscreen: true, zoomFactor: 1 } });
  await win.loadURL(`data:text/html,${encodeURIComponent(
    `<style>html,body{margin:0;background:transparent}</style>${svg}`)}`);
  const png = (await win.capturePage()).resize({ width: 1024, height: 1024 }).toPNG();
  fs.writeFileSync(path.join(__dirname, 'icon.png'), png);

  // .icns via the macOS iconset convention
  const set = path.join(app.getPath('temp'), 'icon.iconset');
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      execFileSync('sips', ['-z', String(size * scale), String(size * scale), path.join(__dirname, 'icon.png'),
        '--out', path.join(set, name)], { stdio: 'ignore' });
    }
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(__dirname, 'icon.icns')]);
  console.log('wrote build/icon.png and build/icon.icns');
  app.quit();
});
