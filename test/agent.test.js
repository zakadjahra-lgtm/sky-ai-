import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { codeExecSupported } from '../server/tools/exec-js.js';
import { createMockAnthropic, readEvents, searchTurn, startApp, textTurn, toolTurn } from './helpers/harness.js';

const FAKE_KEY = `sk-ant-${'t'.repeat(30)}`;
let app;
let mock;
let workspaceDir;
let responder = () => textTurn('default');

before(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'sky-agent-'));
  process.env.SKY_WORKSPACE = workspaceDir;
  mock = await createMockAnthropic((body, n) => responder(body, n));
  app = await startApp();
});
after(async () => {
  app.close();
  mock.close();
  await rm(workspaceDir, { recursive: true, force: true });
});
beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = FAKE_KEY;
  process.env.ANTHROPIC_BASE_URL = mock.url;
  for (const k of ['SKY_CODE_EXEC', 'SKY_WEB_SEARCH', 'SKY_FETCH', 'SKY_ACCESS_TOKEN', 'SKY_RATE_LIMIT']) delete process.env[k];
  mock.requests.length = 0;
  responder = () => textTurn('default');
});

const chat = (body) =>
  app.post('/api/chat', { provider: 'anthropic', model: 'test-model', messages: [{ role: 'user', content: 'go' }], ...body });

test('agent loop: model asks for write_file, Sky runs it, result goes back, model answers', async () => {
  responder = (_body, n) =>
    n === 0
      ? toolTurn({ text: 'Creating it. ', name: 'write_file', input: { path: 'hello.txt', content: 'hi there' } })
      : textTurn('All done.');

  const out = await readEvents(await chat({ tools: ['files'] }));
  assert.ok(out.done, JSON.stringify(out.events));
  assert.equal(out.text, 'Creating it. All done.'); // streamed text from both turns

  const tool = out.events.find((e) => e.tool);
  assert.equal(tool.tool.name, 'write_file');
  assert.deepEqual(tool.tool.input, { path: 'hello.txt', content: 'hi there' });
  const result = out.events.find((e) => e.tool_result);
  assert.equal(result.tool_result.file, 'hello.txt');
  assert.match(result.tool_result.output, /Saved hello\.txt/);
  assert.equal(await readFile(path.join(workspaceDir, 'hello.txt'), 'utf8'), 'hi there');

  // Request 1 advertised the tool; request 2 carried the assistant tool_use and our tool_result.
  const [first, second] = mock.requests.map((r) => r.body);
  assert.deepEqual(first.tools.map((t) => t.name).sort(), ['list_files', 'read_file', 'write_file']);
  assert.ok(first.tools[0].input_schema);
  assert.match(first.system, /You are Sky/);
  assert.equal(mock.requests[0].headers['x-api-key'], FAKE_KEY);
  const assistant = second.messages.at(-2);
  assert.equal(assistant.role, 'assistant');
  assert.deepEqual(assistant.content.find((b) => b.type === 'tool_use').input, { path: 'hello.txt', content: 'hi there' });
  const reply = second.messages.at(-1);
  assert.equal(reply.role, 'user');
  assert.equal(reply.content[0].type, 'tool_result');
  assert.equal(reply.content[0].tool_use_id, 'tu_1');
  assert.match(reply.content[0].content, /Saved hello\.txt/);
  assert.ok(!reply.content[0].is_error);
});

test('agent loop: tool errors are returned to the model as is_error results', async () => {
  responder = (_b, n) => (n === 0 ? toolTurn({ name: 'read_file', input: { path: 'missing.txt' } }) : textTurn('It does not exist.'));
  const out = await readEvents(await chat({ tools: ['files'] }));
  assert.ok(out.done);
  assert.equal(out.events.find((e) => e.tool_result).tool_result.error, true);
  assert.equal(mock.requests[1].body.messages.at(-1).content[0].is_error, true);
});

test('agent loop: a tool the model invents (or one that was not enabled) is refused', async () => {
  responder = (_b, n) => (n === 0 ? toolTurn({ name: 'run_javascript', input: { code: 'console.log(1)' } }) : textTurn('ok'));
  const out = await readEvents(await chat({ tools: ['files'] })); // code group NOT enabled
  const result = out.events.find((e) => e.tool_result).tool_result;
  assert.equal(result.error, true);
  assert.match(result.output, /not available/);
});

test('agent loop: runs JavaScript when the code group is enabled', { skip: !codeExecSupported() && 'needs Node 22.13+' }, async () => {
  process.env.SKY_CODE_EXEC = '1';
  responder = (_b, n) => (n === 0 ? toolTurn({ name: 'run_javascript', input: { code: 'console.log(21*2)' } }) : textTurn('42'));
  const out = await readEvents(await chat({ tools: ['code'] }));
  const result = out.events.find((e) => e.tool_result).tool_result;
  assert.match(result.output, /stdout:\n42/);
  assert.ok(!result.error);
});

test('code group is silently dropped when code execution is disabled on the server', async () => {
  process.env.SKY_CODE_EXEC = '0';
  const out = await readEvents(await chat({ tools: ['code'] }));
  assert.ok(out.done);
  assert.equal(mock.requests[0].body.tools, undefined); // plain chat, no tools advertised
});

test('web search: the Anthropic server tool is requested and its steps are forwarded', async () => {
  responder = () => searchTurn({
    query: 'sky ai',
    results: [{ title: 'Sky home', url: 'https://example.com/sky' }, { title: 'Other', url: 'https://example.org' }],
    answer: 'Found it.',
  });
  const out = await readEvents(await chat({ tools: ['web_search'] }));
  assert.ok(out.done);
  const body = mock.requests[0].body;
  assert.deepEqual(body.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }]);
  const step = out.events.find((e) => e.tool);
  assert.deepEqual(step.tool, { id: 'srvtoolu_1', name: 'web_search', input: { query: 'sky ai' }, server: true });
  const res = out.events.find((e) => e.tool_result).tool_result;
  assert.match(res.output, /Sky home \(https:\/\/example\.com\/sky\)/);
  assert.equal(out.text, 'Found it.');
  assert.equal(mock.requests.length, 1); // provider-side tool: no extra round trip
});

test('pause_turn makes Sky resume the same turn', async () => {
  responder = (_b, n) => (n === 0 ? textTurn('Searching… ', 'pause_turn') : textTurn('Result.'));
  const out = await readEvents(await chat({ tools: ['web_search'] }));
  assert.ok(out.done);
  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[1].body.messages.at(-1).role, 'assistant');
  assert.equal(out.text, 'Searching… Result.');
});

test('the loop stops at the step limit instead of running forever', async () => {
  responder = () => toolTurn({ name: 'current_time', input: { timezone: 'Europe/Paris' } });
  const out = await readEvents(await chat({ tools: ['time'] }));
  assert.equal(out.events.find((e) => e.note)?.note, 'step_limit');
  assert.equal(mock.requests.length, 12);
});

test('providers without tool support ignore the tools field and answer as plain chat', async () => {
  const res = await app.post('/api/chat', { provider: 'demo', tools: ['files'], messages: [{ role: 'user', content: 'hi' }] });
  const out = await readEvents(res);
  assert.ok(out.done);
  assert.match(out.text, /Sky demo mode/);
});

test('unknown tool groups and malformed tools are rejected', async () => {
  assert.equal((await chat({ tools: ['teleport'] })).status, 400);
  assert.equal((await chat({ tools: 'files' })).status, 400);
  assert.equal((await chat({ tools: [1, 2] })).status, 400);
});

test('capabilities endpoint lists tool groups and respects server switches', async () => {
  process.env.SKY_FETCH = '0';
  process.env.SKY_CODE_EXEC = '0';
  const caps = (await (await fetch(`${app.base}/api/capabilities`)).json()).tools;
  const byId = Object.fromEntries(caps.map((c) => [c.id, c]));
  assert.equal(byId.web_search.available, true);
  assert.equal(byId.web_read.available, false);
  assert.equal(byId.code.available, false);
  assert.equal(byId.files.available, true);
  assert.deepEqual(byId.files.tools, ['list_files', 'read_file', 'write_file']);
});

test('files API: list, download, delete; traversal and auth are enforced', async () => {
  const ws = (await import('../server/tools/workspace.js')).createWorkspace(workspaceDir);
  await ws.write('docs/report.md', '# Report');

  const list = await (await fetch(`${app.base}/api/files`)).json();
  assert.ok(list.files.some((f) => f.name === 'docs/report.md'));

  const dl = await fetch(`${app.base}/api/files/docs/report.md`);
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), '# Report');
  assert.match(dl.headers.get('content-disposition'), /attachment; filename="report\.md"/);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');

  for (const bad of ['..%2F..%2Fetc%2Fpasswd', '%2e%2e/package.json', 'nope.txt']) {
    const r = await fetch(`${app.base}/api/files/${bad}`);
    assert.ok([400, 404].includes(r.status), `${bad} -> ${r.status}`);
  }

  process.env.SKY_ACCESS_TOKEN = 'a-long-enough-token';
  assert.equal((await fetch(`${app.base}/api/files`)).status, 401);
  assert.equal((await fetch(`${app.base}/api/files/docs/report.md`)).status, 401);
  assert.equal((await fetch(`${app.base}/api/files/docs/report.md`, { method: 'DELETE' })).status, 401);
  delete process.env.SKY_ACCESS_TOKEN;

  assert.equal((await fetch(`${app.base}/api/files/docs/report.md`, { method: 'DELETE', headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await fetch(`${app.base}/api/files/docs/report.md`, { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${app.base}/api/files/docs/report.md`)).status, 404);
});

test('too many wrong tokens get rate limited', async () => {
  process.env.SKY_ACCESS_TOKEN = 'a-long-enough-token';
  const fresh = await startApp();
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await fetch(`${fresh.base}/api/providers`, { headers: { authorization: 'Bearer wrong' } })).status);
  const good = (await fetch(`${fresh.base}/api/providers`, { headers: { authorization: 'Bearer a-long-enough-token' } })).status;
  fresh.close();
  delete process.env.SKY_ACCESS_TOKEN;
  assert.equal(codes[0], 401);
  assert.ok(codes.includes(429), codes.join());
  assert.equal(good, 429); // the bucket is per IP, so even the right token waits (documented trade-off)
});
