import { parseSSE } from '../sse.js';
import { ProviderError, scrub, upstream } from '../errors.js';
import { toOpenAIMessage } from '../attachments.js';

/**
 * Factory for any service that speaks the OpenAI "chat/completions" protocol:
 * OpenAI, OpenRouter, Groq, Ollama, LM Studio, vLLM, Together, Mistral, ...
 *
 * All configuration is read from environment variables at call time, so keys
 * never reach the browser and tests can change them freely.
 */
export function createOpenAICompatible(cfg) {
  const env = (name) => (name ? process.env[name] || '' : '');
  const baseUrl = () => (env(cfg.baseUrlEnv) || cfg.defaultBaseUrl || '').replace(/\/+$/, '');
  const apiKey = () => env(cfg.keyEnv);
  const headers = () => {
    const h = { 'content-type': 'application/json' };
    if (apiKey()) h.authorization = `Bearer ${apiKey()}`;
    return h;
  };

  return {
    id: cfg.id,
    info() {
      return {
        id: cfg.id,
        name: env(cfg.nameEnv) || cfg.name,
        type: 'openai-compatible',
        configured: this.configured(),
        local: Boolean(cfg.local),
        needsKey: cfg.needsKey !== false,
        defaultModel: this.defaultModel(),
        envVars: [cfg.keyEnv, cfg.baseUrlEnv, cfg.modelEnv].filter(Boolean),
        keyEnv: cfg.keyEnv || null,
        tools: false,
        vision: true, // sent as image_url; the chosen model must support vision
        pdf: false,
      };
    },
    configured() {
      if (cfg.requireBaseUrl && !env(cfg.baseUrlEnv)) return false;
      if (cfg.needsKey === false) return true;
      return Boolean(apiKey());
    },
    defaultModel() {
      return env(cfg.modelEnv) || cfg.defaultModel || '';
    },
    async listModels(signal) {
      const res = await upstream(`${baseUrl()}/models`, { headers: headers(), signal }, [apiKey()]);
      const json = await res.json();
      return (json.data || []).map((m) => m.id).filter(Boolean).sort();
    },
    async *stream({ messages, system, model, temperature, signal }) {
      const secrets = [apiKey()];
      const converted = messages.map(toOpenAIMessage);
      const body = {
        model,
        stream: true,
        messages: system ? [{ role: 'system', content: system }, ...converted] : converted,
      };
      if (typeof temperature === 'number') body.temperature = temperature;

      const res = await upstream(
        `${baseUrl()}/chat/completions`,
        { method: 'POST', headers: headers(), body: JSON.stringify(body), signal },
        secrets,
      );

      for await (const evt of parseSSE(res.body)) {
        if (evt.data === '[DONE]') return;
        let json;
        try {
          json = JSON.parse(evt.data);
        } catch {
          continue;
        }
        if (json.error) {
          throw new ProviderError(502, scrub(json.error.message || 'Provider error', secrets));
        }
        const text = json.choices?.[0]?.delta?.content;
        if (text) yield text;
      }
    },
  };
}
