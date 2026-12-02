import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { cleanRelPath, readPublic } from './assets.js';
import { getProvider, listProviders } from './providers/index.js';
import { ProviderError } from './errors.js';
import { AttachmentError, validateAttachments } from './attachments.js';
import { buildAgentSystem, runAgent } from './agent.js';
import { listCapabilities, resolveGroups } from './tools/index.js';
import { createWorkspace } from './tools/workspace.js';
import { createZip } from './zip.js';
import { keySource, keysEditable, removeKey, saveKey, validateKey } from './secrets.js';
import { createPreview, servePreview } from './preview.js';

const MAX_BODY_BYTES = 1_000_000;
const MAX_CHAT_BODY_BYTES = 26_000_000; // room for base64 attachments
const MAX_MESSAGES = 100;
const MAX_TOTAL_CHARS = 400_000;
const MAX_SYSTEM_CHARS = 8_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------------------------------------------ helpers */

function securityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
      "connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJson(req, limit = MAX_BODY_BYTES) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, 'Content-Type must be application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

function authorized(req) {
  const token = process.env.SKY_ACCESS_TOKEN;
  if (!token) return true;
  const header = req.headers.authorization || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(a, b);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const clientIp = (req) =>
  (process.env.SKY_TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) ||
  req.socket.remoteAddress ||
  'unknown';

/** Failed-token attempts per IP, to slow down guessing. */
const authFails = new Map();
function authBlocked(req) {
  const list = (authFails.get(clientIp(req)) || []).filter((t) => Date.now() - t < 60_000);
  return list.length >= 10;
}
function noteAuthFailure(req) {
  const ip = clientIp(req);
  const list = (authFails.get(ip) || []).filter((t) => Date.now() - t < 60_000);
  list.push(Date.now());
  authFails.set(ip, list);
}

/** Tiny in-memory sliding-window limiter (per client IP). */
const hits = new Map();
function rateLimited(req) {
  const limit = Number(process.env.SKY_RATE_LIMIT) || 30; // chat requests / minute / IP
  const ip = clientIp(req);
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > limit;
}
setInterval(() => {
  authFails.clear();
  const now = Date.now();
  for (const [ip, list] of hits) {
    const recent = list.filter((t) => now - t < 60_000);
    if (recent.length) hits.set(ip, recent);
    else hits.delete(ip);
  }
}, 60_000).unref();

/** Validate the client's message list and merge consecutive same-role turns. */
export function normalizeMessages(input, caps = {}) {
  if (!Array.isArray(input) || input.length === 0) throw new HttpError(400, 'messages must be a non-empty array');
  if (input.length > MAX_MESSAGES) throw new HttpError(400, `Too many messages (max ${MAX_MESSAGES})`);

  const tally = { chars: 0, count: 0, b64: 0 };
  const out = [];
  for (const m of input) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
      throw new HttpError(400, 'Each message needs role "user"|"assistant" and string content');
    }
    const content = m.content.trim();
    let attachments = [];
    if (m.attachments != null) {
      if (m.role !== 'user') throw new HttpError(400, 'Only user messages can have attachments');
      try {
        attachments = validateAttachments(m.attachments, tally);
      } catch (err) {
        if (err instanceof AttachmentError) throw new HttpError(400, err.message);
        throw err;
      }
    }
    if (caps.pdf === false && attachments.some((a) => a.kind === 'pdf')) {
      throw new HttpError(400, 'This provider does not accept PDF files. Attach text or images instead.');
    }
    if (caps.vision === false && attachments.some((a) => a.kind === 'image')) {
      throw new HttpError(400, 'This provider does not accept images.');
    }
    if (!content && !attachments.length) continue;
    tally.chars += content.length;
    if (tally.chars > MAX_TOTAL_CHARS) throw new HttpError(413, 'Conversation too long');

    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) {
      prev.content = [prev.content, content].filter(Boolean).join('\n\n');
      if (attachments.length) prev.attachments = [...(prev.attachments || []), ...attachments];
    } else {
      const msg = { role: m.role, content };
      if (attachments.length) msg.attachments = attachments;
      out.push(msg);
    }
  }
  while (out.length && out[0].role !== 'user') out.shift(); // providers require a user turn first
  if (!out.length) throw new HttpError(400, 'No user message to answer');
  if (out[out.length - 1].role !== 'user') throw new HttpError(400, 'Last message must be from the user');
  return out;
}

/* ------------------------------------------------------------------- routes */

/** Providers yield plain strings (text deltas); the agent yields event objects. */
async function* asEvents(gen) {
  for await (const v of gen) yield typeof v === 'string' ? { delta: v } : v;
}

async function handleChat(req, res) {
  const body = await readJson(req, MAX_CHAT_BODY_BYTES);

  const provider = getProvider(body.provider);
  if (!provider) throw new HttpError(400, 'Unknown provider');
  if (!provider.configured()) {
    throw new HttpError(400, `${provider.info().name} is not configured. Add its settings to .env on the server and restart.`);
  }

  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : provider.defaultModel();
  if (!model || model.length > 120 || !/^[\w.:/@+-]+$/.test(model)) throw new HttpError(400, 'Invalid model name');

  let system = '';
  if (body.system != null) {
    if (typeof body.system !== 'string' || body.system.length > MAX_SYSTEM_CHARS) {
      throw new HttpError(400, `system must be a string up to ${MAX_SYSTEM_CHARS} characters`);
    }
    system = body.system.trim();
  }

  let temperature;
  if (body.temperature != null) {
    if (typeof body.temperature !== 'number' || !(body.temperature >= 0 && body.temperature <= 2)) {
      throw new HttpError(400, 'temperature must be a number between 0 and 2');
    }
    temperature = body.temperature;
  }

  const info = provider.info();
  const messages = normalizeMessages(body.messages, { pdf: info.pdf, vision: info.vision });

  // Agent mode: only for providers that support tool use, only for known tool groups.
  let groupIds = [];
  if (body.tools != null) {
    if (!Array.isArray(body.tools) || body.tools.length > 10 || body.tools.some((g) => typeof g !== 'string')) {
      throw new HttpError(400, 'tools must be an array of tool group ids');
    }
    groupIds = [...new Set(body.tools)];
    try {
      groupIds = resolveGroups(groupIds).groups; // validates ids, drops groups disabled on this server
    } catch (err) {
      throw new HttpError(400, err.message);
    }
  }
  const builder = body.builder === true && Boolean(provider.supportsTools);
  if (builder && !groupIds.includes('files')) groupIds = resolveGroups([...groupIds, 'files']).groups; // Builder needs the file tools
  const agentMode = Boolean(provider.supportsTools) && groupIds.length > 0;
  // Every provider gets Sky's identity; tool instructions are added only in agent mode.
  system = buildAgentSystem({ userSystem: system, model, groups: agentMode ? groupIds : [], builder });

  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) ac.abort();
  });

  const source = agentMode
    ? runAgent({ provider, messages, system, model, temperature, groupIds, signal: ac.signal, builder })
    : provider.stream({ messages, system, model, temperature, signal: ac.signal });
  const iterator = asEvents(source)[Symbol.asyncIterator]();

  // Pull the first chunk BEFORE sending headers so early failures get a real HTTP status.
  let first;
  try {
    first = await iterator.next();
  } catch (err) {
    if (ac.signal.aborted) return;
    if (err instanceof ProviderError) throw new HttpError(err.status >= 400 && err.status < 600 ? err.status : 502, err.message);
    console.error('[sky] provider failure:', err?.message);
    throw new HttpError(500, 'Unexpected server error');
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

  try {
    let step = first;
    while (!step.done) {
      if (ac.signal.aborted) break;
      send(step.value);
      step = await iterator.next();
    }
    if (!ac.signal.aborted) send({ done: true });
  } catch (err) {
    if (!ac.signal.aborted) {
      if (!(err instanceof ProviderError)) console.error('[sky] stream failure:', err?.message);
      send({ error: err instanceof ProviderError ? err.message : 'Unexpected server error' });
    }
  } finally {
    res.end();
  }
}

async function handleModels(url, res) {
  const provider = getProvider(url.searchParams.get('provider'));
  if (!provider) throw new HttpError(400, 'Unknown provider');
  if (!provider.configured()) throw new HttpError(400, 'Provider is not configured');
  try {
    sendJson(res, 200, { models: await provider.listModels(AbortSignal.timeout(15_000)) });
  } catch (err) {
    if (err instanceof ProviderError) throw new HttpError(err.status >= 400 && err.status < 600 ? err.status : 502, err.message);
    throw new HttpError(502, 'Could not list models');
  }
}

async function handleFiles(req, res, url) {
  const ws = createWorkspace();
  const prefix = '/api/files';
  if (url.pathname === prefix || url.pathname === `${prefix}/`) {
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    return sendJson(res, 200, { files: await ws.list() });
  }
  let rel;
  try {
    rel = decodeURIComponent(url.pathname.slice(prefix.length + 1));
  } catch {
    throw new HttpError(400, 'Bad path');
  }
  try {
    if (req.method === 'GET') {
      const f = await ws.locate(rel);
      const data = await readFile(f.full);
      const filename = path.basename(f.name).replace(/[^\w.-]+/g, '_');
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': data.length,
        'content-disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(path.basename(f.name))}`,
        'cache-control': 'no-store',
      });
      return res.end(data);
    }
    if (req.method === 'DELETE') {
      await ws.remove(rel);
      return sendJson(res, 200, { ok: true });
    }
  } catch (err) {
    throw new HttpError(err.code === 'ENOENT' || /not found/i.test(err.message) ? 404 : 400, err.message);
  }
  throw new HttpError(405, 'Method not allowed');
}


async function collectWorkspace(dir) {
  const ws = createWorkspace();
  const prefix = dir ? `${dir.replace(/\/+$/, '')}/` : '';
  const out = [];
  for (const f of await ws.list()) {
    if (prefix && !f.name.startsWith(prefix)) continue;
    const located = await ws.locate(f.name);
    out.push({ name: prefix ? f.name.slice(prefix.length) : f.name, data: await readFile(located.full) });
  }
  return out;
}

function cleanDir(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || value.length > 120 || value.includes('\0') || value.includes('\\')) throw new HttpError(400, 'Bad folder');
  const parts = value.split('/').filter(Boolean);
  if (parts.some((p) => p === '.' || p === '..')) throw new HttpError(400, 'Bad folder');
  return parts.join('/');
}

async function handleKeys(req, res, url) {
  if (!keysEditable()) throw new HttpError(403, 'Editing keys is disabled on this server (SKY_LOCK_KEYS=1)');
  if (rateLimited(req)) throw new HttpError(429, 'Too many requests, slow down');
  const provider = getProvider(decodeURIComponent(url.pathname.slice('/api/keys/'.length)));
  const name = provider?.info().keyEnv;
  if (!name) throw new HttpError(404, 'This provider does not use an API key');
  if (req.method === 'PUT') {
    const body = await readJson(req, 10_000);
    if (!validateKey(body.key)) throw new HttpError(400, 'That does not look like an API key (no spaces, 8-400 characters).');
    try {
      saveKey(name, body.key);
    } catch {
      throw new HttpError(500, 'Could not save the key on the server (is the app folder writable?)');
    }
    return sendJson(res, 200, { ok: true, configured: provider.configured(), keySource: keySource(name) });
  }
  if (req.method === 'DELETE') {
    removeKey(name);
    return sendJson(res, 200, { ok: true, configured: provider.configured(), keySource: keySource(name) });
  }
  throw new HttpError(405, 'Method not allowed');
}

async function handleZip(req, res, url) {
  if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
  const dir = cleanDir(url.searchParams.get('dir'));
  const files = await collectWorkspace(dir);
  if (!files.length) throw new HttpError(404, 'No files to download');
  const zip = createZip(files);
  const name = (dir.split('/').pop() || 'sky-workspace').replace(/[^\w.-]+/g, '_');
  res.writeHead(200, {
    'content-type': 'application/zip',
    'content-length': zip.length,
    'content-disposition': `attachment; filename="${name}.zip"`,
    'cache-control': 'no-store',
  });
  res.end(zip);
}

async function handlePreview(req, res) {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const body = await readJson(req, 3_000_000);
  let files;
  if (body.files && typeof body.files === 'object' && !Array.isArray(body.files)) {
    files = Object.entries(body.files).map(([name, content]) => {
      if (typeof content !== 'string') throw new HttpError(400, 'File contents must be strings');
      return { name, data: Buffer.from(content, 'utf8') };
    });
  } else {
    files = await collectWorkspace(cleanDir(body.dir));
  }
  try {
    const { token, entry } = createPreview(files);
    return sendJson(res, 200, { url: `/preview/${token}/${entry.split('/').map(encodeURIComponent).join('/')}` });
  } catch (err) {
    throw new HttpError(400, err.message);
  }
}

function handlePreviewFile(req, res, url) {
  const r = servePreview(url.pathname, req.headers.host);
  if (r.status !== 200) throw new HttpError(r.status, 'Not found');
  res.removeHeader('X-Frame-Options');
  res.writeHead(200, r.headers);
  res.end(req.method === 'HEAD' ? undefined : r.body);
}

async function serveStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, 'Bad path');
  }
  if (pathname.includes('\0')) throw new HttpError(400, 'Bad path');
  const rel = cleanRelPath(pathname);
  if (!rel) throw new HttpError(404, 'Not found');

  const data = await readPublic(rel);
  if (!data) throw new HttpError(404, 'Not found');
  res.writeHead(200, {
    'content-type': MIME[path.extname(rel).toLowerCase()] || 'application/octet-stream',
    'content-length': data.length,
    'cache-control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

/* -------------------------------------------------------------------- app */

export function createApp() {
  return http.createServer(async (req, res) => {
    securityHeaders(res);
    try {
      const url = new URL(req.url, 'http://localhost');

      if (url.pathname.startsWith('/preview/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
        return handlePreviewFile(req, res, url);
      }

      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
        return await serveStatic(req, res, url);
      }

      if (url.pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, authRequired: Boolean(process.env.SKY_ACCESS_TOKEN) });
      }

      if (authBlocked(req)) throw new HttpError(429, 'Too many failed attempts, wait a minute');
      if (!authorized(req)) {
        noteAuthFailure(req);
        throw new HttpError(401, 'Access token required');
      }
      if (req.method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'Cross-origin request blocked');

      if (url.pathname === '/api/providers' && req.method === 'GET') {
        return sendJson(res, 200, {
          providers: listProviders().map((p) => {
            const info = p.info();
            // Only whether a key exists and where it came from; the key itself is never sent.
            return { ...info, keyEditable: Boolean(info.keyEnv) && keysEditable(), keySource: keySource(info.keyEnv) };
          }),
        });
      }
      if (url.pathname === '/api/models' && req.method === 'GET') return await handleModels(url, res);
      if (url.pathname === '/api/capabilities' && req.method === 'GET') {
        return sendJson(res, 200, { tools: listCapabilities() });
      }
      if (url.pathname.startsWith('/api/keys/')) return await handleKeys(req, res, url);
      if (url.pathname === '/api/files.zip') return await handleZip(req, res, url);
      if (url.pathname === '/api/preview') return await handlePreview(req, res);
      if (url.pathname === '/api/files' || url.pathname.startsWith('/api/files/')) return await handleFiles(req, res, url);
      if (url.pathname === '/api/chat' && req.method === 'POST') {
        if (rateLimited(req)) throw new HttpError(429, 'Too many requests, slow down');
        return await handleChat(req, res);
      }
      throw new HttpError(404, 'Not found');
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) {
        if (err.status === 413) res.setHeader('connection', 'close'); // do not reuse a socket with an unread body
        return sendJson(res, err.status, { error: err.message });
      }
      console.error('[sky] unhandled error:', err?.message);
      sendJson(res, 500, { error: 'Unexpected server error' });
    }
  });
}
