import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { createZip, crc32 } from '../server/zip.js';
import { createWorkspace } from '../server/tools/workspace.js';
import { createMockAnthropic, readEvents, startApp, textTurn } from './helpers/harness.js';

const FAKE_KEY = `sk-ant-${'t'.repeat(30)}`;
let app;
let mock;
let dir;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'sky-builder-'));
  process.env.SKY_WORKSPACE = dir;
  mock = await createMockAnthropic(() => textTurn('ok'));
  app = await startApp();
});
after(async () => {
  app.close();
  mock.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = FAKE_KEY;
  process.env.ANTHROPIC_BASE_URL = mock.url;
  delete process.env.SKY_ACCESS_TOKEN;
  mock.requests.length = 0;
});

const chat = (body) =>
  app.post('/api/chat', { provider: 'anthropic', model: 'test-model', messages: [{ role: 'user', content: 'make a game' }], ...body });

test('Builder mode adds the builder prompt and the file tools; normal chat does not', async () => {
  const out = await readEvents(await chat({ builder: true }));
  assert.ok(out.done);
  const first = mock.requests[0].body;
  assert.match(first.system, /BUILDER MODE/);
  assert.match(first.system, /Minecraft/);
  assert.ok(first.tools.some((t) => t.name === 'write_file'));

  mock.requests.length = 0;
  await readEvents(await chat({}));
  assert.doesNotMatch(mock.requests[0].body.system, /BUILDER MODE/);
  assert.equal(mock.requests[0].body.tools, undefined);
});

test('builder must be a boolean true to count', async () => {
  await readEvents(await chat({ builder: 'yes' }));
  assert.doesNotMatch(mock.requests[0].body.system, /BUILDER MODE/);
});

test('zip writer: known CRC, entries readable back', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const zip = createZip([
    { name: 'a/hello.txt', data: Buffer.from('hello hello hello hello hello hello') },
    { name: 'b.bin', data: Buffer.from([1, 2, 3]) },
  ]);
  const eocd = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocd), 0x06054b50);
  assert.equal(zip.readUInt16LE(eocd + 10), 2);
  // first local entry
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  const method = zip.readUInt16LE(8);
  const csize = zip.readUInt32LE(18);
  const nlen = zip.readUInt16LE(26);
  assert.equal(zip.subarray(30, 30 + nlen).toString(), 'a/hello.txt');
  const body = zip.subarray(30 + nlen, 30 + nlen + csize);
  assert.equal((method === 8 ? inflateRawSync(body) : body).toString(), 'hello hello hello hello hello hello');
});

test('GET /api/files.zip downloads a project folder', async () => {
  const ws = createWorkspace(dir);
  await ws.write('proj/index.html', '<h1>hi</h1>');
  await ws.write('proj/src/a.js', 'console.log(1)');
  await ws.write('other/x.txt', 'x');
  const res = await fetch(`${app.base}/api/files.zip?dir=proj`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.match(res.headers.get('content-disposition'), /proj\.zip/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.readUInt16LE(buf.length - 22 + 10), 2); // only the 2 files of proj/
  assert.ok(buf.includes(Buffer.from('src/a.js')));
  assert.ok(!buf.includes(Buffer.from('other/x.txt')));

  assert.equal((await fetch(`${app.base}/api/files.zip?dir=..%2F..`)).status, 400);
  assert.equal((await fetch(`${app.base}/api/files.zip?dir=nope`)).status, 404);
});

async function makePreview(files) {
  const r = await app.post('/api/preview', { files });
  return { r, body: await r.json() };
}

test('preview: serves a sandboxed snapshot with a locked-down CSP', async () => {
  const { r, body } = await makePreview({ 'index.html': '<script src="game.js"></script>', 'game.js': 'window.x=1' });
  assert.equal(r.status, 200);
  assert.match(body.url, /^\/preview\/[0-9a-f]{32}\/index\.html$/);

  const page = await fetch(`${app.base}${body.url}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /^sandbox allow-scripts/);
  assert.doesNotMatch(csp, /allow-same-origin/);
  assert.match(csp, /connect-src [\w.:-]+\/preview\/[0-9a-f]{32}\//);
  assert.equal(page.headers.get('x-frame-options'), null);
  assert.match(csp, /frame-ancestors 'self'/);

  const js = await fetch(`${app.base}${body.url.replace('index.html', 'game.js')}`);
  assert.equal(await js.text(), 'window.x=1');
  assert.match(js.headers.get('content-type'), /javascript/);
});

test('preview: unknown tokens, traversal and bad input are refused', async () => {
  const { body } = await makePreview({ 'index.html': '<p>x</p>', 'secret/../../x': 'no' }).catch(() => ({ body: null }));
  assert.equal(body?.url, undefined);

  const ok = (await makePreview({ 'index.html': '<p>x</p>' })).body.url;
  const token = ok.split('/')[2];
  assert.equal((await fetch(`${app.base}/preview/${'0'.repeat(32)}/index.html`)).status, 404);
  assert.equal((await fetch(`${app.base}/preview/${token}/..%2Fapp.js`)).status, 404);
  assert.equal((await fetch(`${app.base}/preview/${token}/nope.js`)).status, 404);
  assert.equal((await fetch(`${app.base}/preview/short/index.html`)).status, 404);

  assert.equal((await makePreview({ 'readme.txt': 'no html here' })).r.status, 400);
  assert.equal((await makePreview({ '../evil.html': '<p>' })).r.status, 400);
  assert.equal((await makePreview({ 'index.html': 5 })).r.status, 400);
});

test('preview: creating one needs the access token, viewing needs the unguessable link', async () => {
  process.env.SKY_ACCESS_TOKEN = 'a-long-enough-token';
  const denied = await fetch(`${app.base}/api/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ files: { 'index.html': 'x' } }) });
  assert.equal(denied.status, 401);
  const made = await fetch(`${app.base}/api/preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-long-enough-token' },
    body: JSON.stringify({ files: { 'index.html': '<b>hi</b>' } }),
  });
  assert.equal(made.status, 200);
  const { url } = await made.json();
  assert.equal((await fetch(`${app.base}${url}`)).status, 200); // iframes cannot send headers
});

test('preview: workspace folder snapshot', async () => {
  const ws = createWorkspace(dir);
  await ws.write('game/index.html', '<canvas></canvas>');
  await ws.write('game/main.js', 'let a=1');
  const r = await app.post('/api/preview', { dir: 'game' });
  assert.equal(r.status, 200);
  const { url } = await r.json();
  assert.equal(await (await fetch(`${app.base}${url}`)).text(), '<canvas></canvas>');
  assert.equal((await app.post('/api/preview', { dir: '../..' })).status, 400);
});
