# Project Maria

[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Project Maria** is a multi-agent iMessage operations assistant for residential real-estate agents, built on the [Linq Blue](https://apidocs.linqapp.com) Messaging API.

To the real-estate agent texting from their phone, Maria is a single, responsive colleague. Behind the scenes, she coordinates eight specialized agents to handle real-time conversation, deep property and inbox research, native photo/audio/video/PDF comprehension, real-time email triage, scheduled proactive outreach, and background memory curation—backed by deterministic fact-grounding and cost guardrails.

---

## Key Capabilities

- **iMessage-Native Conversation UX** — Rolling burst batching (combines rapid multi-text bursts into one coherent turn), simulated human typing cadence with live typing-indicator refresh, native per-bubble reply threading, tapbacks/reactions, iMessage effects, group-chat participation routing, and a per-chat single-mouth lock so asynchronous follow-ups never interleave out of order.
- **Multi-Agent Orchestration Behind One Voice** — Fast front-line conversation (`Convo`) delegates deep research (`Ops`), multimodal media reading (`MM`), and memory curation (`Reflexion`) asynchronously, while `Composer`, `Autonome`, `Judge`, and `Fallfirm` keep every outbound bubble consistent with Maria's voice.
- **Property & People Intelligence (Gmail-Free)** — Integrates with the [DealMachine v2 API](https://api.v2.dealmachine.com) for property specs, ownership, equity, sale history, comps, and people enrichment. Read-only by default (`DEALMACHINE_ALLOW_WRITES=false`) with rate-limiting and page-size caps.
- **Read-Only Gmail Integration & Real-Time Push** — Per-user OAuth consent initiated directly in chat (`gmail.readonly`) with AES-256-GCM encrypted refresh tokens. Supports live Gmail search, a local substring-searchable email index, real-time Google Cloud Pub/Sub notifications (`users.watch`) with hourly backstop polling, structured contract PDF extraction, and Office/image/audio/video attachment reading.
- **Deterministic Fact-Grounding & Cost Guards** — A two-layer fidelity gate ([`src/agents/ops/fidelity.ts`](src/agents/ops/fidelity.ts)) verifies that hard facts (dollar figures, dates, phone numbers, emails, addresses, names, identifiers) come directly from tool outputs before reaching the user. Protected by per-task and daily token caps, per-step tool budgets, transient-error retry + failure escalation triage, and outbound guardrail scrubbers.
- **Three-Tier Memory Architecture** — Separates short-term research/flags, medium-term structured deal/contact facts, and long-term user preferences/directives, curated silently by `Reflexion` with per-agent injection matrices and prompt-injection defenses.
- **Provider-Agnostic LLM Routing** — Every LLM role independently selects its primary provider (`anthropic` or `openrouter`), model slug, reasoning/thinking effort, and token ceilings, with automatic cross-provider fallback on transient failures.
- **Built-In Admin & Diagnostics Dashboards** — Password-gated `/dashboard` for live agent-to-agent orchestration graphs, LLM spend & token analytics, per-turn cost breakdowns, active deals, user roster, memory inspection, and durable error logs, plus `/debug` for raw prompt traces.

---

## Architecture

```text
                               ┌──────────────────────────────────────────────────┐
                               │                Project Maria Server              │
                               │                                                  │
iMessage ──► Linq Blue ──► POST /webhook                                          │
                               │  ├─ Burst batching + per-chat mouth lock         │
                               │  ▼                                               │
                               │ Convo (front-line chat & router)                 │
                               │  ├─ Instant reply ─────────────────────► iMessage│
                               │  ├─ delegate_to_mm ──► MM (native media) ──► "   │
                               │  ├─ delegate_to_ops ──► Ops (tools + web)        │
                               │  │                       ├─ DealMachine REST     │
                               │  │                       ├─ Gmail & local index  │
                               │  │                       ├─ Contracts & PDFs     │
                               │  │                       ├─ Supabase pipeline    │
                               │  │                       ▼                       │
                               │  │                 Fidelity gate + triage        │
                               │  │                 (retry / escalation)          │
                               │  │                       ▼                       │
                               │  │                 Composer ────────────► iMessage
                               │  └─ update_memory ───► Reflexion (silent curator)│
                               │                                                  │
Gmail Push ──► POST /webhook/gmail (+ hourly backstop)                            │
                               │  └─► Judge (triage, fraud & alerts) ───► iMessage│
                               │                                                  │
Scheduler ─────────────────────┼──► Autonome (reminders & cron jobs) ───► iMessage│
                               │      └─ optionally runs Ops for fresh data       │
                               │                                                  │
Fallback / Confirmations ──────┴──► Fallfirm (in-voice recovery) ───────► iMessage│
                               └──────────────────────────────────────────────────┘
```

### Agent Roster

| Agent | Path | LLM Role | Responsibility |
|-------|------|----------|----------------|
| **Convo** | [`src/agents/convo/`](src/agents/convo) | `convo` | Front-line real-time chat voice; handles quick answers, preferences, reminders, OAuth prompts, and delegates deep work or media reads. |
| **Ops** | [`src/agents/ops/`](src/agents/ops) | `ops`, `ops_escalation`, `ops_mm` | Multi-step research & tool engine (DealMachine, Gmail, local search index, contract extraction, pipeline queries, web search) with deterministic fidelity checks, transient retry, and failure escalation. |
| **Composer** | [`src/agents/composer/`](src/agents/composer) | `convo` | Re-voices verified Ops results into natural iMessage bubbles without inventing or altering facts. |
| **MM** | [`src/agents/mm/`](src/agents/mm) | `mm` | Native multimodal reader for user-sent photos, videos, voice memos, PDFs, and documents; voices Maria's reply directly and persists private analysis for follow-up turns. |
| **Judge** | [`src/agents/judge/`](src/agents/judge) | `judge` | Evaluates new inbound Gmail messages for importance, urgency, deadlines, and suspected fraud; proactively surfaces critical mail and stays silent on noise. |
| **Autonome** | [`src/agents/autonome/`](src/agents/autonome) | `autonome` | Executes scheduled one-off and cron automations (user reminders, quiet-hours-held flags, Ops-scheduled follow-ups), optionally running Ops first for live data. |
| **Reflexion** | [`src/agents/reflexion/`](src/agents/reflexion) | `reflexion`, `reflexion_delegated` | Silent background memory curator (local-midnight daily passes, user-triggered updates, conservative self-wakes) maintaining medium- and long-term memory tiers and deal hygiene. |
| **Fallfirm** | [`src/agents/fallfirm/`](src/agents/fallfirm) | `fallfirm` | Recovery and confirmation voicer that turns tool outcomes or upstream failures into natural in-character messages so users never see hardcoded developer copy. |

Each persona lives in a `Context.md` file under `src/agents/<role>/` (plus `Progress.md` for mid-run updates) and follows the research-grounded principles in [`docs/PROMPTING_CHARTER.md`](docs/PROMPTING_CHARTER.md).

---

## Project Structure

```text
.
├── src/
│   ├── index.ts                 # Express server, burst batching, pacing, route mounting
│   ├── loadEnv.ts               # Layered config loader (deploy/app.env + local .env)
│   ├── agents/                  # 8 agent personas/clients, orchestrator, guardrails, fidelity gate
│   ├── llm/                     # Provider-agnostic Anthropic/OpenRouter client, budgets, media, transcription
│   ├── memory/                  # 3-tier memory wrappers, sanitization, state context, dossier/transcript
│   ├── pipeline/                # Autonome scheduler, email judge, Gmail watch/index, deal queries, bubbles
│   ├── services/                # DealMachine, Gmail, contract PDF extraction, attachments, parties, drafting
│   ├── state/                   # Per-chat mouth lock, burst merge, typing pacing, reply threading
│   ├── oauth/                   # Per-user Google OAuth routes + AES-256-GCM token encryption
│   ├── webhook/                 # Linq Blue webhook dedup/parsing + Gmail Pub/Sub push receiver
│   ├── db/                      # Supabase client, in-memory dev backend, typed repositories
│   ├── diagnostics/             # /dashboard admin GUI, /debug trace viewer, durable error log
│   ├── contacts/                # Contact enrichment across DB, Gmail, and DealMachine
│   └── linq/                    # Linq Blue API v3 client
├── supabase/migrations/         # Postgres schema & RPC migrations (16 files, 0001–0015)
├── deploy/                      # app.env baseline, Docker Compose, Caddyfile, GCP VM bootstrap scripts
├── scripts/                     # Index backfill, DealMachine smoke test, Judge eval, mock-mailer suite
└── docs/                        # Prompting charter & deployment docs
```

---

## Quick Start (Local Development)

### Prerequisites

- **Node.js 22+** and **npm**
- **OpenRouter** (`OPENROUTER_API_KEY`) and/or **Anthropic** (`ANTHROPIC_API_KEY`) API keys
  - By default, [`deploy/app.env`](deploy/app.env) routes roles to `openrouter` first with `anthropic` as the automatic fallback. Providing both keys works out of the box.
  - Native audio/video comprehension (`MM`, `Ops-MM`) and voice-memo transcription require `OPENROUTER_API_KEY` (Anthropic has no native audio/video input).
  - To run Anthropic-only for text/image/PDF turns, override `<ROLE>_PROVIDER=anthropic` in `.env`.
- A **[Linq Blue](https://apidocs.linqapp.com)** partner API token and bot phone number (for live iMessage)
- Optional integrations (can be added incrementally):
  - **Supabase** (Postgres persistence; omitted = in-memory dev store)
  - **DealMachine** API key (property/owner/people lookups)
  - **Google Cloud OAuth** (+ optional Cloud Pub/Sub for real-time Gmail push)

### 1. Install dependencies

```bash
git clone https://github.com/rivianpratama/Project-Maria.git
cd Project-Maria
npm install
```

### 2. Configure environment variables

Project Maria uses a **two-layer configuration model**:

- [`deploy/app.env`](deploy/app.env) — Committed non-secret baseline (ports, model slugs, pacing, safety caps, intervals).
- `.env` — Local secrets and dev overrides (gitignored).

> **Precedence note:** Locally ([`src/loadEnv.ts`](src/loadEnv.ts)), `.env` overrides `deploy/app.env`. In Docker production ([`deploy/docker-compose.yml`](deploy/docker-compose.yml)), `app.env` is listed after `.env` and wins on overlapping keys—so keep secrets strictly in the VM's `/opt/maria/.env` and shared config in `deploy/app.env`.

Copy the template and add your local keys:

```bash
cp .env.example .env
```

For a **zero-infrastructure local run**, keep these settings in `.env`:

```env
DATA_BACKEND=memory
AUTONOME_ENABLED=false
EMAIL_BACKSTOP_ENABLED=false
PORT=3000                         # optional: deploy/app.env defaults to 8080
ANTHROPIC_API_KEY=...
OPENROUTER_API_KEY=...
LINQ_API_TOKEN=...
LINQ_AGENT_BOT_NUMBERS=+1...      # your dev bot number
ALLOWED_SENDERS=+1...             # optional: restrict local bot to your own number
```

> **Important:** [`deploy/app.env`](deploy/app.env) sets `PORT=8080`. If you do not set `PORT=3000` in `.env`, the local server listens on **port `8080`**.

### 3. Run the dev server

```bash
npm run dev
```

Verify the server is healthy (adjust the port if you kept `8080`):

```bash
curl http://localhost:3000/health
```

### 4. Connect webhooks locally

Expose your local port with a tunnel (e.g., `ngrok http 3000`, or `8080` if using the default `app.env` port), then:

1. Point your **Linq Blue** webhook to `https://<your-tunnel>/webhook`.
2. *(Optional Gmail)* Set `PUBLIC_BASE_URL=https://<your-tunnel>` and `GOOGLE_OAUTH_REDIRECT_URI=https://<your-tunnel>/oauth/google/callback` in `.env`, and register that callback URI in Google Cloud Console.

---

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start development server with hot reload (`tsx watch src/index.ts`; persona `.md` files also hot-reload by mtime in dev). |
| `npm run build` | Compile TypeScript (`tsc`) and copy `src/agents/**/*.md` personas and `src/**/*.txt` bundled API docs into `dist/`. |
| `npm start` | Run the compiled production build (`node dist/index.js`). |
| `npm test` | Run the full unit test suite (`TZ=UTC tsx --test`; 992 tests across 111 test files). |
| `npm run backfill:index` | Backfill the local email search/deal index for connected accounts. |
| `npm run mock:mail` | Run the synthetic real-estate email test harness (see [`scripts/mock-mailer/README.md`](scripts/mock-mailer/README.md)). |

> **Build note:** `npm run build` must copy `Context.md` personas and bundled `.txt` reference files into `dist/`; the persona loader intentionally throws at boot if any persona file is missing.

---

## Configuration Reference

### Core Secrets & Runtime Overrides (`.env`)

| Variable | Required | Purpose |
|----------|----------|---------|
| `OPENROUTER_API_KEY` | Yes* | OpenRouter API key (default primary provider in `deploy/app.env`; required for native audio/video and transcription). |
| `ANTHROPIC_API_KEY` | Yes* | Anthropic API key (automatic fallback provider, or primary when `<ROLE>_PROVIDER=anthropic`). |
| `LINQ_API_TOKEN` | Yes (for iMessage) | Linq Blue partner API bearer token. |
| `LINQ_AGENT_BOT_NUMBERS` | Yes (for iMessage) | Comma-separated E.164 bot phone number(s). |
| `ALLOWED_SENDERS`, `IGNORED_SENDERS` | Optional | Comma-separated E.164 allowlist (handy in local dev) / blocklist for inbound messages. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Prod only | Supabase Postgres connection (omit or set `DATA_BACKEND=memory` for in-memory dev mode). |
| `DEALMACHINE_API_KEY` | Optional | Enables DealMachine v2 property, owner, comps, and people lookups. |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` | Optional | Enables per-user read-only Gmail OAuth (`gmail.readonly`). |
| `TOKEN_ENCRYPTION_KEY` | If Gmail enabled | 32-byte base64 or hex key encrypting Gmail refresh tokens at rest (AES-256-GCM). |
| `GMAIL_PUBSUB_TOPIC`, `GMAIL_PUSH_VERIFY_TOKEN` | Optional | Enables real-time Gmail push via Cloud Pub/Sub (`POST /webhook/gmail`). |
| `DASHBOARD_PASSWORD` | Optional | Password enabling and protecting `/dashboard` (fails closed / locked when unset). |
| `DEBUG_TOKEN` | Optional | Query/header token (`?token=` or `x-debug-token`) gating `/debug` (unset = localhost-only). |

*\*At least one LLM provider key is required; both are recommended for cross-provider fallback and full multimodal support.*

### Per-Role Models & Safety Guards (`deploy/app.env`)

Every LLM role (`CONVO`, `OPS`, `OPS_ESCALATION`, `OPS_MM`, `CLASSIFY`, `AUTONOME`, `JUDGE`, `FALLFIRM`, `MM`, `REFLEXION`, `REFLEXION_DELEGATED`) supports:

- `<ROLE>_PROVIDER` (`anthropic` | `openrouter`) — Primary provider; the other serves as automatic fallback on transient errors.
- `<ROLE>_MODEL` / `<ROLE>_MODEL_OPENROUTER` — Provider-specific model slugs (verify slugs against live provider catalogs when self-hosting).
- `<ROLE>_THINKING` (`adaptive` | `on` | `off`) & `<ROLE>_EFFORT` (`low` | `medium` | `high` | `xhigh` | `max` | `off`).
- `<ROLE>_MAX_TOKENS` — Output/reasoning token ceiling.

Key operational guardrails (see [`deploy/app.env`](deploy/app.env) for the complete annotated list):

- **Daily & Per-Task Token Caps**: `OPS_DAILY_TOKEN_CAP`, `JUDGE_DAILY_TOKEN_CAP`, `LLM_DAILY_TOKEN_CAP`, `OPS_TASK_TOKEN_BUDGET`
- **Fidelity Enforcement**: `FIDELITY_ENFORCE` (`all` | `hard` | `off`, default `all`)
- **Tool & Search Limits**: `OPS_WEB_SEARCH_ENABLED`, `OPS_WEB_SEARCH_MAX_USES`, `OPS_PARALLEL_TOOLS`, `DEALMACHINE_ALLOW_WRITES`
- **Recovery & Curation Switches**: `OPS_RETRY_ENABLED`, `OPS_ESCALATION_ENABLED`, `REFLEXION_ENABLED`

---

## Database Setup (Supabase)

For production or persistent local testing:

1. Create a [Supabase](https://supabase.com/) project and set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env` (with `DATA_BACKEND=supabase` or unset).
2. Apply all **16 SQL migration files** in [`supabase/migrations/`](supabase/migrations) in alphabetical/filename order (`0001_init.sql` through `0015_turncost_user_chats.sql`) via the Supabase SQL Editor or `psql`.
   - *Note:* Two files share the `0006_` prefix (`0006_automations_claim_retire.sql` and `0006_diagnostic_turns.sql`); both must be applied, so prefer SQL Editor / `psql` over `supabase db push` unless you renumber them.

Migrations provision tables and RPCs for conversations, deals, contract facts, deadlines, contacts, automations, the local email search index, 3-tier memory + Reflexion state, sent/inbound reply threading, token/truncation ledgers, diagnostic turn history, and durable error logs.

---

## HTTP Endpoints

| Endpoint | Purpose |
|----------|---------|
| `POST /webhook` | Primary Linq Blue webhook receiver (`Convo` → `Ops` / `MM` / `Reflexion`). |
| `POST /webhook/gmail` | Google Cloud Pub/Sub push receiver for real-time inbound email triage (`Judge`). |
| `GET /oauth/google/callback` | Per-user Gmail OAuth redirect handler (backfills index & registers push watch on connect). |
| `GET /dashboard` | Password-gated admin GUI (overview, live orchestration graph, LLM analytics, turn costs, deals, users, memory inspector, error log). |
| `GET /debug` | Lightweight in-memory prompt diagnostics viewer (token-gated or localhost-only). |
| `GET /health` | Health check returning `{ status: "ok", timestamp, persona }` with live persona fingerprints. |
| `POST /webhook/deepseek` | Legacy single-agent webhook kept as a regression anchor (unused in production). |

---

## Deployment

Project Maria ships with a multi-stage [`Dockerfile`](Dockerfile), [`deploy/docker-compose.yml`](deploy/docker-compose.yml), automatic HTTPS via [`deploy/Caddyfile`](deploy/Caddyfile), a GCP Compute Engine bootstrap script ([`deploy/gcp-setup.sh`](deploy/gcp-setup.sh)), and GitHub Actions CI/CD ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)) over an IAP SSH tunnel.

- Operational runbook: **[`DEPLOY.md`](DEPLOY.md)**
- Step-by-step beginner guide: **[`DEPLOY_WALKTHROUGH.md`](DEPLOY_WALKTHROUGH.md)**

---

## Security & Privacy

- **Least-Privilege Gmail Access** — Uses `gmail.readonly` only; users can unlink anytime in chat via a confirmation-gated `disconnect_gmail` flow. Refresh tokens are encrypted at rest with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`).
- **Fail-Closed Gmail Push** — `POST /webhook/gmail` requires `?token=<GMAIL_PUSH_VERIFY_TOKEN>` and rejects unauthenticated requests (`403`) in production if the secret is unset.
- **Read-Only External Data by Default** — DealMachine mutations and paid endpoints are blocked unless `DEALMACHINE_ALLOW_WRITES=true`.
- **Prompt-Injection Defenses** — Email bodies, user memory payloads, and directives are isolated inside explicit data tags with tag-breakout neutralization, section-level safety screening, and outbound internal-tool/scaffolding redaction.
- **Gated Observability** — `/dashboard` uses rate-limited password auth with `HttpOnly` signed session cookies and fails closed (locked) when `DASHBOARD_PASSWORD` is unset; `/debug` requires `DEBUG_TOKEN` outside localhost.

---

## Further Reading

- [`docs/PROMPTING_CHARTER.md`](docs/PROMPTING_CHARTER.md) — Research-grounded prompting and persona engineering principles behind Maria's agents.
- [`DEPLOY.md`](DEPLOY.md) & [`DEPLOY_WALKTHROUGH.md`](DEPLOY_WALKTHROUGH.md) — Production deployment on GCP Compute Engine with Caddy + Docker.
- [`scripts/mock-mailer/README.md`](scripts/mock-mailer/README.md) — Synthetic real-estate email test corpus for evaluating search, extraction, and Judge behavior.

---

## License

MIT — see [`LICENSE`](LICENSE). Built on the [Linq Blue](https://apidocs.linqapp.com) Messaging API.
