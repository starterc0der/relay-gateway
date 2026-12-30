# Relay

**A self-hosted LLM key gateway.** Your apps call one OpenAI-compatible endpoint with a Relay key. Behind it, Relay spends a pool of provider keys, fails over to the next key or model inside the same request, rests keys that hit limits, and shows all of it in a live dashboard.

Built for the "many free OpenRouter keys" setup: free daily limits get spread across keys, and busy free models fall through to the next one in the chain. Your app never sees the error.

```
your app ──► POST /v1/chat/completions  {"model": "smart"}
                │
             Relay  ── route "smart" → [model A, model B, model C]
                │       × key pool (round robin / priority / weighted / latency / cost)
                ▼
            OpenRouter  (key 1, key 2, key 3 …)
```

## Features

- **OpenAI-compatible API**: `/v1/chat/completions` (streaming too), `/v1/models` and `/v1/usage`. Any OpenAI SDK works if you change the base URL.
- **Virtual models (routes)**: a name like `smart` maps to an ordered fallback chain of real models, with a strategy, max attempts and a timeout.
- **Safe passthrough**: only standard OpenAI chat fields are forwarded (provider-routing fields are dropped) and `max_tokens` is capped at 32768.
- **Failover inside one request**: busy model hosts, 5xx errors and timeouts move on to the next model or key before the client ever gets an error. An optional *First token within* limit drops a streamed try that is slow to start. A stream that has started is never cut off.
- **Duplicate keys refused**: the same API key can't be added twice (checked with a keyed hash, never the plain key).
- **Key health judged from real traffic**: revoked keys are removed, rate-limited keys cool down until their reset, daily-capped keys come back at UTC midnight. Every 60 s a no-token check catches dead keys early.
- **Free and paid tiers**: free keys only serve `:free` models. Free usage also shows an *equivalent cost* at the paid model's price.
- **Clients**: each app gets its own Relay key, with rate limits and optional self-service through the client portal at `/portal`.
- **Guardrails per client**: a system prompt added to every call, blocked phrases (whole words, checked before any provider is called, optionally on answers too, streams included) and masking of emails, phone numbers and card numbers. You set them on the client page; clients can add their own in the portal but never remove yours. Blocked requests get `400 guardrail_blocked` and show in Logs.
- **Playground**: send a test request as any client and watch the answer stream in live, with the key, model, latency, cost and every failover try. Answers display formatted Markdown.
- **Dashboard**:
  - Overview with a live key pool (server-sent events).
  - Usage and cost, request logs and a health monitor.
  - Alerts, which are shown in the dashboard only and never sent anywhere.
  - Dark and light themes.
- **Security**: provider keys are encrypted at rest (AES-256-GCM with `MASTER_KEY`) and never shown again after you save them. Dashboard roles are owner, admin and viewer, with optional TOTP.
- **Providers**: OpenRouter, Groq and NVIDIA (build.nvidia.com) are built in, and any mix can serve the same route. Adding another provider means writing one adapter file.

## Stack

Node 26 (native TypeScript, no build step), Fastify 5, Postgres 17, Redis 7, React 18 with Vite.

```
server/   gateway, admin API, client portal, worker (health checks, usage ingest, alerts, price sync)
web/      dashboard (React), built into web/dist and served by the API
```

## Quick start

Needs **Node 26** and **Docker**.

```bash
cp .env.example .env
# in .env set MASTER_KEY (openssl rand -hex 32), POSTGRES_PASSWORD and REDIS_PASSWORD (openssl rand -hex 24 each),
# and put the same two passwords into DATABASE_URL and REDIS_URL
npm run infra                              # Postgres :5433, Redis :6380
(cd server && npm i) && (cd web && npm i)
npm run build                              # dashboard → web/dist
npm run api                                # http://localhost:4000
npm run worker                             # in a second terminal
```

Open http://localhost:4000. On a fresh install, the first visit creates the **Owner** account.

To run everything in Docker instead: `npm run build && docker compose --profile app up -d --build`.

For dashboard development, run `npm run web` (Vite on :5173, proxies to :4000). Run the tests with `npm test`.

> ⚠️ Keep `MASTER_KEY` safe and backed up. Without it, the stored provider keys can't be decrypted.

## First steps

1. **Provider Keys › Add key**: paste an OpenRouter, Groq or NVIDIA key and pick *Free* or *Paid*. Free OpenRouter keys only serve `:free` models. Free Groq and NVIDIA keys serve every model, within each provider's rate limits.
2. **Routing & Models › New virtual model**: give it a name (e.g. `smart`) and add models in fallback order. Round robin spreads free daily limits across keys. Set **Max attempts** to the length of the chain so every model gets tried.
3. **Clients › Create client**: copy the Relay key. It is shown only once.
4. Call it:

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "Authorization: Bearer rl_live_..." \
  -H "Content-Type: application/json" \
  -d '{"model":"smart","messages":[{"role":"user","content":"Hello"}]}'
```

Or with any OpenAI SDK:

```python
from openai import OpenAI
client = OpenAI(base_url="http://localhost:4000/v1", api_key="rl_live_...")
client.chat.completions.create(model="smart", messages=[{"role": "user", "content": "Hello"}])
```

From inside a Docker container, use `http://host.docker.internal:4000/v1`. On Linux, also add `extra_hosts: ["host.docker.internal:host-gateway"]` to that service.

## How keys are judged

| Signal | Effect |
|---|---|
| 401 / revoked | Key rests until a 1-token probe confirms it, then removed. A manual Restore probes the key first. |
| 402 / no credits | Same: removed only when the probe also fails, so a request with a huge `max_tokens` can't remove a key |
| 429 short (per minute) | Cools down until the provider's reset time; repeats back off from 30 s up to 15 min |
| 429 free daily cap | Exhausted until the reset (UTC midnight), then back automatically |
| 5xx / network error | 3 in 60 s puts the key into cooldown |
| Route timeout | Next model; the key is not blamed (a huge request can cause it) |
| Model host busy (502/503, upstream 429) | Next model in the chain; the key is not blamed |
| 404 model | That model is disabled on that key only, once a plain 1-token request to it also gets 404 |
| 400 / bad prompt | Returned to the client; never blamed on a key |

When a key leaves cooldown it gets one 1-token probe on the probe model (set under Health Monitor › Probe settings).

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `MASTER_KEY` | *required* | 64 hex chars; encrypts provider keys |
| `POSTGRES_PASSWORD` | *required* | Database password (docker-compose) |
| `REDIS_PASSWORD` | *required* | Redis password (docker-compose) |
| `DATABASE_URL` | *required* | `postgres://relay:<POSTGRES_PASSWORD>@127.0.0.1:5433/relay` |
| `REDIS_URL` | *required* | `redis://:<REDIS_PASSWORD>@127.0.0.1:6380` |
| `PORT` | `4000` | |
| `COOKIE_SECURE` | `false` | Set `true` when the dashboard is served over HTTPS |
| `TRUST_PROXY` | empty | Only behind a reverse proxy or tunnel: its IP or CIDR (e.g. `127.0.0.1`), so login limits see real client IPs. Leave empty when clients connect directly. |

## Deploying (Vercel + Render + Neon + Redis)

- **Render web service** (API and worker in one service; free Render has no background worker): Root directory `server`, build `npm ci`, start `npm start`. Env: `MASTER_KEY`, `DATABASE_URL` (Neon, with `?sslmode=require`), `REDIS_URL` (`rediss://...`), `COOKIE_SECURE=true`. If either process dies, `npm start` exits and Render restarts the service.
- **Vercel** (dashboard): Root directory `web`. Replace `YOUR-APP.onrender.com` in `web/vercel.json` with the Render address. The rewrites make `/api` and `/v1` same-site, so the login cookie works.
- **Settings › Public API base URL**: set it to the Render address, so client snippets point straight at the API.
- **Keep-alive**: `GET /healthz` returns `{"ok":true}` without touching the database or Redis. Ping it at least every 14 minutes so the free Render service doesn't sleep.

## Adding a provider

1. Implement `ProviderAdapter` in `server/src/providers/types.ts`: `chat`, `classify`, `checkKey`, `probe` and `listModels`.
2. Register it in `server/src/providers/index.ts`.

The gateway, router, health checks and UI pick it up from there.

## Not built yet

Prometheus/Grafana metrics and outbound alert delivery (email, Slack and so on).
