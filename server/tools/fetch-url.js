import http from 'node:http';
import https from 'node:https';
import { assertPublicLiteral, guardedLookup } from './net-guard.js';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...' };

function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html) {
  const title = decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim());
  let s = html
    .replace(/<(script|style|noscript|svg|head|title|nav|footer|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|pre|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  s = s.replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title, text: s };
}

function requestOnce(url, { allowPrivate, maxBytes, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    if (!/^https?:$/.test(url.protocol)) return reject(new Error('Only http and https URLs are allowed'));
    if (url.username || url.password) return reject(new Error('URLs with credentials are not allowed'));
    try {
      if (!allowPrivate) assertPublicLiteral(url.hostname);
    } catch (err) {
      return reject(err);
    }

    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      url,
      {
        method: 'GET',
        lookup: guardedLookup(allowPrivate),
        timeout: timeoutMs,
        headers: {
          'user-agent': 'SkyAI-fetch/1.1 (+https://github.com/zakadjahra-lgtm/sky-ai-)',
          accept: 'text/html,application/xhtml+xml,application/json,text/plain,text/*;q=0.8',
          'accept-encoding': 'identity',
        },
        signal,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        let truncated = false;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            truncated = true;
            chunks.push(c.subarray(0, c.length - (size - maxBytes)));
            res.destroy();
            return;
          }
          chunks.push(c);
        });
        const done = () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), truncated });
        res.on('end', done);
        res.on('close', done);
        res.on('error', () => done());
      },
    );
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
    req.end();
  });
}

/**
 * Fetch a public web page and return readable text. Follows up to 5 redirects,
 * re-validating every hop, and caps download size.
 */
export async function fetchUrl(rawUrl, opts = {}) {
  const options = { allowPrivate: false, maxBytes: 2_000_000, timeoutMs: 15_000, maxChars: 20_000, signal: undefined, ...opts };
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL');
  }

  let res;
  for (let hop = 0; hop <= 5; hop++) {
    res = await requestOnce(url, options);
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      if (hop === 5) throw new Error('Too many redirects');
      url = new URL(res.headers.location, url);
      continue;
    }
    break;
  }
  if (res.status >= 400) throw new Error(`The page answered HTTP ${res.status}`);

  const type = String(res.headers['content-type'] || '').toLowerCase();
  if (!/^(text\/|application\/(json|xml|xhtml\+xml|ld\+json|rss\+xml|atom\+xml))/.test(type) && type) {
    throw new Error(`Unsupported content type: ${type.split(';')[0]}`);
  }
  const raw = res.body.toString('utf8');
  const isHtml = /html/.test(type) || /^\s*<(!doctype|html)/i.test(raw);
  const { title, text } = isHtml ? htmlToText(raw) : { title: '', text: raw.trim() };

  const clipped = text.length > options.maxChars;
  return {
    url: url.toString(),
    title,
    text: clipped ? text.slice(0, options.maxChars) : text,
    truncated: clipped || res.truncated,
  };
}
