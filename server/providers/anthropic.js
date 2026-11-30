import { parseSSE } from '../sse.js';
import { ProviderError, scrub, upstream } from '../errors.js';

const API_VERSION = '2023-06-01';

/** Native adapter for the Anthropic Messages API (streaming). */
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
      };
    },
    configured: () => Boolean(apiKey()),
    defaultModel: () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    async listModels(signal) {
      const res = await upstream(`${baseUrl()}/v1/models?limit=100`, { headers: headers(), signal }, [apiKey()]);
      const json = await res.json();
      return (json.data || []).map((m) => m.id).filter(Boolean).sort();
    },
    async *stream({ messages, system, model, temperature, signal }) {
      const secrets = [apiKey()];
      const body = {
        model,
        max_tokens: Number(process.env.ANTHROPIC_MAX_TOKENS) || 4096,
        stream: true,
        messages,
      };
      if (system) body.system = system;
      if (typeof temperature === 'number') body.temperature = Math.min(temperature, 1);

      const res = await upstream(
        `${baseUrl()}/v1/messages`,
        { method: 'POST', headers: headers(), body: JSON.stringify(body), signal },
        secrets,
      );

      for await (const evt of parseSSE(res.body)) {
        let json;
        try {
          json = JSON.parse(evt.data);
        } catch {
          continue;
        }
        if (evt.event === 'error' || json.type === 'error') {
          throw new ProviderError(502, scrub(json.error?.message || 'Provider error', secrets));
        }
        if (evt.event === 'content_block_delta' && json.delta?.type === 'text_delta' && json.delta.text) {
          yield json.delta.text;
        }
        if (evt.event === 'message_stop') return;
      }
    },
  };
}
