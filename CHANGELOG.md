# Changelog

## 1.0.0 — 2026-12-01

First release.

- Multi-conversation chat UI (Arabic/English, RTL/LTR, light/dark, responsive).
- Streaming answers, Markdown rendering (tables, code blocks with copy, lists, quotes).
- Provider-agnostic backend: OpenAI, Anthropic, OpenRouter, Groq, Ollama, custom OpenAI-compatible, offline demo.
- Settings page: provider, model (with model listing), temperature, system prompt, theme, language.
- Security: server-side keys only, strict CSP, XSS-safe Markdown, optional access token, rate limiting, secret scanner.
- 25 automated tests and GitHub Actions CI.
