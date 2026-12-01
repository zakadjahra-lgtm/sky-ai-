# Deploying Sky

Sky is one Node.js process with no database. To use it from any device you host it somewhere with
HTTPS and protect it with an access token, because anyone who reaches it can spend your API credits.

> I could not deploy this for you or test these recipes on a real host from my environment. They use
> standard Docker / Render / Caddy features, but treat the first deploy as something to verify.

## 0. Prepare

Generate an access token (at least 12 characters, longer is better):

```bash
openssl rand -hex 24
```

Sky **refuses to start** on a public address (`HOST=0.0.0.0`) without `SKY_ACCESS_TOKEN`.

## A. Render (easiest, free plan available)

1. Push the repository to your GitHub account (already done if you cloned from it).
2. On <https://render.com>: **New → Blueprint**, pick the repository. `render.yaml` is picked up automatically.
3. When asked, set `ANTHROPIC_API_KEY` (or add another provider variable later in **Environment**).
4. Open the service URL. Sky asks for the access token: copy `SKY_ACCESS_TOKEN` from the service's **Environment** tab.
5. Open the URL on your phone and choose *Install app* / *Add to Home Screen*.

Notes: the free plan sleeps when idle (first request is slow) and has no persistent disk, so files the
assistant creates are lost on restart. Code execution stays **off** by default on a hosted server.

## B. Railway / Fly.io / any Docker host

Use the `Dockerfile` at the repository root. Set these variables: `ANTHROPIC_API_KEY`, `SKY_ACCESS_TOKEN`,
`SKY_TRUST_PROXY=1`. The platform provides `PORT`. Mount a volume at `/data` if you want files to persist.

## C. Your own server (VPS) with Docker + HTTPS

```bash
git clone https://github.com/zakadjahra-lgtm/sky-ai-.git && cd sky-ai-
cp .env.example .env        # set ANTHROPIC_API_KEY and SKY_ACCESS_TOKEN, SKY_TRUST_PROXY=1
docker compose up -d --build
```

Then put HTTPS in front with Caddy (automatic certificates), using `deploy/Caddyfile` with your domain:

```bash
sudo apt install caddy
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile   # edit the domain first
sudo systemctl reload caddy
```

nginx users: add `proxy_buffering off;` and `proxy_read_timeout 600s;` so streaming works.

## D. Without Docker

```bash
HOST=0.0.0.0 SKY_ACCESS_TOKEN=... ANTHROPIC_API_KEY=... node server/index.js
```
Run it under systemd or pm2, behind a reverse proxy with HTTPS.

## Security checklist

- [ ] HTTPS in front (the token travels as a bearer header)
- [ ] `SKY_ACCESS_TOKEN` is long and random
- [ ] `SKY_TRUST_PROXY=1` only when a trusted proxy sets `X-Forwarded-For`
- [ ] `SKY_CODE_EXEC` left off unless only you can reach Sky (see README, "Code execution")
- [ ] API keys exist only in the host's environment, never in the repository
