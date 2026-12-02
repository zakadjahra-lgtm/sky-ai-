import path from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createApp } from './app.js';
import { listProviders } from './providers/index.js';
import { exposureProblem } from './exposure.js';
import { baseDir, isSea } from './paths.js';
import { loadSavedKeys } from './secrets.js';
import { readEmbeddedText } from './assets.js';

const envFile = path.join(baseDir(), '.env');
const sea = isSea();

function pause(message) {
  // Keep the console window open on Windows so the user can read the message.
  if (!sea || !process.stdin.isTTY) return process.exit(1);
  console.error(message);
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(1));
}

// First run of Sky.exe: create .env next to the exe so the user can paste a key.
if (sea && !existsSync(envFile)) {
  const example = readEmbeddedText('.env.example');
  if (example) {
    try {
      writeFileSync(envFile, example);
      console.log(`\n  First run: created ${envFile}`);
      console.log('  Add your ANTHROPIC_API_KEY there (optional: Sky runs in demo mode without it).\n');
    } catch (err) {
      console.error(`  Could not create .env: ${err.message}`);
    }
  }
}

// Load .env (if present). Real environment variables always win.
try {
  process.loadEnvFile(envFile);
} catch {
  /* no .env file: that's fine, use the process environment */
}

// Keys saved from Settings (real environment variables and .env win).
loadSavedKeys(listProviders().map((p) => p.info().keyEnv).filter(Boolean));

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const problem = exposureProblem({ host: HOST, token: process.env.SKY_ACCESS_TOKEN, allowOpen: process.env.SKY_ALLOW_OPEN === '1' });
if (problem) {
  console.error(`\n  ${problem}\n`);
  pause('  Press Enter to close.');
  if (!sea) process.exit(1);
} else {
  start();
}

function openBrowser(url) {
  if (!sea || process.platform !== 'win32' || process.env.SKY_NO_BROWSER === '1') return;
  try {
    spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
  } catch {
    /* the URL is printed anyway */
  }
}

function start() {
  const server = createApp();

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n  Port ${PORT} is already in use (is Sky already running?). Set PORT in .env to use another one.\n`);
    } else {
      console.error(`\n  Server error: ${err.message}\n`);
    }
    pause('  Press Enter to close.');
    if (!sea) process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    const url = `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`;
    console.log(`\n  Sky is running at ${url}\n`);
    const ready = listProviders().filter((p) => p.configured() && !p.info().local).map((p) => p.id);
    console.log(ready.length ? `  Configured providers: ${ready.join(', ')}` : '  No provider configured yet: only the offline demo is available.');
    console.log('  Add your API key in the page: Settings > API key (or in .env).\n');

    if (process.env.SKY_ALLOW_OPEN === '1' && !process.env.SKY_ACCESS_TOKEN) {
      console.warn('  WARNING: running without SKY_ACCESS_TOKEN on a network address (SKY_ALLOW_OPEN=1).\n');
    }
    openBrowser(url);
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => server.close(() => process.exit(0)));
  }
}
