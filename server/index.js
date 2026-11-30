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

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const server = createApp();
server.listen(PORT, HOST, () => {
  console.log(`\n  Sky is running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}\n`);
  const ready = listProviders().filter((p) => p.configured() && !p.info().local).map((p) => p.id);
  console.log(ready.length ? `  Configured providers: ${ready.join(', ')}` : '  No provider configured yet: only the offline demo is available.');
  console.log('  See .env.example to add an API key.\n');

  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
  if (!loopback && !process.env.SKY_ACCESS_TOKEN) {
    console.warn('  WARNING: Sky is reachable from the network and SKY_ACCESS_TOKEN is not set.');
    console.warn('  Anyone who can reach this port can spend your API credits. Set SKY_ACCESS_TOKEN.\n');
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
