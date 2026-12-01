# Changelog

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
