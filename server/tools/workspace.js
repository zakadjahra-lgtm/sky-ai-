import { mkdir, readdir, readFile, realpath, rm, stat, writeFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_WRITE_BYTES = 1_000_000;
const MAX_READ_BYTES = 200_000;
const MAX_FILES = 500;
const MAX_DEPTH = 4;

export const defaultWorkspaceDir = () =>
  path.resolve(process.env.SKY_WORKSPACE || path.join(path.dirname(fileURLToPath(import.meta.url)), '../../workspace'));

/**
 * A confined folder where the assistant can create and read files.
 * Every path is validated so nothing outside the root can be touched.
 */
export function createWorkspace(rootDir = defaultWorkspaceDir()) {
  const root = path.resolve(rootDir);

  function resolveSafe(rel) {
    if (typeof rel !== 'string' || !rel.trim()) throw new Error('A file path is required');
    if (rel.length > 200 || rel.includes('\0')) throw new Error('Invalid file path');
    const clean = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) throw new Error('Absolute paths are not allowed');
    if (clean.split('/').some((part) => part === '..' || part === '')) throw new Error('Path must not contain ".." or empty segments');
    if (clean.split('/').length > MAX_DEPTH) throw new Error('Path is nested too deeply');
    const full = path.resolve(root, clean);
    if (!full.startsWith(root + path.sep)) throw new Error('Path escapes the workspace');
    return { full, rel: clean };
  }

  async function assertNoSymlink(full) {
    try {
      const info = await lstat(full);
      if (info.isSymbolicLink()) throw new Error('Symbolic links are not allowed');
      const real = await realpath(full);
      const realRoot = await realpath(root).catch(() => root);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error('Path escapes the workspace');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  async function list() {
    const out = [];
    async function walk(dir, depth) {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= MAX_FILES) return;
        const full = path.join(dir, e.name);
        if (e.isDirectory() && depth < MAX_DEPTH) await walk(full, depth + 1);
        else if (e.isFile()) {
          const info = await stat(full);
          out.push({ name: path.relative(root, full).split(path.sep).join('/'), size: info.size, mtime: info.mtimeMs });
        }
      }
    }
    await walk(root, 1);
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  async function read(rel) {
    const { full } = resolveSafe(rel);
    await assertNoSymlink(full);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) throw new Error('File not found');
    const buf = await readFile(full);
    if (buf.subarray(0, 8000).includes(0)) throw new Error('This looks like a binary file, which cannot be read as text');
    const text = buf.subarray(0, MAX_READ_BYTES).toString('utf8');
    return { text, truncated: buf.length > MAX_READ_BYTES, size: buf.length };
  }

  async function write(rel, content) {
    const { full, rel: clean } = resolveSafe(rel);
    if (typeof content !== 'string') throw new Error('content must be a string');
    if (Buffer.byteLength(content) > MAX_WRITE_BYTES) throw new Error('File too large (max 1 MB)');
    await mkdir(path.dirname(full), { recursive: true });
    await assertNoSymlink(path.dirname(full));
    await assertNoSymlink(full);
    if ((await list()).length >= MAX_FILES && !(await stat(full).catch(() => null))) throw new Error('Workspace is full');
    await writeFile(full, content, 'utf8');
    return { name: clean, size: Buffer.byteLength(content) };
  }

  async function remove(rel) {
    const { full } = resolveSafe(rel);
    await assertNoSymlink(full);
    await rm(full, { force: false });
  }

  async function locate(rel) {
    const { full, rel: clean } = resolveSafe(rel);
    await assertNoSymlink(full);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) throw new Error('File not found');
    return { full, name: clean, size: info.size };
  }

  return { root, list, read, write, remove, locate };
}
