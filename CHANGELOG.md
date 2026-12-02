# Changelog

## 1.3.1 — 2026-12-02

- Clear messages (Arabic/English) with the next step when the provider reports no API credit or an invalid key.

## 1.3.0 — 2026-12-02

- **API key from the interface:** Settings → API key. The key is stored on the server machine only (file `.sky-keys.json`, mode 0600 on Linux/macOS), takes effect immediately without a restart, is never sent back to the browser and is cleared from the field after saving. Can be removed from the same screen. `SKY_LOCK_KEYS=1` disables editing on shared servers. Keys from the real environment or `.env` still win at startup.
- Builder mode asks 2-3 short questions with suggested options first when a request is vague.

## 1.2.0 — 2026-12-02

**Builder mode** (Anthropic): a toggle under the message box that makes Sky build complete projects as files: Minecraft plugins/mods/datapacks/server setups, Discord/Telegram/Minecraft bots, browser games, 2D (SVG/canvas) and 3D (Three.js, glTF/OBJ, Blender scripts) designs, websites and tools. It writes files into the workspace, adds a README with run steps, and says honestly what it could not test.

- **Preview:** `html`/`svg` code blocks and workspace HTML projects open in a sandboxed iframe (no access to Sky, no network except a few CDNs).
- **Download ZIP** of the whole workspace or one project folder (`/api/files.zip?dir=`).
- Agent step limit raised to 30 in Builder mode.
- 75+ automated tests.

## 1.1.2 — 2026-12-01

- **Identity:** Sky now always introduces itself as Sky AI by marwandjahra, on every provider, instead of the underlying model's brand (it answered "I am ChatGPT" with an OpenAI-compatible provider).

## 1.1.1 — 2026-12-01

- **Windows:** single-file `Sky.exe` (Node single executable, UI embedded) built, smoke-tested and published by GitHub Actions on a Windows runner. First run creates `.env` next to the exe and opens the browser. Code execution is disabled in the exe.
- Server no longer depends on file layout (bundle-friendly), no top-level await.

## 1.1.0 — 2026-12-01

Sky becomes an agent you can install and host.

- **Agent tools (Anthropic):** web search (provider tool), page reading with SSRF protection, JavaScript execution under Node's permission model, a confined file workspace with download/delete, date and time. Tool steps are shown inside replies.
- **Attachments:** images (auto-resized), PDFs and text/code files via button, drag and drop or paste.
- **Installable PWA:** manifest, icons, service worker with offline shell, install card in Settings.
- **Hosting:** Dockerfile, docker-compose, Render blueprint, Caddyfile, `docs/DEPLOY.md`, login screen for `SKY_ACCESS_TOKEN`.
- **Security:** the server now refuses to start on a public address without a 12+ character `SKY_ACCESS_TOKEN` (override with `SKY_ALLOW_OPEN=1`); wrong-token attempts are rate limited; all non-GET requests are same-origin checked; code execution defaults to loopback only and needs Node 22.13+.
- 66 automated tests (was 25).

## 1.0.0 — 2026-12-01

First release.

- Multi-conversation chat UI (Arabic/English, RTL/LTR, light/dark, responsive).
- Streaming answers, Markdown rendering (tables, code blocks with copy, lists, quotes).
- Provider-agnostic backend: OpenAI, Anthropic, OpenRouter, Groq, Ollama, custom OpenAI-compatible, offline demo.
- Settings page: provider, model (with model listing), temperature, system prompt, theme, language.
- Security: server-side keys only, strict CSP, XSS-safe Markdown, optional access token, rate limiting, secret scanner.
- 25 automated tests and GitHub Actions CI.
