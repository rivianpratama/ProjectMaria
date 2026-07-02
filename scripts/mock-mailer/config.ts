// Loads real account credentials for the sender/agent mailboxes and resolves personas → addresses.
//
// Credentials are NEVER committed. Provide them either:
//   (1) scripts/mock-mailer/accounts.local.json  (gitignored), or
//   (2) env var MOCK_ACCOUNTS_JSON with the same shape.
//
// Shape:
// {
//   "agent":     { "email": "alex.rivera.realtor.demo@gmail.com", "appPassword": "abcd efgh ijkl mnop" },
//   "buyerside": { "email": "...@gmail.com", "appPassword": "..." },
//   "otherside": { "email": "...@gmail.com", "appPassword": "..." },
//   "services":  { "email": "...@gmail.com", "appPassword": "..." },
//   "noise":     { "email": "...@gmail.com", "appPassword": "...", "host": "smtp-mail.outlook.com", "port": 587 }
// }
//
// `host`/`port` are optional overrides; default is Gmail SMTP (smtp.gmail.com:465, secure).

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ACCOUNT_IDS, PERSONAS, type Persona } from './personas.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCAL_FILE = join(HERE, 'accounts.local.json');

export interface AccountCreds {
  /** The From address for personas on this account (also the SMTP auth user unless smtpUser is set). */
  email: string;
  /**
   * How this account authenticates to send:
   *  - 'oauth'    → Gmail over OAuth2 (RECOMMENDED for Gmail: no app password, no spam/DMARC issues).
   *                 Authorize once with `--auth`; token cached in oauth-tokens.local.json.
   *  - 'password' → SMTP with an app password (or a relay via smtpUser/smtpPass). Default if omitted.
   */
  authMode?: 'oauth' | 'password';
  /** SMTP password / app password (used as auth pass unless smtpPass is set). Not needed for oauth. */
  appPassword?: string;
  host?: string;
  port?: number;
  secure?: boolean;
  // ── ESP relay support (e.g. Brevo/Mailjet/SMTP2GO) ──
  // For a relay, the SMTP login differs from the From address. Set smtpUser/smtpPass to the relay
  // credentials and keep `email` as the verified sender you want in the From header.
  smtpUser?: string;
  smtpPass?: string;
}

export type AccountMap = Record<string, AccountCreds>;

let cached: AccountMap | null = null;

export function loadAccounts(): AccountMap {
  if (cached) return cached;
  let raw: string | null = null;
  if (process.env.MOCK_ACCOUNTS_JSON) raw = process.env.MOCK_ACCOUNTS_JSON;
  else if (existsSync(LOCAL_FILE)) raw = readFileSync(LOCAL_FILE, 'utf8');

  if (!raw) {
    throw new Error(
      `No account credentials found. Create ${LOCAL_FILE} or set MOCK_ACCOUNTS_JSON.\n` +
        `See scripts/mock-mailer/README.md for the format and how to generate Gmail app passwords.`,
    );
  }
  let parsed: AccountMap;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`accounts credentials are not valid JSON: ${(e as Error).message}`);
  }
  cached = parsed;
  return parsed;
}

/** Which account ids are actually referenced by the personas — the minimum you must provision. */
export function requiredAccountIds(): string[] {
  const ids = new Set<string>();
  for (const p of Object.values(PERSONAS)) ids.add(p.accountId);
  return [...ids].sort();
}

/** The agent inbox address (Maria connects here). Prefers env for the safety guard. */
export function agentEmail(): string {
  const fromEnv = process.env.MOCK_AGENT_EMAIL;
  if (fromEnv) return fromEnv.trim();
  const accts = loadAccounts();
  const a = accts['agent'];
  if (!a) throw new Error('No "agent" account configured and MOCK_AGENT_EMAIL is unset.');
  return a.email;
}

/** Resolve a persona to its RFC5322 From/To header value: `"Display Name" <email>`. */
export function personaAddress(p: Persona): string {
  const accts = loadAccounts();
  const acct = accts[p.accountId];
  if (!acct) {
    throw new Error(
      `Persona "${p.id}" needs account "${p.accountId}", which is not configured. ` +
        `Configured: ${Object.keys(accts).join(', ') || '(none)'}. Required: ${requiredAccountIds().join(', ')}.`,
    );
  }
  // Escape quotes in the display name; wrap in quotes to be safe with punctuation.
  const display = p.name.replace(/"/g, "'");
  return `"${display}" <${acct.email}>`;
}

/** True if `address` (bare or angle-wrapped) belongs to one of our configured accounts. */
export function isOwnedAddress(address: string): boolean {
  const accts = loadAccounts();
  const bare = extractBareEmail(address).toLowerCase();
  return Object.values(accts).some((a) => a.email.toLowerCase() === bare);
}

export function extractBareEmail(address: string): string {
  const m = address.match(/<([^>]+)>/);
  return (m ? m[1] : address).trim();
}

/** Validate that every account id referenced by personas is present and well-formed. */
export function validateAccounts(): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  let accts: AccountMap = {};
  try {
    accts = loadAccounts();
  } catch (e) {
    return { ok: false, problems: [(e as Error).message] };
  }
  for (const id of requiredAccountIds()) {
    const a = accts[id];
    if (!a) {
      problems.push(`Missing account "${id}".`);
      continue;
    }
    if (!a.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email)) problems.push(`Account "${id}" has an invalid email.`);
    if (a.authMode !== 'oauth') {
      if (!a.appPassword && !a.smtpPass) problems.push(`Account "${id}" needs authMode:"oauth", an appPassword, or smtpPass.`);
      if (a.smtpPass && !a.smtpUser) problems.push(`Account "${id}" sets smtpPass but no smtpUser (the relay login).`);
    }
  }
  // Warn (not fail) on account ids in the file that no persona uses.
  for (const id of Object.keys(accts)) {
    if (!(ACCOUNT_IDS as readonly string[]).includes(id)) problems.push(`Note: account "${id}" is configured but not in ACCOUNT_IDS.`);
  }
  return { ok: problems.length === 0, problems };
}
