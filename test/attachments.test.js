import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { normalizeMessages } from '../server/app.js';
import { AttachmentError, toAnthropicMessage, toOpenAIMessage, validateAttachments } from '../server/attachments.js';
import { ProviderError } from '../server/errors.js';
import { createMockAnthropic, listen, readEvents, startApp, textTurn } from './helpers/harness.js';

// 1x1 transparent PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const tally = () => ({ chars: 0, count: 0, b64: 0 });

test('validateAttachments accepts images, pdfs and text and sanitizes names', () => {
  const out = validateAttachments(
    [
      { kind: 'image', name: 'a\u0000b.png', mediaType: 'image/png', data: PNG },
      { kind: 'pdf', name: 'doc.pdf', data: PNG },
      { kind: 'text', name: 'n.txt', text: 'hello' },
    ],
    tally(),
  );
  assert.equal(out[0].name, 'ab.png');
  assert.equal(out[1].mediaType, 'application/pdf');
  assert.deepEqual(out[2], { kind: 'text', name: 'n.txt', text: 'hello' });
});

test('validateAttachments rejects bad input', () => {
  const bad = [
    [{ kind: 'image', name: 'x', mediaType: 'image/svg+xml', data: PNG }],
    [{ kind: 'image', name: 'x', mediaType: 'image/png', data: 'not base64!!' }],
    [{ kind: 'image', name: 'x', mediaType: 'image/png', data: 'A'.repeat(8_000_000) }], // ~6 MB > 5 MB
    [{ kind: 'pdf', name: 'x', data: 'A'.repeat(15_000_000) }], // ~11 MB > 10 MB
    [{ kind: 'text', name: 'x', text: '' }],
    [{ kind: 'text', name: 'x', text: 'a'.repeat(200_001) }],
    [{ kind: 'exe', name: 'x', data: PNG }],
    [null],
    Array.from({ length: 9 }, () => ({ kind: 'text', name: 'x', text: 'a' })),
  ];
  for (const list of bad) assert.throws(() => validateAttachments(list, tally()), AttachmentError);
  assert.throws(() => validateAttachments('nope', tally()), AttachmentError);
});

test('normalizeMessages keeps attachments, merges them across consecutive user turns, allows attachment-only messages', () => {
  const out = normalizeMessages([
    { role: 'user', content: 'look', attachments: [{ kind: 'image', name: 'a.png', mediaType: 'image/png', data: PNG }] },
    { role: 'user', content: '', attachments: [{ kind: 'text', name: 'b.txt', text: 'B' }] },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].content, 'look');
  assert.deepEqual(out[0].attachments.map((a) => a.name), ['a.png', 'b.txt']);
  assert.equal(normalizeMessages([{ role: 'user', content: '', attachments: [{ kind: 'text', name: 'x', text: 'y' }] }]).length, 1);
});

test('normalizeMessages: attachments only on user messages; provider capabilities are enforced', () => {
  assert.throws(() => normalizeMessages([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b', attachments: [] }, { role: 'user', content: 'c' }]), /Only user/);
  const pdf = [{ role: 'user', content: 'x', attachments: [{ kind: 'pdf', name: 'a.pdf', data: PNG }] }];
  assert.throws(() => normalizeMessages(pdf, { pdf: false }), /PDF/);
  assert.equal(normalizeMessages(pdf, { pdf: true }).length, 1);
  const img = [{ role: 'user', content: 'x', attachments: [{ kind: 'image', name: 'a.png', mediaType: 'image/png', data: PNG }] }];
  assert.throws(() => normalizeMessages(img, { vision: false }), /images/);
});

test('toAnthropicMessage builds image/document/text blocks, images first, text last', () => {
  const msg = toAnthropicMessage({
    role: 'user',
    content: 'What is this?',
    attachments: [
      { kind: 'image', name: 'a.png', mediaType: 'image/png', data: PNG },
      { kind: 'pdf', name: 'd.pdf', mediaType: 'application/pdf', data: PNG },
      { kind: 'text', name: 'n.txt', text: 'notes' },
    ],
  });
  assert.deepEqual(msg.content.map((b) => b.type), ['image', 'document', 'text', 'text']);
  assert.deepEqual(msg.content[0].source, { type: 'base64', media_type: 'image/png', data: PNG });
  assert.equal(msg.content[1].source.media_type, 'application/pdf');
  assert.match(msg.content[2].text, /\[Attached file: n\.txt\][\s\S]*notes/);
  assert.equal(msg.content[3].text, 'What is this?');
  // already-structured content (agent tool results) passes through untouched
  const blocks = [{ type: 'tool_result', tool_use_id: 'x', content: 'y' }];
  assert.deepEqual(toAnthropicMessage({ role: 'user', content: blocks }).content, blocks);
  assert.deepEqual(toAnthropicMessage({ role: 'user', content: 'plain' }), { role: 'user', content: 'plain' });
});

test('toOpenAIMessage sends images as data URLs, inlines text files, refuses PDFs', () => {
  const msg = toOpenAIMessage({
    role: 'user',
    content: 'Describe',
    attachments: [{ kind: 'image', name: 'a.png', mediaType: 'image/png', data: PNG }, { kind: 'text', name: 'n.txt', text: 'notes' }],
  });
  assert.equal(msg.content[0].type, 'text');
  assert.match(msg.content[0].text, /notes[\s\S]*Describe/);
  assert.equal(msg.content[1].image_url.url, `data:image/png;base64,${PNG}`);
  assert.throws(() => toOpenAIMessage({ role: 'user', content: 'x', attachments: [{ kind: 'pdf', name: 'a.pdf', data: PNG }] }), ProviderError);
  assert.deepEqual(toOpenAIMessage({ role: 'user', content: 'x' }), { role: 'user', content: 'x' });
});

/* ------------------------------------------------------------- end to end */
let app;
let anthropic;
let openai;
let lastOpenAI;

before(async () => {
  anthropic = await createMockAnthropic(() => textTurn('seen'));
  openai = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      lastOpenAI = JSON.parse(raw);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  const openaiUrl = await listen(openai);
  process.env.CUSTOM_BASE_URL = `${openaiUrl}/v1`;
  app = await startApp();
});
after(() => { app.close(); anthropic.close(); openai.closeAllConnections?.(); openai.close(); });
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = `sk-ant-${'t'.repeat(30)}`;
  process.env.ANTHROPIC_BASE_URL = anthropic.url;
  anthropic.requests.length = 0;
});

test('end to end: an image and a PDF reach Anthropic as image and document blocks', async () => {
  const res = await app.post('/api/chat', {
    provider: 'anthropic', model: 'm',
    messages: [{ role: 'user', content: 'Summarize', attachments: [
      { kind: 'image', name: 'a.png', mediaType: 'image/png', data: PNG },
      { kind: 'pdf', name: 'd.pdf', data: PNG },
    ] }],
  });
  assert.equal((await readEvents(res)).text, 'seen');
  const content = anthropic.requests[0].body.messages[0].content;
  assert.deepEqual(content.map((b) => b.type), ['image', 'document', 'text']);
});

test('end to end: an image reaches an OpenAI-compatible provider as image_url; a PDF is refused with 400', async () => {
  const ok = await app.post('/api/chat', {
    provider: 'custom', model: 'vision-model',
    messages: [{ role: 'user', content: 'What is it?', attachments: [{ kind: 'image', name: 'a.png', mediaType: 'image/png', data: PNG }] }],
  });
  assert.equal((await readEvents(ok)).text, 'ok');
  const userMsg = lastOpenAI.messages.find((m) => m.role === 'user');
  assert.equal(userMsg.content[1].type, 'image_url');

  const pdf = await app.post('/api/chat', {
    provider: 'custom', model: 'm',
    messages: [{ role: 'user', content: 'x', attachments: [{ kind: 'pdf', name: 'd.pdf', data: PNG }] }],
  });
  assert.equal(pdf.status, 400);
  assert.match((await pdf.json()).error, /PDF/);
});

test('a 12 MB-class chat body is accepted, an absurd one is not', async () => {
  const big = 'A'.repeat(6_000_000); // ~4.5 MB decoded, under the 5 MB image limit
  const res = await app.post('/api/chat', {
    provider: 'anthropic', model: 'm',
    messages: [{ role: 'user', content: 'x', attachments: [{ kind: 'image', name: 'big.png', mediaType: 'image/png', data: big }] }],
  });
  assert.equal(res.status, 200);
  await res.text();
  // The server may answer 413 or cut the connection while the client is still uploading: both mean "refused".
  const huge = await fetch(`${app.base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'demo', pad: 'x'.repeat(27_000_000), messages: [] }) })
    .then((r) => r.status, () => 'connection closed');
  assert.ok(huge === 413 || huge === 'connection closed', String(huge));
});

/* -------------------------------------------------------------------- PWA */
test('PWA: manifest, service worker and icons are served and consistent', async () => {
  const mres = await fetch(`${app.base}/manifest.webmanifest`);
  assert.equal(mres.status, 200);
  assert.match(mres.headers.get('content-type'), /manifest\+json/);
  const manifest = await mres.json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  const sizes = manifest.icons.map((i) => i.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
  for (const icon of manifest.icons) {
    const r = await fetch(app.base + icon.src);
    assert.equal(r.status, 200, icon.src);
    assert.equal(r.headers.get('content-type'), 'image/png');
  }
  const sw = await fetch(`${app.base}/sw.js`);
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type'), /javascript/);
  assert.match(await sw.text(), /startsWith\('\/api\/'\)/); // the API is never cached
  assert.match(await (await fetch(`${app.base}/`)).text(), /rel="manifest"/);
});

test('PWA: every file the service worker pre-caches actually exists', async () => {
  const src = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const list = src.match(/const SHELL = \[([\s\S]*?)\];/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  assert.ok(list.length > 10);
  for (const p of list) assert.equal((await fetch(app.base + p)).status, 200, p);
});
