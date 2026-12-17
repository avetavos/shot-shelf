// The whole config (secrets included) is one file encrypted with safeStorage, whose key lives in the macOS Keychain.
const fs = require('node:fs/promises');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { EMPTY_CONFIG, normalizeConfig } = require('./providers');

const file = () => path.join(app.getPath('userData'), 'config.bin');

async function load() {
  let encrypted;
  try {
    encrypted = await fs.readFile(file());
  } catch (e) {
    if (e.code === 'ENOENT') return structuredClone(EMPTY_CONFIG);
    throw e;
  }
  const { result } = await safeStorage.decryptStringAsync(encrypted);
  return normalizeConfig(JSON.parse(result)); // also upgrades configs saved by older versions
}

let saving = Promise.resolve();

/** Saves run one at a time so two can never interleave writes to the temp file. */
function save(config) {
  saving = saving.then(() => write(config), () => write(config));
  return saving;
}

async function write(config) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Secure storage (Keychain) is not available');
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(config));
  const tmp = `${file()}.tmp`;
  await fs.writeFile(tmp, encrypted, { mode: 0o600 });
  await fs.rename(tmp, file()); // atomic: a failed write never clobbers the saved config
}

/** Keep an unreadable file for recovery instead of letting the next save overwrite it. */
async function setAside() {
  const aside = `${file()}.unreadable-${Date.now()}`;
  await fs.rename(file(), aside).catch(() => {});
  return aside;
}

module.exports = { load, save, setAside };
