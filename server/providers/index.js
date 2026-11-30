import { createOpenAICompatible } from './openai-compatible.js';
import { createAnthropic } from './anthropic.js';
import { createDemo } from './demo.js';

/**
 * Provider registry. To add a provider:
 *   - OpenAI-compatible service  -> add one createOpenAICompatible({...}) entry below.
 *   - Different protocol         -> write an adapter exposing
 *                                   { id, info(), configured(), defaultModel(), listModels(), stream() }
 *                                   (see anthropic.js) and add it here.
 */
const providers = [
  createOpenAICompatible({
    id: 'openai',
    name: 'OpenAI',
    keyEnv: 'OPENAI_API_KEY',
    baseUrlEnv: 'OPENAI_BASE_URL',
    modelEnv: 'OPENAI_MODEL',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
  }),
  createAnthropic(),
  createOpenAICompatible({
    id: 'openrouter',
    name: 'OpenRouter',
    keyEnv: 'OPENROUTER_API_KEY',
    baseUrlEnv: 'OPENROUTER_BASE_URL',
    modelEnv: 'OPENROUTER_MODEL',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
  }),
  createOpenAICompatible({
    id: 'groq',
    name: 'Groq',
    keyEnv: 'GROQ_API_KEY',
    baseUrlEnv: 'GROQ_BASE_URL',
    modelEnv: 'GROQ_MODEL',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
  }),
  createOpenAICompatible({
    id: 'ollama',
    name: 'Ollama (local)',
    needsKey: false,
    local: true,
    baseUrlEnv: 'OLLAMA_BASE_URL',
    modelEnv: 'OLLAMA_MODEL',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2',
  }),
  createOpenAICompatible({
    id: 'custom',
    name: 'Custom',
    nameEnv: 'CUSTOM_NAME',
    keyEnv: 'CUSTOM_API_KEY',
    baseUrlEnv: 'CUSTOM_BASE_URL',
    modelEnv: 'CUSTOM_MODEL',
    needsKey: false, // many self-hosted servers need no key; it is sent when set
    requireBaseUrl: true,
  }),
  createDemo(),
];

export const listProviders = () => providers;
export const getProvider = (id) => providers.find((p) => p.id === id);
