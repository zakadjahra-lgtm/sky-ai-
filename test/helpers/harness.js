import http from 'node:http';
import { createApp } from '../../server/app.js';

export const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

export async function startApp() {
  const app = createApp();
  const base = await listen(app);
  return {
    app,
    base,
    close: () => { app.closeAllConnections?.(); app.close(); },
    post: (path, body, headers = {}) =>
      fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }),
  };
}

/** Parse the SSE answer of /api/chat into events. */
export async function readEvents(res) {
  const text = await res.text();
  const events = text.split('\n\n').filter(Boolean).map((b) => JSON.parse(b.replace(/^data: /, '')));
  return {
    events,
    text: events.filter((e) => e.delta).map((e) => e.delta).join(''),
    done: events.some((e) => e.done),
    error: events.find((e) => e.error)?.error,
  };
}

/* ---- scripted Anthropic Messages API (streaming) ---- */
export const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const tail = (stop) => sse('message_delta', { type: 'message_delta', delta: { stop_reason: stop } }) + sse('message_stop', { type: 'message_stop' });

export const textTurn = (text, stop = 'end_turn') =>
  sse('message_start', { type: 'message_start' }) +
  sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
  sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }) +
  sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
  tail(stop);

export const toolTurn = ({ text = '', id = 'tu_1', name, input }) => {
  const json = JSON.stringify(input);
  const cut = Math.floor(json.length / 2);
  let out = sse('message_start', { type: 'message_start' });
  let index = 0;
  if (text) {
    out += sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    out += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
    out += sse('content_block_stop', { type: 'content_block_stop', index });
    index += 1;
  }
  out += sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } });
  out += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(0, cut) } });
  out += sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(cut) } });
  out += sse('content_block_stop', { type: 'content_block_stop', index });
  return out + tail('tool_use');
};

export const searchTurn = ({ query, results, answer }) =>
  sse('message_start', { type: 'message_start' }) +
  sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: {} } }) +
  sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ query }) } }) +
  sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
  sse('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: results.map((r) => ({ type: 'web_search_result', ...r, encrypted_content: 'x' })) } }) +
  sse('content_block_stop', { type: 'content_block_stop', index: 1 }) +
  sse('content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } }) +
  sse('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: answer } }) +
  sse('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'citations_delta', citation: { type: 'web_search_result_location', url: results[0].url, title: results[0].title, cited_text: 'x' } } }) +
  sse('content_block_stop', { type: 'content_block_stop', index: 2 }) +
  tail('end_turn');

/**
 * Fake api.anthropic.com. `responder(requestBody, n)` returns the SSE string for request number n.
 * Every request body is recorded in `requests`.
 */
export async function createMockAnthropic(responder) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url !== '/v1/messages') { res.writeHead(404); return res.end(); }
      const body = JSON.parse(raw);
      requests.push({ headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(responder(body, requests.length - 1));
    });
  });
  const url = await listen(server);
  return { url, requests, close: () => { server.closeAllConnections?.(); server.close(); } };
}
