<div align="center">

<img src="public/assets/sky.png" alt="Sky" width="96" height="96">

# Sky

**A clean, responsive AI chat assistant that works with any provider.**

[العربية](README.ar.md) · English

</div>

Sky is a self-hosted chat interface for large language models. You bring your own API key (OpenAI, Anthropic, OpenRouter, Groq, a local Ollama, or any OpenAI-compatible server) and Sky gives you a polished multi-conversation chat with streaming answers, Markdown, code blocks and tables, on desktop and mobile.

It is an independent project with its own name, identity and design. It has **zero runtime dependencies**: just Node.js.

## Features

| Area | What you get |
| --- | --- |
| Chat | Multiple conversations, new chat, search, rename, delete, export to Markdown, stop and regenerate |
| Streaming | Answers appear token by token (Server-Sent Events) |
| Rendering | Markdown: headings, lists, tables, quotes, links, inline code, fenced code blocks with a copy button |
| Providers | OpenAI, Anthropic, OpenRouter, Groq, Ollama, any OpenAI-compatible server, plus an offline demo mode. Switch in **Settings** without restarting |
| Settings | Provider, model (with "load list" from the provider), temperature, system prompt, theme (auto/light/dark), language (العربية / English) |
| UI | Responsive layout, drawer sidebar on phones, RTL and LTR, dark mode, keyboard friendly, reduced-motion aware |
| Security | Keys only in server-side `.env`, never sent to the browser; strict CSP; XSS-safe Markdown; optional access token; rate limiting; cross-origin POST blocked |
| Extensible | Provider registry: a new OpenAI-compatible provider is ~10 lines, a new protocol is one adapter file |

## Quick start

Requirements: **Node.js 20.12 or newer**. Nothing to install.

```bash
git clone https://github.com/zakadjahra-lgtm/sky-ai-.git
cd sky-ai-
cp .env.example .env      # then add at least one API key
npm start
```

Open <http://localhost:3000>.

Without any key, Sky starts in **demo mode** (no AI, a fixed showcase answer) so you can try the interface.

### Add a provider

Edit `.env`, then restart `npm start`:

```env
ANTHROPIC_API_KEY=your-key-here
# or
OPENAI_API_KEY=your-key-here
```

Then open **Settings → AI provider**, pick it and, optionally, type a model name or press **Load list**.

| Provider | Variables | Notes |
| --- | --- | --- |
| OpenAI | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` | `OPENAI_BASE_URL` also works for any compatible gateway |
| Anthropic | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_MAX_TOKENS` | Native Messages API |
| OpenRouter | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Many models behind one key |
| Groq | `GROQ_API_KEY`, `GROQ_MODEL` | |
| Ollama | `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | Local, no key. Default `http://localhost:11434/v1` |
| Custom | `CUSTOM_BASE_URL` (required), `CUSTOM_API_KEY`, `CUSTOM_MODEL`, `CUSTOM_NAME` | LM Studio, vLLM, Together, Mistral, ... |

Default model names are only starting points and providers retire models over time. Set `*_MODEL` or type a model in Settings; **Load list** shows what your key can use.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address. `0.0.0.0` exposes Sky on your network |
| `SKY_ACCESS_TOKEN` | empty | If set, every API call needs this token (the UI asks for it in Settings) |
| `SKY_RATE_LIMIT` | `30` | Chat requests per minute per IP |
| `SKY_TRUST_PROXY` | `0` | `1` only behind a trusted reverse proxy |

## Security notes

- **API keys live only in `.env` on the server.** The browser never receives them, the providers list only reports *configured / not configured*, and upstream error messages are scrubbed of the key before they reach the client.
- `.env` is git-ignored. `.env.example` contains no secrets. Run `npm run check:secrets` before pushing; CI runs it too.
- Sky binds to `127.0.0.1` by default. If you expose it (`HOST=0.0.0.0` or a reverse proxy) **set `SKY_ACCESS_TOKEN`**, otherwise anyone who can reach it can spend your API credits. Put it behind HTTPS (for example Caddy or nginx) when it is reachable from the internet, because the token is sent as a bearer header.
- Conversations are stored in your browser (`localStorage`) and are sent only to the provider you selected. Sky has no database and no analytics.
- Markdown from the model is HTML-escaped before rendering, only `http`, `https` and `mailto` links are allowed, and the CSP forbids inline scripts and styles.

## Project layout

```
server/
  index.js                  entry point, loads .env, starts the server
  app.js                    routes, validation, auth, rate limit, static files
  sse.js                    Server-Sent-Events parser
  errors.js                 sanitized upstream errors
  providers/
    index.js                provider registry  <- add providers here
    openai-compatible.js    OpenAI protocol (OpenAI, OpenRouter, Groq, Ollama, custom)
    anthropic.js            Anthropic Messages API
    demo.js                 offline demo, no AI
public/
  index.html  css/style.css
  js/app.js                 UI logic
  js/markdown.js            safe Markdown renderer
  js/store.js  i18n.js  icons.js
  assets/sky.png            the Sky identity image
test/                       node:test suites
scripts/check-secrets.js    secret scanner
```

### Adding a provider

OpenAI-compatible service: add one entry to `server/providers/index.js`:

```js
createOpenAICompatible({
  id: 'mistral',
  name: 'Mistral',
  keyEnv: 'MISTRAL_API_KEY',
  baseUrlEnv: 'MISTRAL_BASE_URL',
  modelEnv: 'MISTRAL_MODEL',
  defaultBaseUrl: 'https://api.mistral.ai/v1',
  defaultModel: 'mistral-small-latest',
})
```

Different protocol: write an adapter exposing `{ id, info(), configured(), defaultModel(), listModels(), stream() }` (see `server/providers/anthropic.js`) and register it.

## API

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | `{ ok, authRequired }`, no auth |
| `GET /api/providers` | Providers and whether each is configured (never keys) |
| `GET /api/models?provider=id` | Model ids reported by the provider |
| `POST /api/chat` | Body `{ provider, model?, system?, temperature?, messages }`. Streams SSE events `{delta}`, then `{done:true}` or `{error}` |

## Development

```bash
npm run dev            # restart on change
npm test               # 25 automated tests
npm run check:secrets  # scan for leaked keys
```

## What is tested, and what is not

Being explicit so nothing is overstated:

**Automated (`npm test`, runs in CI on Node 20 and 22)**
- Markdown renderer: escaping, link filtering, code, tables, lists, streaming-safe unclosed fences.
- Server: routing, validation, security headers, path traversal, access token, cross-origin rejection, rate limiting.
- Provider adapters (OpenAI-compatible and Anthropic): request shape, headers, streaming parse, model listing, error handling and key redaction, **against local mock servers** that imitate each provider's wire format.
- Demo provider streaming end to end.

**Checked manually in a real browser (Chromium via Playwright), not part of the repo's test suite**
- Sending a message, streaming, Markdown/table/code rendering, persistence after reload, settings page, language and theme switch, phone-sized layout and sidebar, no console errors.

**Not tested**
- Live calls to the real OpenAI, Anthropic, OpenRouter, Groq, Ollama or other services. They need your own keys; the adapters follow each provider's documented API, but no real key was used during development.
- Safari and Firefox, screen readers, and very old browsers.

**Known limitations**
- No syntax highlighting inside code blocks (code is shown monospaced with a copy button).
- Conversations live in one browser; there is no sync between devices and no user accounts.
- No file or image upload, web search or tool use in v1.0.0.
- Long conversations send the last 40 messages to the provider.

## License

[MIT](LICENSE)
