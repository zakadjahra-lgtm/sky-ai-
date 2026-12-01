import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isPrivateAddress } from '../server/tools/net-guard.js';
import { fetchUrl, htmlToText } from '../server/tools/fetch-url.js';
import { codeExecSupported, permissionFlag, runJavaScript } from '../server/tools/exec-js.js';
import { createWorkspace } from '../server/tools/workspace.js';
import { exposureProblem } from '../server/exposure.js';
import { listen } from './helpers/harness.js';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'sky-test-'));
after(() => rm(tmp, { recursive: true, force: true }));

/* ---------------------------------------------------------------- SSRF guard */
test('isPrivateAddress covers loopback, LAN, metadata, CGNAT, IPv6 and mapped forms', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.1', '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1',
    '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', 'not-an-ip']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '93.184.216.34']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('fetchUrl refuses private targets, odd schemes and credentials', async () => {
  const bad = ['http://127.0.0.1:1/', 'http://localhost/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/',
    'file:///etc/passwd', 'ftp://example.com/', 'http://user:pw@example.com/', 'not a url'];
  for (const url of bad) {
    await assert.rejects(fetchUrl(url), undefined, url);
  }
});

test('fetchUrl: html to text, redirects, size cap, content types, http errors (private allowed only in tests)', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end('<html><head><title>Hello &amp; welcome</title><style>p{color:red}</style></head><body><script>alert(1)</script><h1>Title</h1><p>Some <b>bold</b> text &lt;3</p><ul><li>one</li><li>two</li></ul></body></html>');
    }
    if (req.url === '/redirect') { res.writeHead(302, { location: '/page' }); return res.end(); }
    if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
    if (req.url === '/big') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('a'.repeat(100_000)); }
    if (req.url === '/img') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end('x'); }
    if (req.url === '/json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"a":1}'); }
    res.writeHead(404); res.end('nope');
  });
  const base = await listen(server);
  const opt = { allowPrivate: true };
  try {

  const page = await fetchUrl(`${base}/page`, opt);
  assert.equal(page.title, 'Hello & welcome');
  assert.ok(page.text.includes('Title') && page.text.includes('Some bold text <3') && page.text.includes('- one'));
  assert.ok(!page.text.includes('alert(1)') && !page.text.includes('color:red'));

  assert.equal((await fetchUrl(`${base}/redirect`, opt)).url, `${base}/page`);
  await assert.rejects(fetchUrl(`${base}/loop`, opt), /redirects/);
  const big = await fetchUrl(`${base}/big`, { ...opt, maxChars: 1000 });
  assert.equal(big.text.length, 1000);
  assert.equal(big.truncated, true);
  const capped = await fetchUrl(`${base}/big`, { ...opt, maxBytes: 5000 });
  assert.ok(capped.text.length <= 5000 && capped.truncated);
  await assert.rejects(fetchUrl(`${base}/img`, opt), /Unsupported content type/);
  await assert.rejects(fetchUrl(`${base}/missing`, opt), /HTTP 404/);
  assert.equal((await fetchUrl(`${base}/json`, opt)).text, '{"a":1}');
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('htmlToText strips scripts/styles and decodes entities', () => {
  const { title, text } = htmlToText('<title>T</title><style>x{}</style><div>a&nbsp;b &#65; &#x42; &unknown;</div>');
  assert.equal(title, 'T');
  assert.equal(text, 'a b A B &unknown;');
});

/* ----------------------------------------------------------- code execution */
const execTest = (name, fn) => test(name, { skip: !codeExecSupported() && 'needs Node 22.13+' }, fn);

execTest('runJavaScript: runs code and returns stdout', async () => {
  const r = await runJavaScript('console.log(6 * 7)');
  assert.equal(r.stdout.trim(), '42');
  assert.equal(r.exitCode, 0);
});

execTest('runJavaScript: syntax/runtime errors come back as stderr with a non-zero exit code', async () => {
  const r = await runJavaScript('throw new Error("boom")');
  assert.notEqual(r.exitCode, 0);
  assert.match(r.stderr, /boom/);
});

execTest('runJavaScript: file system and child processes are denied by the permission model', async () => {
  const fsProbe = await runJavaScript("try{require('fs').readFileSync('/etc/passwd');console.log('READ')}catch(e){console.log(e.code)}");
  assert.equal(fsProbe.stdout.trim(), 'ERR_ACCESS_DENIED');
  const procProbe = await runJavaScript("try{require('child_process').execSync('id');console.log('RAN')}catch(e){console.log(e.code)}");
  assert.equal(procProbe.stdout.trim(), 'ERR_ACCESS_DENIED');
});

execTest('runJavaScript: the child has no secrets in its environment', async () => {
  process.env.SKY_TEST_SECRET = 'should-not-leak';
  const r = await runJavaScript('console.log(JSON.stringify(process.env))');
  delete process.env.SKY_TEST_SECRET;
  assert.ok(!r.stdout.includes('should-not-leak'));
});

execTest('runJavaScript: infinite loops are killed, flooding output is cut', async () => {
  const loop = await runJavaScript('while(true){}', { timeoutMs: 500 });
  assert.equal(loop.timedOut, true);
  const flood = await runJavaScript("for(;;)console.log('x'.repeat(500))", { maxOutput: 3000 });
  assert.equal(flood.truncated, true);
  assert.ok(flood.stdout.length <= 3000);
});

test('codeExecSupported follows the flag', () => {
  assert.equal(codeExecSupported('20.12.0'), false);
  assert.equal(codeExecSupported('22.13.0'), true);
});

test('permissionFlag picks the right flag for the Node version', () => {
  assert.equal(permissionFlag('20.12.0'), '--experimental-permission');
  assert.equal(permissionFlag('22.12.0'), '--experimental-permission');
  assert.equal(permissionFlag('22.13.0'), '--permission');
  assert.equal(permissionFlag('23.4.0'), '--experimental-permission');
  assert.equal(permissionFlag('23.5.0'), '--permission');
  assert.equal(permissionFlag('24.1.0'), '--permission');
});

/* ---------------------------------------------------------------- workspace */
test('workspace: write, read, list, locate and remove', async () => {
  const ws = createWorkspace(path.join(tmp, 'ws1'));
  assert.deepEqual(await ws.list(), []);
  assert.deepEqual(await ws.write('notes/todo.md', '# hi'), { name: 'notes/todo.md', size: 4 });
  assert.equal((await ws.read('notes/todo.md')).text, '# hi');
  assert.deepEqual((await ws.list()).map((f) => f.name), ['notes/todo.md']);
  assert.equal((await ws.locate('notes/todo.md')).size, 4);
  await ws.remove('notes/todo.md');
  assert.deepEqual(await ws.list(), []);
  await assert.rejects(ws.read('notes/todo.md'), /not found/i);
});

test('workspace: path traversal and absolute paths are rejected', async () => {
  const ws = createWorkspace(path.join(tmp, 'ws2'));
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:\\Windows\\x', '..\\x', 'a//b', '', ' ', 'a\0b', 'x'.repeat(201), 'a/b/c/d/e.txt']) {
    await assert.rejects(ws.write(bad, 'x'), undefined, JSON.stringify(bad));
    await assert.rejects(ws.read(bad), undefined, JSON.stringify(bad));
  }
});

test('workspace: symlinks cannot be used to escape', async () => {
  const root = path.join(tmp, 'ws3');
  const outside = path.join(tmp, 'outside');
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, 'secret.txt'), 'top secret');
  await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
  await symlink(outside, path.join(root, 'dir'));
  const ws = createWorkspace(root);
  await assert.rejects(ws.read('link.txt'), /Symbolic|escapes/);
  await assert.rejects(ws.write('link.txt', 'x'), /Symbolic|escapes/);
  await assert.rejects(ws.read('dir/secret.txt'), /Symbolic|escapes/);
  await assert.rejects(ws.write('dir/new.txt', 'x'), /Symbolic|escapes/);
});

test('workspace: size limits and binary detection', async () => {
  const ws = createWorkspace(path.join(tmp, 'ws4'));
  await assert.rejects(ws.write('big.txt', 'a'.repeat(1_000_001)), /too large/);
  await ws.write('ok.txt', 'a'.repeat(300_000));
  const r = await ws.read('ok.txt');
  assert.equal(r.truncated, true);
  await writeFile(path.join(ws.root, 'bin.dat'), Buffer.from([1, 2, 0, 3]));
  await assert.rejects(ws.read('bin.dat'), /binary/);
});

/* ----------------------------------------------------------------- exposure */
test('exposureProblem: loopback is fine, public needs a long token or explicit opt-out', () => {
  assert.equal(exposureProblem({ host: '127.0.0.1' }), null);
  assert.equal(exposureProblem({ host: 'localhost' }), null);
  assert.match(exposureProblem({ host: '0.0.0.0' }), /SKY_ACCESS_TOKEN is not set/);
  assert.match(exposureProblem({ host: '0.0.0.0', token: 'short' }), /too short/);
  assert.equal(exposureProblem({ host: '0.0.0.0', token: 'a-long-enough-token' }), null);
  assert.equal(exposureProblem({ host: '0.0.0.0', allowOpen: true }), null);
});
