import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Load .env (if present). Real environment variables always win.
try {
  process.loadEnvFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env'));
} catch {
  /* no .env file: that's fine, use the process environment */
}

const { createApp } = await import('./app.js');
const { listProviders } = await import('./providers/index.js');
const { exposureProblem } = await import('./exposure.js');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const problem = exposureProblem({ host: HOST, token: process.env.SKY_ACCESS_TOKEN, allowOpen: process.env.SKY_ALLOW_OPEN === '1' });
if (problem) {
  console.error(`\n  ${problem}\n`);
  process.exit(1);
}

const server = createApp();
server.listen(PORT, HOST, () => {
  console.log(`\n  Sky is running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}\n`);
  const ready = listProviders().filter((p) => p.configured() && !p.info().local).map((p) => p.id);
  console.log(ready.length ? `  Configured providers: ${ready.join(', ')}` : '  No provider configured yet: only the offline demo is available.');
  console.log('  See .env.example to add an API key.\n');

  if (process.env.SKY_ALLOW_OPEN === '1' && !process.env.SKY_ACCESS_TOKEN) {
    console.warn('  WARNING: running without SKY_ACCESS_TOKEN on a network address (SKY_ALLOW_OPEN=1).\n');
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
