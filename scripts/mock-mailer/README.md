# Mock Mailer — a realistic real-estate inbox for testing Maria

This toolkit fills a **real Gmail account** with a dense, realistic corpus of real-estate
transaction email — sent over **real SMTP**, from real accounts, with real contract-PDF
attachments — so Maria can be tested end-to-end against genuine inbound mail (real delivery, real
Gmail threading/categorization, and the live email-judge/reminder pipeline).

The corpus is built from `Project Maria Sample Queries V1.docx`: every Gmail-backed capability
(contract intelligence, deadline sweeps, party coordination, client history, drafting context) has
matching threads, plus deliberate edge cases (see [ANSWERS.md](ANSWERS.md)).

> **What you must do by hand:** create the email accounts. Nobody can automate Gmail/Outlook signup
> (CAPTCHA + phone verification + ToS), so account creation is manual. Everything after that — the
> back-and-forth "conversation," the attachments, the threading, the sending — is automated here.

---

## 1. Create the accounts (manual, ~1 hour)

You need a few free email accounts. One is the **agent inbox** Maria connects to; the others are the
"other side" of every deal. One sender account can play many people (Maria tells them apart by
display name + signature), so you only need a handful. The minimum set (the account *ids* the code
expects) is:

| id          | who it plays                                            |
|-------------|---------------------------------------------------------|
| `agent`     | **Alex Rivera — the agent. This is Maria's inbox.**     |
| `buyerside` | the agent's clients (buyers/sellers)                    |
| `otherside` | the other agents (listing/buyer agents)                 |
| `services`  | lender, title/escrow, inspector, appraiser, attorney, HOA |
| `noise`     | newsletters, MLS/Zillow alerts, marketing               |

Steps:
1. Create the Gmail accounts (any age is fine with OAuth — no need for an established account). Use
   throwaway names. Only the `agent` inbox needs to be the one Maria connects to.
2. Authenticate them for sending via **OAuth** (recommended — see §2). No app passwords needed, and
   Gmail-over-OAuth is DMARC-aligned so it lands in the inbox, not spam.
3. Add the `agent` account (and every sender) as a **Test user** on your existing Google Cloud OAuth
   consent screen (APIs & Services → OAuth consent screen → Test users).

## 2. Configure credentials (never committed)

You can authenticate each Gmail account in one of two ways. **OAuth is strongly recommended** — it
needs no app password (works on brand-new accounts) and, because mail goes out through Google's own
servers, it's fully authenticated (SPF/DKIM/DMARC align) so it lands in the inbox, not spam.

### Recommended: OAuth (no app passwords, no spam)

One-time Google Cloud setup (same project Maria uses):
1. APIs & Services → **enable the Gmail API** (already on if Maria reads Gmail).
2. Credentials → Create OAuth client ID → **Desktop app** → name `maria-mailer`. Put its id/secret in
   `.env` as `MAILER_OAUTH_CLIENT_ID` / `MAILER_OAUTH_CLIENT_SECRET`.
3. OAuth consent screen → **Test users** → add all sender addresses **and** the main inbox.

Then `scripts/mock-mailer/accounts.local.json` just lists the addresses with `"authMode":"oauth"`:

```json
{
  "agent":     { "email": "riviantherealtor@gmail.com", "authMode": "oauth" },
  "buyerside": { "email": "rivera.clients.demo@gmail.com", "authMode": "oauth" },
  "otherside": { "email": "rivera.agents.demo@gmail.com",  "authMode": "oauth" },
  "services":  { "email": "rivera.svc.demo@gmail.com",     "authMode": "oauth" },
  "noise":     { "email": "rivera.alerts.demo@gmail.com",  "authMode": "oauth" }
}
```

Authorize each account once (opens a consent link per account; sign in as that account and approve):
```powershell
npx tsx scripts/mock-mailer/run.ts --auth
```
Tokens are cached in `oauth-tokens.local.json` (gitignored). The `agent` account is authorized too so
Alex's own outbound mail sends via Gmail and lands in Sent.

### Alternative: app passwords (only if OAuth isn't an option)

```json
{
  "agent":     { "email": "riviantherealtor@gmail.com", "appPassword": "abcd efgh ijkl mnop" },
  "buyerside": { "email": "...@gmail.com", "appPassword": "..." },
  "otherside": { "email": "...@gmail.com", "appPassword": "..." },
  "services":  { "email": "...@gmail.com", "appPassword": "..." },
  "noise":     { "email": "...@gmail.com", "appPassword": "..." }
}
```
(App passwords require 2FA and an established account — newer accounts often can't create them, which
is why OAuth is preferred.)

`host`/`port`/`secure` are optional per-account overrides (default Gmail SMTP `smtp.gmail.com:465`).
For an Outlook sender, add `"host": "smtp-mail.outlook.com", "port": 587`.

### Alternative: one Gmail + a free SMTP relay (Brevo) + SimpleLogin aliases (no extra mailboxes)

If you don't want to create several real mailboxes, you can deliver all the counterparty mail into
your single Gmail using a free transactional relay. Temp-mail services (Guerrilla Mail, temp-mail.org,
etc.) can't do this reliably — their APIs are receive-only and their IPs get spam-filtered by Gmail.
A relay like **Brevo** (300 emails/day free, no credit card) sends reliably. The trick for realistic,
*distinct* From addresses is to pair it with **SimpleLogin aliases** (free, up to 10), which forward
to your inbox and can be verified as Brevo senders:

1. **Gmail app password** for `riviantherealtor@gmail.com` — used for Alex's *own* sent mail (so it
   lands in Sent). This one account stays direct-SMTP.
2. **SimpleLogin:** create ~4 aliases (all forwarding to your Gmail), one per role cluster, e.g.
   `clients.*`, `agents.*`, `svc.*`, `alerts.*`.
3. **Brevo:** sign up (free, no card) → SMTP & API → copy the **SMTP login** + **master password/key**.
   Then Senders & IPs → add each SimpleLogin alias as a sender and click the confirmation link (it
   forwards to your Gmail). Now Brevo may send *from* those aliases.
4. Configure `accounts.local.json` so the agent uses Gmail and the others use the Brevo relay with the
   alias in `email` (the From) and the relay creds in `smtpUser`/`smtpPass`:

```json
{
  "agent":     { "email": "riviantherealtor@gmail.com", "appPassword": "<gmail app password>" },
  "buyerside": { "email": "clients.xxxx@simplelogin.io", "smtpUser": "<brevo login>", "smtpPass": "<brevo key>", "host": "smtp-relay.brevo.com", "port": 587 },
  "otherside": { "email": "agents.xxxx@simplelogin.io",  "smtpUser": "<brevo login>", "smtpPass": "<brevo key>", "host": "smtp-relay.brevo.com", "port": 587 },
  "services":  { "email": "svc.xxxx@simplelogin.io",     "smtpUser": "<brevo login>", "smtpPass": "<brevo key>", "host": "smtp-relay.brevo.com", "port": 587 },
  "noise":     { "email": "alerts.xxxx@simplelogin.io",  "smtpUser": "<brevo login>", "smtpPass": "<brevo key>", "host": "smtp-relay.brevo.com", "port": 587 }
}
```

Result: each counterparty cluster has a distinct, verified From address delivered reliably into your
one Gmail; every alias must be a verified Brevo sender or Brevo rejects the send. (Mailjet 200/day and
SMTP2GO 200/day work identically — just change `host`.)

Also set `MOCK_AGENT_EMAIL` in `.env` to the agent address (used by the safety guard). The body
generator (optional, see §5) uses `ANTHROPIC_API_KEY` from `.env`; `MAILER_MODEL` overrides the model.

## 3. Sanity-check before sending

```powershell
npx tsx scripts/mock-mailer/run.ts --list            # scenarios + totals (no accounts needed)
npx tsx scripts/mock-mailer/run.ts --verify          # check SMTP login for every account
npx tsx scripts/mock-mailer/run.ts --dry-run         # compose every .eml + PDF into ./out (no send)
npx tsx scripts/mock-mailer/run.ts --dry-run --offline   # same, but skip the LLM (zero setup) for a quick look
```

Open a few files in `scripts/mock-mailer/out/` to eyeball headers, threading, and attachments.

## 4. Run it (the important order)

**Connect Maria to the `agent` inbox FIRST**, then send. Maria's proactive email-judge only
processes mail that arrives *after* it connects, so connecting first means every seeded email
exercises the live pipeline:

```powershell
npx tsx scripts/mock-mailer/run.ts --send                 # send the whole corpus (fast pace: 3–10s apart)
npx tsx scripts/mock-mailer/run.ts --send --only 45-elm   # just one deal
npx tsx scripts/mock-mailer/run.ts --send --pace slow      # spread out (20–90s apart)
npx tsx scripts/mock-mailer/run.ts --drip elm-07           # send ONE beat, dated "now" (to trigger a proactive alert)
```

Then test Maria against the inbox using the sample queries — expected answers are in
[ANSWERS.md](ANSWERS.md).

### Anchor dates
Deadlines are relative to an anchor (default: today), so "inspection expires in 2 days" stays true
whenever you seed. Override with `--anchor 2026-07-02`. **If you change the anchor, re-run
`--generate`** (§5) so the prose dates match the new anchor.

## 5. Email bodies (the "agents chatting" content)

Bodies live in `corpus/bodies.generated.json`, authored in-character per persona. Priority at send
time: a beat's `bodyOverride` → the cached body → live generation (needs `ANTHROPIC_API_KEY`) →
an offline synth (intent + facts) if no key. Regenerate the cache anytime:

```powershell
npx tsx scripts/mock-mailer/run.ts --generate             # rewrite all bodies via the LLM (needs ANTHROPIC_API_KEY)
npx tsx scripts/mock-mailer/run.ts --generate --only 900-pine
```

## 6. Resetting the inbox

The `agent` account is a dedicated throwaway, so the simplest reset is: open it in Gmail,
select-all, delete. (Message-IDs are unique per run, so re-seeding never collides with old mail.)

## 7. Seeding genuinely-old mail (optional)

Live SMTP always arrives "now," so scenarios that need *real elapsed time* — "last contact 4 months
ago," a deal "stalled for over a week" — can't be faked by sending in real time. Two options:
- **Drip over real days:** `--send --only rel-willow` today, then check "stalled" tomorrow. Use
  `--pace slow` / multiple sessions to spread deals across days.
- **IMAP backfill (future enhancement):** IMAP `APPEND` (via the same app password) can insert a
  message with a backdated internal date directly into the `agent` inbox. Not yet implemented here;
  the current corpus conveys age via the `Date:` header and in-body references (e.g. "back in 2019").

## Files

- `run.ts` — CLI orchestrator. `personas.ts` — the cast. `config.ts` — account loading + safety guard.
- `scenarios/` — one file per deal + `noise.ts`; `index.ts` validates the corpus.
- `pdf/` — pdfkit contract/inspection/disclosure generators. `smtp.ts` — nodemailer send/compose.
- `dates.ts` / `tokens.ts` — anchor-relative date math. `threads.ts` — Message-ID/References threading.
- `mailer.test.ts` — offline tests: `npm test` (or `$env:TZ='UTC'; npx tsx --test scripts/mock-mailer/mailer.test.ts`).
