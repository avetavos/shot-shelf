const { app, BrowserWindow, ipcMain, dialog, clipboard, ClipboardItem, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { rmSync } = require('node:fs');
const config = require('./config');
const { EMPTY_CONFIG, asFolder, normalizeConfig, shottrCanEdit, mimeOf, s3Complete, s3 } = require('./providers');

let current = structuredClone(EMPTY_CONFIG);
const tempDirs = [];

/** Requests from the renderer may only touch keys under the configured root prefix. */
function insideRoot(key) {
  const k = String(key ?? '');
  if (!k.startsWith(current.s3.prefix)) throw new Error(`Refusing ${k}: outside ${current.s3.prefix}`);
  return k;
}

function webLink(url) {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Refusing a non-web link');
  return u.href;
}

ipcMain.handle('config:get', () => current);

ipcMain.handle('config:save', async (_e, input) => {
  const next = normalizeConfig(input);
  await config.save(next);
  current = next;
  return current;
});

/** Returns null when S3 isn't configured, else { root, folder, folders, shots }. */
ipcMain.handle('shots:list', async (_e, folder) => {
  if (!s3Complete(current.s3)) return null;
  const f = insideRoot(asFolder(String(folder ?? '')) || current.s3.prefix);
  return { root: current.s3.prefix, folder: f, ...(await s3.list(current.s3, f)) };
});

ipcMain.handle('shots:delete', async (e, shot) => {
  const c = current.s3; // pin: a settings change while the dialog is open must not retarget the delete
  if (!s3Complete(c)) throw new Error('S3 is not set up');
  const key = insideRoot(shot?.id);
  const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(e.sender), {
    type: 'warning',
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Delete ${key.split('/').pop()}?`,
    detail: `This permanently removes ${key} from bucket ${c.bucket}. Links to it will stop working.`,
  });
  if (response !== 0) return false;
  await s3.delete(c, key);
  return true;
});

/** Download to a fresh temp folder and hand the file to Shottr's editor. */
ipcMain.handle('shot:edit', async (_e, id) => {
  const c = current.s3; // pin against a settings change mid-await
  if (!s3Complete(c)) throw new Error('S3 is not set up');
  const key = insideRoot(id);
  if (!shottrCanEdit(key)) throw new Error('Shottr can only edit PNG, JPEG and GIF images');
  const dir = await fs.mkdtemp(path.join(app.getPath('temp'), 'shottr-shelf-'));
  tempDirs.push(dir);
  const file = path.join(dir, path.basename(key));
  await fs.writeFile(file, await s3.download(c, key));
  try {
    await promisify(execFile)('open', ['-a', 'Shottr', file]);
  } catch {
    throw new Error('Could not open Shottr. Is it installed in /Applications?');
  }
});

/** Put the image itself on the clipboard (as PNG, which macOS also offers to other apps as TIFF/JPEG). */
ipcMain.handle('shot:copy-image', async (_e, id) => {
  const c = current.s3;
  if (!s3Complete(c)) throw new Error('S3 is not set up');
  const key = insideRoot(id);
  const bytes = await s3.download(c, key);
  const png = mimeOf(key) === 'image/png' ? bytes : nativeImage.createFromBuffer(bytes).toPNG();
  if (!png.length) throw new Error("This file can't be copied as an image");
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
});

ipcMain.handle('link:copy', (_e, url) => clipboard.writeText(webLink(url)));
ipcMain.handle('link:open', (_e, url) => shell.openExternal(webLink(url)));

function createWindow() {
  // contextIsolation and sandbox are on by default; the page talks to us only through preload.js.
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 560,
    minHeight: 400,
    title: 'Shottr Shelf',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(async () => {
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '..', 'build', 'icon.png')); // packaged builds use icon.icns
  try {
    current = await config.load();
  } catch (e) {
    const aside = await config.setAside();
    dialog.showErrorBox('Could not read saved settings',
      `${e.message}\n\nThe old file was kept as ${aside}. You will need to enter your settings again.`);
  }
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});
