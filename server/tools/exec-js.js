import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isSea } from '../paths.js';

/** Name of Node's permission-model flag for the running version. */
export function permissionFlag(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  const stable = major >= 24 || (major === 23 && minor >= 5) || (major === 22 && minor >= 13);
  return stable ? '--permission' : '--experimental-permission';
}

/** The permission model is only relied on where it is stable (Node 22.13+, 23.5+, 24+). */
// Inside Sky.exe process.execPath is the app itself, so it cannot be used to spawn a plain Node.
export const codeExecSupported = (version = process.versions.node) => !isSea() && permissionFlag(version) === '--permission';

/**
 * Run a JavaScript snippet in a separate Node process:
 *  - Node permission model: no file system, no child processes, no workers
 *  - empty environment (no API keys), throwaway working directory
 *  - hard timeout, memory cap and output cap
 *
 * This is NOT a full sandbox: Node 22 cannot restrict network access, so the code can still
 * make network requests. See the README ("Security") before exposing it to other people.
 */
export async function runJavaScript(code, { timeoutMs = 10_000, maxOutput = 20_000 } = {}) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('code must be a non-empty string');
  if (code.length > 50_000) throw new Error('code is too long (max 50,000 characters)');

  const cwd = await mkdtemp(path.join(os.tmpdir(), 'sky-exec-'));
  try {
    return await new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [permissionFlag(), '--max-old-space-size=256', '-e', code],
        { cwd, env: { NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
      );

      let stdout = '';
      let stderr = '';
      let truncated = false;
      let timedOut = false;

      const append = (which) => (chunk) => {
        const text = chunk.toString('utf8');
        if (which === 'out') stdout += text;
        else stderr += text;
        if (stdout.length + stderr.length > maxOutput) {
          truncated = true;
          child.kill('SIGKILL');
        }
      };
      child.stdout.on('data', append('out'));
      child.stderr.on('data', append('err'));

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ stdout, stderr: `${stderr}${err.message}`, exitCode: -1, timedOut, truncated });
      });
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        resolve({
          stdout: stdout.slice(0, maxOutput),
          stderr: stderr.slice(0, maxOutput),
          exitCode,
          timedOut,
          truncated,
        });
      });
    });
  } finally {
    rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}
