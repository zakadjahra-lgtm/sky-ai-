import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sea from 'node:sea';

/** True when running inside the single-file Sky.exe (Node single executable application). */
export function isSea() {
  try {
    return Boolean(sea.isSea && sea.isSea());
  } catch {
    return false;
  }
}

/**
 * Folder that holds user data (.env, workspace/).
 * - Sky.exe: the folder that contains the exe
 * - from source: the project root
 */
export function baseDir() {
  if (isSea()) return path.dirname(process.execPath);
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}
