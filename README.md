<div align="center">

<img src="public/assets/sky.png" alt="Sky" width="96" height="96">

# Sky

**A clean AI assistant you can install as an app. It chats, searches the web, reads files and images, runs code and creates files.**

[العربية](README.ar.md) · English

</div>

Sky is a self-hosted AI assistant with a writing box, like the chat assistants you know, but yours: you bring your own API key, you choose the provider, and nothing is tracked. With **Anthropic (Claude)** it is also an *agent*: it decides when to search the web, read a page, run code or write a file, and shows each step inside the reply.

It has **zero runtime dependencies**: just Node.js.

## Features

| Area | What you get |
| --- | --- |
| Chat | Multiple conversations, search, rename, delete, export to Markdown, stop and regenerate, streaming answers |
| Rendering | Markdown: headings, lists, tables, quotes, links, code blocks with a copy button |
| **Agent tools** (Anthropic) | Web search, reading web pages, running JavaScript, creating/reading files (downloadable), date and time. Steps are shown and collapsible |
| **Attachments** | Images, PDFs and text/code files: attach button, drag and drop, or paste a screenshot |
| **Installable app** | PWA: install on phone or desktop, own icon, opens without the browser bar, interface works offline |
| **Hosting** | Dockerfile, docker-compose, Render blueprint, Caddy config, access-token login screen |
| Providers | Anthropic, OpenAI, OpenRouter, Groq, Ollama, any OpenAI-compatible server, plus an offline demo. Switch in Settings |
| Interface | Arabic and English (RTL/LTR), light/dark, responsive, keyboard friendly |
| Security | Keys only in server `.env`; strict CSP; XSS-safe Markdown; SSRF-safe page fetching; confined file workspace; sandboxed code runs; access token; rate limits |

### Which features need which provider

| | Anthropic | OpenAI-compatible (OpenAI, OpenRouter, Groq, Ollama, custom) |
| --- | --- | --- |
| Chat + streaming | yes | yes |
| Images | yes | yes, if the model supports vision |
| PDF | yes | no (rejected with a clear message) |
| Text/code files | yes | yes |
| Agent tools | yes | not in this version (plain chat) |

## Quick start

Requirements: **Node.js 20.12 or newer** (22.13+ if you want the "run code" tool). Nothing to install.

```bash
git clone https://github.com/zakadjahra-lgtm/sky-ai-.git
cd sky-ai-
cp .env.example .env      # add ANTHROPIC_API_KEY (or another provider key)
npm start
```

Open <http://localhost:3000>. Without any key Sky starts in **demo mode** (no AI) so you can look around.

### Add a provider

Edit `.env`, restart, then pick it in **Settings → AI provider** (optionally type a model or press **Load list**):

| Provider | Variables |
| --- | --- |
| Anthropic | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_MAX_TOKENS` |
| OpenAI | `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` |
| OpenRouter | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` |
| Groq | `GROQ_API_KEY`, `GROQ_MODEL` |
| Ollama (local) | `OLLAMA_BASE_URL`, `OLLAMA_MODEL` |
| Custom | `CUSTOM_BASE_URL` (required), `CUSTOM_API_KEY`, `CUSTOM_MODEL`, `CUSTOM_NAME` |

Default model names are only starting points. Providers retire models, so set `*_MODEL` or use **Load list**.

## Assistant tools

Settings → **Assistant tools** lets you switch each group on or off. They are on by default with Anthropic; the assistant decides when to use them.

| Group | What it does | Notes |
| --- | --- | --- |
| Web search | Live search | Anthropic's server-side tool. It must be enabled for your Anthropic account/organization. Turn it off here if you get an error about it |
| Read web pages | Downloads a public URL and extracts the text | Blocks localhost, private networks and cloud-metadata addresses (SSRF), re-checked on every redirect and at connect time. 2 MB / 15 s limits |
| Run JavaScript | Executes code and returns the output | See *Code execution* below |
| Files | `list_files`, `read_file`, `write_file` in the `workspace/` folder | Confined to that folder, no symlinks, 1 MB per file. Download or delete files in Settings → Workspace files, or from the step inside the reply |
| Date and time | Current time in any time zone | |

The agent loop runs on the server (`server/agent.js`): ask the model, run the tools it requests, send results back, repeat (max 12 steps).

### Code execution: read this before enabling it for others

The "Run JavaScript" tool starts a separate Node process with the **Node permission model** (no file system, no child processes, no workers), an **empty environment** (no API keys), a throwaway working directory, a 10 s timeout, a 256 MB heap cap and an output cap.

It is **not a complete sandbox**. Node cannot restrict network access, so the executed code can still make network requests (including to your local network). Therefore:

- It is **on by default only when Sky listens on `127.0.0.1`** (just you). On a network address it is off unless you set `SKY_CODE_EXEC=1`.
- It requires **Node 22.13 or newer**; on older versions the tool is disabled.
- If other people can use your Sky, or you cannot trust the model's input (for example it reads untrusted web pages), keep it off or run Sky in a container without access to your internal network.

## Attachments

Attach with the paperclip, drag files onto the window, or paste an image. Limits: 8 files per message, images up to 5 MB (larger images are resized in the browser to 2000 px JPEG), PDFs up to 10 MB, text files up to 200,000 characters. Text and code files are inlined into your message; images and PDFs are sent as native content blocks.

Images and PDFs are kept in memory only: **after you reload the page, earlier images/PDFs are no longer sent** (a small note tells the model they are unavailable) because they would not fit in browser storage. Text files and thumbnails persist.

## Install as an app

Open Sky in Chrome, Edge or Safari and use *Install app* (Settings → *Install the app*) or "Add to Home Screen". Browsers require **HTTPS** for installation, except on `localhost`. See [docs/DEPLOY.md](docs/DEPLOY.md) to host it.

## API key from the interface

Open **Settings → API key**, paste the key and press Save. It is stored only on the machine that runs Sky (file `.sky-keys.json`, readable only by your OS user on Linux/macOS), works immediately, is never returned to the browser and is not shown again. You can remove it from the same place. It is **plain text on disk** (like a `.env` file), not encrypted, so keep the Sky folder private. On a shared server set `SKY_LOCK_KEYS=1` to disable editing from the UI. A key in the real environment or `.env` takes priority over a saved one.

## Builder mode

Under the message box (Anthropic provider) switch on **Builder mode** and describe what you want: a Minecraft plugin or server setup, a Discord bot, a browser game, a 2D/3D design, a website. Sky plans it, writes the files into the `workspace` folder (visible in Settings), adds a README with the run steps, and tells you what it could not verify.

- **Preview** button on `html`/`svg` code blocks and on HTML files in Settings opens the project in an isolated sandbox (no access to Sky or your account; network only to cdnjs/jsDelivr/unpkg so Three.js and similar libraries load).
- **Download all (ZIP)** in Settings → Workspace files.
- Honest limits: Sky cannot run Java, Python, Minecraft or Discord code itself, so those projects are written but **not executed or tested by Sky**; you run them on your machine. Quality depends on the model you choose. Previews cannot use `localStorage` (sandbox).

## Windows

Download **`Sky.exe`** from the [Releases page](https://github.com/zakadjahra-lgtm/sky-ai-/releases) and double-click it. It is a single file with the UI embedded: on first run it creates `.env` next to the exe (add your `ANTHROPIC_API_KEY`, then restart) and opens your browser at `http://127.0.0.1:3000`. Without a key it runs the offline demo. Workspace files go in a `workspace` folder next to the exe.

Windows SmartScreen may warn because the exe is unsigned: *More info → Run anyway*. The JavaScript code-execution tool is disabled in the exe (needs a separate Node); web search, page reading, files and attachments work.

The exe is built by GitHub Actions (**Actions → Windows EXE**) on a Windows runner, which also starts it and checks the page and demo chat before publishing. I could not run the exe myself. If you prefer, **`Start-Sky.bat`** still starts Sky from source with an installed Node.js 22.13+.

## Deploy

[docs/DEPLOY.md](docs/DEPLOY.md) covers Render (one-click blueprint), any Docker host, and a VPS with Docker + Caddy (automatic HTTPS). Sky **refuses to start on a public address without `SKY_ACCESS_TOKEN`**, and shows a login screen asking for it.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address. `0.0.0.0` exposes Sky (requires the token) |
| `SKY_ACCESS_TOKEN` | empty | Password for the API/UI, 12+ characters. Required when not on loopback |
| `SKY_ALLOW_OPEN` | unset | `1` skips the token requirement (only if the network is already protected) |
| `SKY_RATE_LIMIT` | `30` | Chat requests per minute per IP. Wrong-token attempts are limited to 10 per minute per IP |
| `SKY_TRUST_PROXY` | `0` | `1` only behind a trusted reverse proxy |
| `SKY_WORKSPACE` | `./workspace` | Folder for the assistant's files |
| `SKY_CODE_EXEC` | auto | `1` force on, `0` off (auto = on only on loopback) |
| `SKY_WEB_SEARCH`, `SKY_FETCH` | on | `0` disables the tool |
| `SKY_FETCH_ALLOW_PRIVATE` | off | `1` lets the page-reading tool reach private networks |
| `ANTHROPIC_WEB_SEARCH_TOOL` | `web_search_20250305` | Tool version, if Anthropic ships a newer one |

## Security notes

- **API keys live only in `.env` on the server.** The browser never receives them, the providers list only says configured / not configured, and upstream error messages are scrubbed of the key.
- `.env` is git-ignored, `.env.example` contains no secrets, `npm run check:secrets` scans the project (CI runs it).
- Public address without a token: Sky refuses to start. Put it behind HTTPS because the token travels as a bearer header.
- Everything the model reads from tools (web pages, files) is treated as untrusted data in the system prompt, but **prompt injection can never be ruled out**. That is another reason to keep code execution off on shared servers.
- Conversations are stored in your browser (`localStorage`) and sent only to the provider you selected. No database, no analytics.
- Markdown and tool output are rendered safely (escaped, restricted links, no inline scripts or styles under the CSP).

## Project layout

```
server/
  index.js  app.js            entry, routes, validation, auth, rate limits, files API
  agent.js                    provider-agnostic agent loop
  attachments.js              validation + per-provider conversion
  exposure.js                 refuses unsafe public configurations
  sse.js  errors.js
  providers/                  index.js (registry) openai-compatible.js anthropic.js demo.js
  tools/                      index.js fetch-url.js net-guard.js exec-js.js workspace.js
public/
  index.html  manifest.webmanifest  sw.js  css/style.css
  js/                         app.js markdown.js attachments.js steps.js store.js i18n.js icons.js dom.js
  assets/                     sky.png (identity image) + icons
test/                         node:test suites + helpers (scripted Anthropic mock)
Dockerfile  docker-compose.yml  render.yaml  deploy/Caddyfile  docs/DEPLOY.md
```

### Adding a provider

OpenAI-compatible service: one entry in `server/providers/index.js`:

```js
createOpenAICompatible({
  id: 'mistral', name: 'Mistral',
  keyEnv: 'MISTRAL_API_KEY', baseUrlEnv: 'MISTRAL_BASE_URL', modelEnv: 'MISTRAL_MODEL',
  defaultBaseUrl: 'https://api.mistral.ai/v1', defaultModel: 'mistral-small-latest',
})
```

A provider with tool support also implements `streamTurn()` and sets `supportsTools: true` (see `providers/anthropic.js`).

## API

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | `{ ok, authRequired }`, no auth |
| `GET /api/providers` | Providers, whether configured, capabilities (never keys) |
| `GET /api/capabilities` | Tool groups and whether each is available on this server |
| `GET /api/models?provider=id` | Model ids reported by the provider |
| `POST /api/chat` | `{ provider, model?, system?, temperature?, tools?, messages[] }`. Streams SSE events `{delta}`, `{tool}`, `{tool_result}`, `{note}`, then `{done}` or `{error}` |
| `GET /api/files`, `GET/DELETE /api/files/<path>` | The assistant's workspace |

## Development

```bash
npm run dev            # restart on change
npm test               # 66 automated tests
npm run check:secrets
```

## What is tested, and what is not

**Automated (`npm test`; CI runs Node 20 and 22)**
- Markdown renderer (escaping, links, code, tables, lists).
- Server: validation, security headers, path traversal, token auth, brute-force limit, cross-origin rejection, rate limiting, body limits.
- Tools: SSRF guard (private/loopback/metadata/IPv6/mapped/decimal/hex hosts, redirects, size and type limits), HTML-to-text, workspace confinement (traversal, symlinks, size, binary), code execution (file system and child processes denied, no secrets in env, timeout, output cap), exposure guard.
- Agent loop and the Anthropic adapter against a **scripted mock of the Messages API streaming format**: tool use round trip, tool errors, disabled tools, step limit, `pause_turn`, provider-side web search events, images/PDF/text blocks.
- OpenAI-compatible adapter: streaming, images as `image_url`, PDF rejection, error and key redaction.
- PWA: manifest, icons, service worker pre-cache list.

**Checked by hand in Chromium (Playwright), not part of the repo's suite**: full agent run with tool steps and file download, attachments (image + CSV), search step display, settings (tools, files, install), service worker activation and offline shell, token unlock screen, phone layout without horizontal overflow. This run used the mock server above.

**Not tested: please verify on your side**
- **Live calls to the real Anthropic API** (tool use, web search, PDF/image input) and to OpenAI, OpenRouter, Groq, Ollama. The code follows the documented formats, but no real key was used. Web search must be enabled for your Anthropic account.
- Building and running the **Docker image**, the **Render blueprint**, Caddy/HTTPS, and installing the app on a phone (iOS/Android). The sandbox where this was built could not do these.
- Code execution on Node versions other than 22.23; Windows and macOS; Safari and Firefox; screen readers.
- The app icons were upscaled from the 250 px source image, so the 512 px icon is slightly soft. Provide a larger original for crisper icons.

**Known limitations**
- Agent tools only with Anthropic; other providers get plain chat.
- No syntax highlighting in code blocks.
- Conversations live in one browser (no sync, no accounts). Old images/PDFs are not re-sent after a reload.
- Code execution can reach the network (see above).
- Long conversations send the last 40 messages.

## License

[MIT](LICENSE)
