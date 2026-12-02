import { parseSSE } from '../sse.js';
import { ProviderError, scrub, upstream } from '../errors.js';
import { toAnthropicMessage } from '../attachments.js';

const API_VERSION = '2023-06-01';

function summarizeSearch(content) {
  if (Array.isArray(content)) {
    return content
      .filter((r) => r.type === 'web_search_result')
      .map((r) => `- ${r.title} (${r.url})`)
      .join('\n') || 'No results.';
  }
  return `Search error: ${content?.error_code || 'unknown'}`;
}

/** Content blocks exactly as the API needs them back on the next turn. */
function cleanBlock(b) {
  const { _json, citations, ...rest } = b; // citations are display-only; omitting them is valid
  return rest;
}

/** Native adapter for the Anthropic Messages API: text streaming, vision/PDF input and tool use. */
export function createAnthropic() {
  const baseUrl = () => (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
  const apiKey = () => process.env.ANTHROPIC_API_KEY || '';
  const headers = () => ({
    'content-type': 'application/json',
    'x-api-key': apiKey(),
    'anthropic-version': API_VERSION,
  });

  return {
    id: 'anthropic',
    supportsTools: true,
    info() {
      return {
        id: 'anthropic',
        name: 'Anthropic',
        type: 'anthropic',
        configured: this.configured(),
        local: false,
        needsKey: true,
        defaultModel: this.defaultModel(),
        envVars: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL'],
        keyEnv: 'ANTHROPIC_API_KEY',
        tools: true,
        vision: true,
        pdf: true,
      };
    },
    configured: () => Boolean(apiKey()),
    defaultModel: () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    async listModels(signal) {
      const res = await upstream(`${baseUrl()}/v1/models?limit=100`, { headers: headers(), signal }, [apiKey()]);
      const json = await res.json();
      return (json.data || []).map((m) => m.id).filter(Boolean).sort();
    },

    /** Plain text streaming (no tools). */
    async *stream(opts) {
      for await (const ev of this.streamTurn({ ...opts, tools: { client: [], serverTools: [] } })) {
        if (ev.type === 'text') yield ev.text;
      }
    },

    /**
     * One model turn. Yields:
     *   {type:'text', text}                          streamed text
     *   {type:'tool_use', id, name, input}           a tool Sky must run
     *   {type:'server_tool_use'|'server_tool_result'} a tool the provider ran itself (web search)
     *   {type:'turn_end', stop_reason, content}      full assistant content for the next request
     */
    async *streamTurn({ messages, system, model, temperature, tools = { client: [], serverTools: [] }, signal }) {
      const secrets = [apiKey()];
      const toolDefs = [...tools.client];
      if (tools.serverTools.includes('web_search')) {
        toolDefs.push({
          type: process.env.ANTHROPIC_WEB_SEARCH_TOOL || 'web_search_20250305',
          name: 'web_search',
          max_uses: Number(process.env.SKY_WEB_SEARCH_MAX_USES) || 5,
        });
      }

      const body = {
        model,
        max_tokens: Number(process.env.ANTHROPIC_MAX_TOKENS) || 4096,
        stream: true,
        messages: messages.map(toAnthropicMessage),
      };
      if (system) body.system = system;
      if (toolDefs.length) body.tools = toolDefs;
      if (typeof temperature === 'number') body.temperature = Math.min(temperature, 1);

      const res = await upstream(
        `${baseUrl()}/v1/messages`,
        { method: 'POST', headers: headers(), body: JSON.stringify(body), signal },
        secrets,
      );

      const blocks = [];
      let stopReason = null;

      for await (const evt of parseSSE(res.body)) {
        let j;
        try {
          j = JSON.parse(evt.data);
        } catch {
          continue;
        }
        if (evt.event === 'error' || j.type === 'error') {
          throw new ProviderError(502, scrub(j.error?.message || 'Provider error', secrets));
        }

        switch (j.type) {
          case 'content_block_start': {
            const b = { ...j.content_block };
            if (b.type === 'text') b.text = b.text || '';
            if (b.type === 'tool_use' || b.type === 'server_tool_use') b._json = '';
            blocks[j.index] = b;
            break;
          }
          case 'content_block_delta': {
            const d = j.delta;
            if (!d) break;
            if (!blocks[j.index] && d.type === 'text_delta') blocks[j.index] = { type: 'text', text: '' }; // lenient: missing start event
            const b = blocks[j.index];
            if (!b) break;
            if (d.type === 'text_delta' && d.text) {
              b.text += d.text;
              yield { type: 'text', text: d.text };
            } else if (d.type === 'input_json_delta') {
              b._json += d.partial_json || '';
            }
            break;
          }
          case 'content_block_stop': {
            const b = blocks[j.index];
            if (!b) break;
            if (b.type === 'tool_use' || b.type === 'server_tool_use') {
              try {
                b.input = b._json ? JSON.parse(b._json) : b.input || {};
              } catch {
                b.input = {};
              }
              yield { type: b.type, id: b.id, name: b.name, input: b.input };
            } else if (b.type === 'web_search_tool_result') {
              yield { type: 'server_tool_result', id: b.tool_use_id, output: summarizeSearch(b.content) };
            }
            break;
          }
          case 'message_delta':
            stopReason = j.delta?.stop_reason ?? stopReason;
            break;
          default:
        }
      }

      yield {
        type: 'turn_end',
        stop_reason: stopReason,
        content: blocks.filter((b) => b && !(b.type === 'text' && !b.text)).map(cleanBlock),
      };
    },
  };
}
