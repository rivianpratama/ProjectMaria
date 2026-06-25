# Project Maria — Real-Estate Ops Assistant

![Demo Screenshot](demo.png)

Project Maria is a two-agent assistant for a licensed residential real-estate agent, reachable over iMessage via the [Linq Blue](https://apidocs.linqapp.com) API. A warm **Convo agent** (Claude Haiku) talks to the agent and replies instantly; it **delegates** deep work to an **Ops agent** (Claude Opus) that pulls property/owner/people intelligence from DealMachine (no Gmail required), reads the agent's Gmail when a task needs their own inbox, runs cross-deal pipeline views, and proactively flags deadlines.

## Architecture

```
iMessage ─ Linq ─▶ /webhook ─▶ Convo agent (Haiku)
                                 │  instant reply
                                 │  delegate_to_ops ──▶ Ops agent (Opus)
                                 │                        ├─ DealMachine REST (property/people/owner/comps, Gmail-free)
                                 │                        ├─ Gmail read-only (contracts/PDF, parties, history)
                                 │                        └─ Supabase (deals, deadlines, contacts)
                                 ◀── re-voiced follow-up (composeFollowUp) ──┘
Proactive sweeper ── every 30m ── Supabase reminders ──▶ unprompted iMessage (deadline alerts)
Email poller ── every 15m ── triages new Gmail ──▶ dynamic reminders (when Gmail connected)
```

- **LLM layer** (`src/llm`): `callLLM` tries Anthropic, falls back to OpenRouter on transient errors. Tool-calls and vision are normalized to one neutral shape. Voice memos are transcribed via OpenRouter audio.
- **Agents** (`src/agents`): `convo/` (front-line, webhook contract), `ops/` (back-line `runTask` loop), `orchestrator.ts` (`runOpsAndFollowUp`), with personas in each `Context.md`.
- **Services** (`src/services`): `dealmachine`, `gmail`, `contracts` (PDF extraction), `parties`, `clientHistory`, `drafting`.
- **Data** (`src/db` + `supabase/migrations`): Supabase Postgres with an in-memory dev fallback; `src/state/conversation.ts` is a compatibility shim.
- **OAuth** (`src/oauth`): per-user Gmail consent started in chat; AES-256-GCM-encrypted refresh tokens.
- **Pipeline** (`src/pipeline`): cross-deal queries, the proactive `sweeper`, and email ingestion + triage.

## Features

- **Two-agent design** — a warm Haiku Convo agent replies instantly and delegates substantive work to an Opus Ops agent, then re-voices the result as a natural follow-up.
- **First-principles intent handling** — every message is read as real-estate work, casual off-topic, opinion, out-of-depth, or harmful, and routed accordingly. Anything needing real data or numbers is delegated rather than refused.
- **DealMachine intelligence (Gmail-free)** — property, owner, people, and comps lookups through one read-only-by-default client. Mutations and spend are gated behind `DEALMACHINE_ALLOW_WRITES`.
- **Gmail read-only OAuth** — per-user consent started in chat; encrypted refresh tokens. Used for contract/PDF extraction, party identification, and client history when a task needs the agent's own inbox.
- **Email triage + dynamic reminders** — once Gmail is connected, an in-process poller triages new mail and creates deadline reminders whose cadence scales with severity.
- **Proactive deadline sweeper** — fires due reminders as unprompted iMessages so deadlines aren't missed.
- **Durable per-agent memory** — a living markdown dossier plus structured preferences, refreshed after replies and injected into the Convo prompt each turn for non-forcing onboarding.
- **Configurable models** — every role (convo/ops/classify) and provider (Anthropic/OpenRouter) is set via `.env`.
- **Diagnostics dashboard** — `GET /debug` shows the prompts/responses between agents and the delegation graph, guarded by a token (or localhost-only).

## Local development

1. `npm install`
2. Copy `.env.example` → `.env`. For a no-infra local run, set `DATA_BACKEND=memory` and `SWEEP_ENABLED=false`, and provide `ANTHROPIC_API_KEY` (plus `OPENROUTER_API_KEY` for the fallback and voice-memo transcription).
3. `npm run dev` → `GET /health` should return `{ status: "ok" }`.
4. Expose the server with `ngrok http 3000`, point the Linq Blue webhook at `https://<ngrok>/webhook`, and set `GOOGLE_OAUTH_REDIRECT_URI` to `https://<ngrok>/oauth/google/callback` (also register it in the Google Cloud Console). See [`docs/DEPLOY.md`](docs/DEPLOY.md) §2 for details.

`npm run build` runs `tsc`, then copies `src/agents/**/*.md` into `dist/agents` and `src/**/*.txt` into `dist` (the personas and bundled docs must ship to `dist`; the loader throws at boot if a `Context.md` is missing).

## Configuration

All configuration lives in environment variables. Copy [`.env.example`](.env.example) → `.env` and fill in the keys; the file documents every option inline. The essentials:

| Variable | Purpose |
|----------|---------|
| `ANTHROPIC_API_KEY` | Primary LLM provider (Convo, Ops, classify). |
| `OPENROUTER_API_KEY` | Fallback provider and voice-memo transcription. |
| `LINQ_API_TOKEN`, `LINQ_AGENT_BOT_NUMBERS` | Linq Blue partner token and the bot's iMessage number(s). |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Postgres data layer (omit to use the in-memory dev fallback). |
| `DEALMACHINE_API_KEY` | Property/owner/people intelligence (read-only by default). |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` | Per-user Gmail read-only OAuth. |
| `TOKEN_ENCRYPTION_KEY` | 32-byte key (base64/hex) encrypting Gmail refresh tokens at rest. |
| `DEBUG_TOKEN` | Gates the `/debug` dashboard (unset = localhost-only). |
| `SWEEP_ENABLED`, `EMAIL_POLL_ENABLED` | Toggle the proactive sweeper and email poller. |

Models and provider slugs, reply-pacing knobs, and DealMachine rate/spend limits are all configurable — see `.env.example` for the full annotated list.

## Models

| Role | Model |
|------|-------|
| Convo agent | `claude-haiku-4-5` |
| Ops agent | `claude-opus-4-8` |
| Classification | `claude-haiku-4-5` |
| Voice-memo transcription | `google/gemini-2.5-flash` (via OpenRouter) |

Each role also has an `*_OPENROUTER` slug used on fallback. All are overridable in `.env`.

## HTTP endpoints

| Endpoint | Purpose |
|----------|---------|
| `POST /webhook` | Linq Blue webhook receiver (Convo agent). |
| `GET /oauth/google/callback` | Gmail OAuth redirect handler. |
| `GET /debug` | Diagnostics dashboard (token-gated; PII-bearing). |
| `GET /health` | Health check. |

## Deployment

Maria runs on a GCP Compute Engine VM as Docker containers (the app plus Caddy for HTTPS), with auto-deploy on push via GitHub Actions. Production config lives in `/opt/maria/.env` (`PORT=8080`).

See [`DEPLOY.md`](DEPLOY.md) for the operational runbook and [`DEPLOY_WALKTHROUGH.md`](DEPLOY_WALKTHROUGH.md) for a step-by-step beginner guide.

## License

MIT
