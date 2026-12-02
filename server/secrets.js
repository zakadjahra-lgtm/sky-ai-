import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { baseDir } from './paths.js';

// Keys typed into Sky's Settings are stored server-side in a small file next to the app (never in the browser,
// never returned by the API). This is plain text protected only by the operating system's file permissions
// (mode 0600 on Linux/macOS), exactly like a .env file.

export const secretsFile = () => process.env.SKY_SECRETS_FILE || path.join(baseDir(), '.sky-keys.json');
export const keysEditable = () => process.env.SKY_LOCK_KEYS !== '1';

const saved = new Map(); // ENV_NAME -> value that came from the secrets file

function readFileKeys() {
  try {
    const obj = JSON.parse(readFileSync(secretsFile(), 'utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

function writeFileKeys(obj) {
  const file = secretsFile();
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* not supported on this platform */ }
  renameSync(tmp, file);
}

/** At startup: put saved keys into process.env unless the real environment (or .env) already sets them. */
export function loadSavedKeys(allowedNames) {
  const obj = readFileKeys();
  for (const name of allowedNames) {
    if (typeof obj[name] === 'string' && obj[name] && !process.env[name]) {
      process.env[name] = obj[name];
      saved.set(name, obj[name]);
    }
  }
}

export const validateKey = (key) =>
  typeof key === 'string' && key.length >= 8 && key.length <= 400 && /^[\x21-\x7e]+$/.test(key); // printable, no spaces

export function saveKey(name, key) {
  if (!validateKey(key)) throw new Error('That does not look like an API key (no spaces, 8-400 characters).');
  const obj = readFileKeys();
  obj[name] = key;
  writeFileKeys(obj);
  process.env[name] = key;
  saved.set(name, key);
}

export function removeKey(name) {
  const obj = readFileKeys();
  if (name in obj) {
    delete obj[name];
    if (Object.keys(obj).length) writeFileKeys(obj);
    else if (existsSync(secretsFile())) writeFileKeys({});
  }
  if (saved.get(name) === process.env[name]) delete process.env[name];
  saved.delete(name);
}

/** 'saved' = typed in Settings, 'env' = from .env / environment, null = no key. */
export function keySource(name) {
  if (!name || !process.env[name]) return null;
  return saved.get(name) === process.env[name] ? 'saved' : 'env';
}
