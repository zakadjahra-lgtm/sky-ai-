import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getProvider, listProviders } from './providers/index.js';
import { ProviderError } from './errors.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');

const MAX_BODY_BYTES = 1_000_000;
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

async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, 'Content-Type must be application/json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body too large');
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

/** Tiny in-memory sliding-window limiter (per client IP). */
const hits = new Map();
function rateLimited(req) {
  const limit = Number(process.env.SKY_RATE_LIMIT) || 30; // chat requests / minute / IP
  const ip =
    (process.env.SKY_TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) ||
    req.socket.remoteAddress ||
    'unknown';
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > limit;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of hits) {
    const recent = list.filter((t) => now - t < 60_000);
    if (recent.length) hits.set(ip, recent);
    else hits.delete(ip);
  }
}, 60_000).unref();

/** Validate the client's message list and merge consecutive same-role turns. */
export function normalizeMessages(input) {
  if (!Array.isArray(input) || input.length === 0) throw new HttpError(400, 'messages must be a non-empty array');
  if (input.length > MAX_MESSAGES) throw new HttpError(400, `Too many messages (max ${MAX_MESSAGES})`);

  let total = 0;
  const out = [];
  for (const m of input) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
      throw new HttpError(400, 'Each message needs role "user"|"assistant" and string content');
    }
    const content = m.content.trim();
    if (!content) continue;
    total += content.length;
    if (total > MAX_TOTAL_CHARS) throw new HttpError(413, 'Conversation too long');
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) prev.content += `\n\n${content}`;
    else out.push({ role: m.role, content });
  }
  while (out.length && out[0].role !== 'user') out.shift(); // providers require a user turn first
  if (!out.length) throw new HttpError(400, 'No user message to answer');
  if (out[out.length - 1].role !== 'user') throw new HttpError(400, 'Last message must be from the user');
  return out;
}

/* ------------------------------------------------------------------- routes */

async function handleChat(req, res) {
  const body = await readJson(req);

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

  const messages = normalizeMessages(body.messages);

  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) ac.abort();
  });

  const iterator = provider
    .stream({ messages, system, model, temperature, signal: ac.signal })
    [Symbol.asyncIterator]();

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
      send({ delta: step.value });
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

async function serveStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, 'Bad path');
  }
  if (pathname.includes('\0')) throw new HttpError(400, 'Bad path');
  if (pathname === '/') pathname = '/index.html';

  const file = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found');

  let info;
  try {
    info = await stat(file);
  } catch {
    throw new HttpError(404, 'Not found');
  }
  if (!info.isFile()) throw new HttpError(404, 'Not found');

  const data = await readFile(file);
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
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

      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
        return await serveStatic(req, res, url);
      }

      if (url.pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, authRequired: Boolean(process.env.SKY_ACCESS_TOKEN) });
      }

      if (!authorized(req)) throw new HttpError(401, 'Access token required');
      if (req.method === 'POST' && !sameOrigin(req)) throw new HttpError(403, 'Cross-origin request blocked');

      if (url.pathname === '/api/providers' && req.method === 'GET') {
        return sendJson(res, 200, { providers: listProviders().map((p) => p.info()) });
      }
      if (url.pathname === '/api/models' && req.method === 'GET') return await handleModels(url, res);
      if (url.pathname === '/api/chat' && req.method === 'POST') {
        if (rateLimited(req)) throw new HttpError(429, 'Too many requests, slow down');
        return await handleChat(req, res);
      }
      throw new HttpError(404, 'Not found');
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      console.error('[sky] unhandled error:', err?.message);
      sendJson(res, 500, { error: 'Unexpected server error' });
    }
  });
}
