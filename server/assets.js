import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import * as sea from 'node:sea';
import { baseDir, isSea } from './paths.js';

/**
 * Normalise a URL path ("/js/app.js") into a safe relative path ("js/app.js"),
 * or null if it is empty-segment / traversal / backslash / NUL.
 */
export function cleanRelPath(pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  if (!p.startsWith('/') || p.includes('\\') || p.includes('\0')) return null;
  const parts = p.slice(1).split('/');
  if (parts.some((s) => s === '' || s === '.' || s === '..')) return null;
  return parts.join('/');
}

/** Read a file from public/ (embedded asset in Sky.exe, otherwise from disk). Returns null if missing. */
export async function readPublic(rel) {
  if (isSea()) {
    try {
      return Buffer.from(sea.getAsset(`public/${rel}`));
    } catch {
      return null;
    }
  }
  const root = path.join(baseDir(), 'public');
  const file = path.resolve(root, rel);
  if (!file.startsWith(root + path.sep)) return null;
  try {
    const info = await stat(file);
    if (!info.isFile()) return null;
    return await readFile(file);
  } catch {
    return null;
  }
}

/** Read an embedded text asset (Sky.exe only); returns null when not embedded. */
export function readEmbeddedText(name) {
  if (!isSea()) return null;
  try {
    return sea.getAsset(name, 'utf8');
  } catch {
    return null;
  }
}
