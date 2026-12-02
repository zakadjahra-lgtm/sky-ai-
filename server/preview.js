import crypto from 'node:crypto';
import path from 'node:path';

// Live preview of generated web projects (HTML/CSS/JS games, Three.js scenes, SVG...).
// A snapshot of the files is kept in memory under a random, short-lived token and served from
// /preview/<token>/... with a CSP `sandbox` (no same-origin access to Sky) and no network except the snapshot.

const TTL_MS = 60 * 60 * 1000;
const MAX_SNAPSHOTS = 20;
const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 8_000_000;
const snapshots = new Map();

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.obj': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};

function sweep() {
  const now = Date.now();
  for (const [token, s] of snapshots) if (s.expires < now) snapshots.delete(token);
  while (snapshots.size >= MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value);
}

export function cleanPreviewPath(name) {
  if (typeof name !== 'string' || !name || name.length > 200 || name.includes('\0') || name.includes('\\')) return null;
  const parts = name.replace(/^\.\//, '').split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return parts.join('/');
}

/** files: [{ name, data: Buffer }] -> { token, entry }. Throws Error with a user-facing message. */
export function createPreview(files) {
  if (!Array.isArray(files) || !files.length) throw new Error('Nothing to preview');
  if (files.length > MAX_FILES) throw new Error('Too many files to preview');
  const map = new Map();
  let total = 0;
  for (const f of files) {
    const name = cleanPreviewPath(f.name);
    if (!name) throw new Error('Invalid file name');
    total += f.data.length;
    if (total > MAX_TOTAL_BYTES) throw new Error('Project is too large to preview');
    map.set(name, f.data);
  }
  const entry = map.has('index.html')
    ? 'index.html'
    : [...map.keys()].sort((a, b) => a.split('/').length - b.split('/').length).find((n) => /\.html?$/i.test(n));
  if (!entry) throw new Error('No HTML file to preview');
  sweep();
  const token = crypto.randomBytes(16).toString('hex');
  snapshots.set(token, { files: map, expires: Date.now() + TTL_MS });
  return { token, entry };
}

export function previewCsp(host, token) {
  const connect = /^[\w.:[\]-]+$/.test(host || '') ? `${host}/preview/${token}/` : "'none'";
  const cdn = 'https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com';
  return [
    'sandbox allow-scripts allow-pointer-lock allow-modals allow-forms',
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${cdn}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    `connect-src ${connect}`,
    "worker-src blob:",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/** Returns { status, headers, body } for GET /preview/<token>/<path>. */
export function servePreview(pathname, host) {
  const m = /^\/preview\/([0-9a-f]{32})(?:\/(.*))?$/.exec(pathname);
  if (!m) return { status: 404 };
  const snap = snapshots.get(m[1]);
  if (!snap || snap.expires < Date.now()) return { status: 404 };
  let rel;
  try {
    rel = decodeURIComponent(m[2] || '') || 'index.html';
  } catch {
    return { status: 400 };
  }
  rel = cleanPreviewPath(rel);
  if (!rel) return { status: 404 };
  let data = snap.files.get(rel);
  if (!data && rel === 'index.html') {
    const first = [...snap.files.keys()].find((n) => /\.html?$/i.test(n));
    if (first) data = snap.files.get(first);
  }
  if (!data) return { status: 404 };
  return {
    status: 200,
    body: data,
    headers: {
      'content-type': TYPES[path.extname(rel).toLowerCase()] || 'application/octet-stream',
      'content-length': data.length,
      'content-security-policy': previewCsp(host, m[1]),
      'cache-control': 'no-store',
    },
  };
}
