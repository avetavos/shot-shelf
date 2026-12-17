const { app, BrowserWindow, ipcMain, dialog, clipboard, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { rmSync } = require('node:fs');
const config = require('./config');
const { EMPTY_CONFIG, asFolder, normalizeConfig, shottrCanEdit, editedKey, mimeOf, baseName, s3Complete, s3 } = require('./providers');

let current = structuredClone(EMPTY_CONFIG);
let editing = null; // { key, s3, file, mtimeMs, clipHash } for the image currently open in Shottr
const tempDirs = [];

/** The clipboard image as PNG bytes, or null. Electron 45's clipboard is async and W3C-style (no readImage). */
async function clipboardPng() {
  for (const item of await clipboard.read()) {
    if (item.types.includes('image/png')) return Buffer.from(await (await item.getType('image/png')).arrayBuffer());
  }
  return null;
}

/** Fingerprint of the clipboard image, so a save can tell a fresh ⌘C from whatever was there before. */
const fingerprint = (png) => (png ? createHash('sha256').update(png).digest('hex') : '');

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
  const next = { key, s3: c, file, mtimeMs: (await fs.stat(file)).mtimeMs, clipHash: fingerprint(await clipboardPng()) };
  try {
    await promisify(execFile)('open', ['-a', 'Shottr', file]);
  } catch {
    throw new Error('Could not open Shottr. Is it installed in /Applications?');
  }
  editing = next; // only once Shottr really has it, so a failed open leaves an earlier edit intact
});

/** The edited image: Shottr's own save into the temp file if there was one (⌘S), else the clipboard (⌘C). */
async function editedImage(edit) {
  const stat = await fs.stat(edit.file).catch(() => null);
  if (stat && stat.mtimeMs !== edit.mtimeMs) return { bytes: await fs.readFile(edit.file), type: mimeOf(edit.file) };
  const png = await clipboardPng();
  if (!png) throw new Error('No edited image found. In Shottr, press ⌘C to copy the result first.');
  if (fingerprint(png) === edit.clipHash) {
    throw new Error('The clipboard still holds the image from before you started editing. In Shottr, press ⌘C first.');
  }
  return { bytes: png, type: 'image/png' };
}

/** Upload the edited image (taken from the clipboard) over the original or as a new file. Returns the key, or null if cancelled. */
ipcMain.handle('shot:save-edit', async (e, mode) => {
  const edit = editing;
  if (!edit) throw new Error('Nothing is being edited');
  // The save must land where the edit came from: refuse if bucket, keys or endpoint changed meanwhile.
  if (JSON.stringify(edit.s3) !== JSON.stringify(current.s3)) {
    throw new Error('S3 settings changed since this edit started. Start the edit again.');
  }
  const c = edit.s3;
  const key = insideRoot(edit.key);
  const src = await editedImage(edit);
  const img = nativeImage.createFromBuffer(src.bytes);
  const overwrite = mode === 'overwrite';
  const original = mimeOf(key);
  let body = src.bytes;
  let type = src.type;
  if (overwrite && type !== original) {
    if (original !== 'image/jpeg') throw new Error(`Can't overwrite a ${original} with a ${type}. Save it as a new copy instead.`);
    body = img.toJPEG(90); // keep the original's format when replacing it
    type = original;
  }
  const target = overwrite ? key : editedKey(key, new Date(), type === 'image/jpeg' ? 'jpg' : type.split('/')[1]);
  const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(e.sender), {
    type: 'question',
    ...(img.isEmpty() ? {} : { icon: img.resize({ width: 256 }) }),
    buttons: [overwrite ? 'Overwrite' : 'Save', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: overwrite ? `Overwrite ${baseName(key)} with this image?` : `Save this image as ${baseName(target)}?`,
    detail: overwrite
      ? `The original in bucket ${c.bucket} will be replaced. This can't be undone.`
      : `It goes next to the original, in ${key.slice(0, key.lastIndexOf('/') + 1) || 'the bucket root'}.`,
  });
  if (response !== 0) return null;
  await s3.upload(c, target, body, type);
  if (editing === edit) editing = null;
  return target;
});

ipcMain.handle('shot:cancel-edit', () => {
  editing = null;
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
