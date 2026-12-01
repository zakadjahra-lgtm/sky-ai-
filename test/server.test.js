import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, normalizeMessages } from '../server/app.js';

/* A fake key built at runtime so no key-shaped literal lives in the repo. */
const FAKE_KEY = `sk-${'t'.repeat(32)}`;

let app;
let base;
let upstream;
let upstreamBase;
let lastUpstream;

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(e);
  res.end();
};

before(async () => {
  // Fake upstream that speaks both the OpenAI and Anthropic wire formats.
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      lastUpstream = { url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };

      if (req.url === '/v1/chat/completions') {
        if (lastUpstream.body.model === 'boom') {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${req.headers.authorization}` } }));
        }
        return sse(res, [
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'lo' } }] })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      }
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ data: [{ id: 'm-b' }, { id: 'm-a' }] }));
      }
      if (req.url === '/anthropic/v1/messages') {
        return sse(res, [
          `event: message_start\ndata: ${JSON.stringify({ type: 'message_start' })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Bon' } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'jour' } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
        ]);
      }
      res.writeHead(404);
      res.end();
    });
  });
  upstreamBase = await listen(upstream);

  app = createApp();
  base = await listen(app);
});

after(() => {
  app.close();
  upstream.close();
  app.closeAllConnections?.();
});

beforeEach(() => {
  for (const k of [
    'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CUSTOM_BASE_URL', 'CUSTOM_API_KEY',
    'CUSTOM_MODEL', 'SKY_ACCESS_TOKEN', 'SKY_RATE_LIMIT', 'OPENAI_BASE_URL',
  ]) delete process.env[k];
  lastUpstream = null;
});

const post = (path, body, headers = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

async function readStream(res) {
  const text = await res.text();
  const events = text.split('\n\n').filter(Boolean).map((b) => JSON.parse(b.replace(/^data: /, '')));
  return { events, text: events.filter((e) => e.delta).map((e) => e.delta).join(''), done: events.some((e) => e.done), error: events.find((e) => e.error)?.error };
}

test('health endpoint and security headers', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, authRequired: false });
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('serves the UI and the Sky image; blocks path traversal', async () => {
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /<title>Sky<\/title>/);

  const img = await fetch(`${base}/assets/sky.png`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');

  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fserver/app.js', '/js/../../.env']) {
    const res = await fetch(base + p);
    assert.ok([400, 404].includes(res.status), `${p} -> ${res.status}`);
  }
});

test('providers list never exposes API keys', async () => {
  process.env.OPENAI_API_KEY = FAKE_KEY;
  const res = await fetch(`${base}/api/providers`);
  const text = await res.text();
  assert.ok(!text.includes(FAKE_KEY));
  const openai = JSON.parse(text).providers.find((p) => p.id === 'openai');
  assert.equal(openai.configured, true);
});

test('demo provider streams a Markdown answer end to end', async () => {
  const res = await post('/api/chat', { provider: 'demo', messages: [{ role: 'user', content: 'hello there' }] });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const out = await readStream(res);
  assert.ok(out.done);
  assert.match(out.text, /Sky demo mode/);
  assert.match(out.text, /hello there/);
});

test('validation: unknown provider, bad messages, bad temperature, bad model, wrong content type', async () => {
  assert.equal((await post('/api/chat', { provider: 'nope', messages: [{ role: 'user', content: 'x' }] })).status, 400);
  assert.equal((await post('/api/chat', { provider: 'demo', messages: [] })).status, 400);
  assert.equal((await post('/api/chat', { provider: 'demo', messages: [{ role: 'system', content: 'x' }] })).status, 400);
  assert.equal((await post('/api/chat', { provider: 'demo', temperature: 9, messages: [{ role: 'user', content: 'x' }] })).status, 400);
  assert.equal((await post('/api/chat', { provider: 'demo', model: 'a b;rm -rf', messages: [{ role: 'user', content: 'x' }] })).status, 400);
  const res = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(res.status, 415);
});

test('an unconfigured provider is refused with a helpful message', async () => {
  const res = await post('/api/chat', { provider: 'openai', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not configured/);
});

test('cross-origin POST is rejected', async () => {
  const res = await post('/api/chat', { provider: 'demo', messages: [{ role: 'user', content: 'x' }] }, { origin: 'https://evil.example' });
  assert.equal(res.status, 403);
});

test('access token is enforced when SKY_ACCESS_TOKEN is set', async () => {
  process.env.SKY_ACCESS_TOKEN = 'letmein-123456';
  assert.equal((await fetch(`${base}/api/providers`)).status, 401);
  assert.equal((await post('/api/chat', { provider: 'demo', messages: [{ role: 'user', content: 'x' }] })).status, 401);
  assert.equal((await fetch(`${base}/api/providers`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await fetch(`${base}/api/providers`, { headers: { authorization: 'Bearer letmein-123456' } })).status, 200);
  assert.equal((await (await fetch(`${base}/api/health`)).json()).authRequired, true);
});

test('rate limiting kicks in', async () => {
  process.env.SKY_RATE_LIMIT = '2';
  process.env.SKY_TRUST_PROXY = '1';
  // A unique client IP gives this test its own bucket, independent of other tests.
  const fresh = createApp();
  const url = await listen(fresh);
  const call = () => fetch(`${url}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.77' }, body: JSON.stringify({ provider: 'nope', messages: [] }) });
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await call()).status);
  fresh.close();
  delete process.env.SKY_TRUST_PROXY;
  assert.deepEqual(codes.slice(0, 2), [400, 400]);
  assert.ok(codes.includes(429), `codes: ${codes}`);
});

test('OpenAI-compatible adapter: streams, sends key + system prompt + temperature', async () => {
  process.env.CUSTOM_BASE_URL = `${upstreamBase}/v1`;
  process.env.CUSTOM_API_KEY = FAKE_KEY;
  const res = await post('/api/chat', {
    provider: 'custom', model: 'my-model', system: 'Be brief.', temperature: 0.3,
    messages: [{ role: 'user', content: 'Hi' }],
  });
  const out = await readStream(res);
  assert.equal(out.text, 'Hello');
  assert.ok(out.done);
  assert.equal(lastUpstream.headers.authorization, `Bearer ${FAKE_KEY}`);
  assert.equal(lastUpstream.body.model, 'my-model');
  assert.equal(lastUpstream.body.temperature, 0.3);
  const msgs = lastUpstream.body.messages;
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /Sky AI/);
  assert.match(msgs[0].content, /Be brief\./);
  assert.deepEqual(msgs[1], { role: 'user', content: 'Hi' });
});

test('OpenAI-compatible adapter: lists models', async () => {
  process.env.CUSTOM_BASE_URL = `${upstreamBase}/v1`;
  const res = await fetch(`${base}/api/models?provider=custom`);
  assert.deepEqual((await res.json()).models, ['m-a', 'm-b']);
});

test('upstream errors are sanitized: the API key never leaks to the client', async () => {
  process.env.CUSTOM_BASE_URL = `${upstreamBase}/v1`;
  process.env.CUSTOM_API_KEY = FAKE_KEY;
  const res = await post('/api/chat', { provider: 'custom', model: 'boom', messages: [{ role: 'user', content: 'Hi' }] });
  const text = await res.text();
  assert.equal(res.status, 502);
  assert.ok(!text.includes(FAKE_KEY), 'key leaked in error response');
  assert.match(text, /redacted/);
});

test('unreachable provider yields a clean error', async () => {
  process.env.CUSTOM_BASE_URL = 'http://127.0.0.1:1/v1';
  const res = await post('/api/chat', { provider: 'custom', model: 'x', messages: [{ role: 'user', content: 'Hi' }] });
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /Could not reach the provider/);
});

test('Anthropic adapter: streams text deltas with the right headers and body', async () => {
  process.env.ANTHROPIC_API_KEY = FAKE_KEY;
  process.env.ANTHROPIC_BASE_URL = `${upstreamBase}/anthropic`;
  const res = await post('/api/chat', {
    provider: 'anthropic', model: 'some-model', system: 'Sys', messages: [{ role: 'user', content: 'Salut' }],
  });
  const out = await readStream(res);
  assert.equal(out.text, 'Bonjour');
  assert.ok(out.done);
  assert.equal(lastUpstream.headers['x-api-key'], FAKE_KEY);
  assert.equal(lastUpstream.headers['anthropic-version'], '2023-06-01');
  assert.match(lastUpstream.body.system, /Sky AI[\s\S]*Sys/);
  assert.equal(lastUpstream.body.stream, true);
  assert.ok(lastUpstream.body.max_tokens > 0);
  assert.deepEqual(lastUpstream.body.messages, [{ role: 'user', content: 'Salut' }]);
});

test('normalizeMessages merges consecutive turns and drops a leading assistant turn', () => {
  const out = normalizeMessages([
    { role: 'assistant', content: 'stale' },
    { role: 'user', content: 'a' },
    { role: 'user', content: 'b' },
    { role: 'assistant', content: 'c' },
    { role: 'user', content: 'd' },
  ]);
  assert.deepEqual(out, [
    { role: 'user', content: 'a\n\nb' },
    { role: 'assistant', content: 'c' },
    { role: 'user', content: 'd' },
  ]);
});

test('every chat carries the Sky AI identity (not the underlying model brand)', async () => {
  const { buildAgentSystem } = await import('../server/agent.js');
  const sys = buildAgentSystem({ userSystem: 'Be brief.', groups: [] });
  assert.match(sys, /Sky AI/);
  assert.match(sys, /marwandjahra/);
  assert.match(sys, /Never say you are ChatGPT/);
  assert.match(sys, /Be brief\./);
});
