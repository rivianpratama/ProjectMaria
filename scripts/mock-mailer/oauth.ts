// Gmail OAuth for sending — the same authorization model Maria uses to read Gmail, but with a
// send scope. This sidesteps app passwords entirely (works on any account, any age) and, because
// mail goes out through Google's own servers, SPF/DKIM/DMARC all align → it lands in the inbox, not
// spam. Each sender account is authorized ONCE via a loopback consent flow; refresh tokens are
// cached locally (gitignored).
//
// Setup (one time, in your existing Google Cloud project):
//   1. APIs & Services → Enable "Gmail API" (already on if Maria reads Gmail).
//   2. Credentials → Create OAuth client ID → Application type: Desktop app → name it "maria-mailer".
//      Put its id/secret in .env as MAILER_OAUTH_CLIENT_ID / MAILER_OAUTH_CLIENT_SECRET.
//      (Desktop clients allow http://127.0.0.1 loopback with no redirect-URI registration.)
//   3. OAuth consent screen → Test users → add every sender Gmail address + the main inbox.
//   4. Run:  npm run mock:mail -- --auth      (opens a consent link per account)

import http from 'node:http';
import { AddressInfo } from 'node:net';
import { google } from 'googleapis';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOKEN_FILE = join(HERE, 'oauth-tokens.local.json');
// Gmail SMTP XOAUTH2 (used by nodemailer) requires the full mail scope.
const SCOPES = ['https://mail.google.com/'];

export function oauthClientCreds(): { clientId: string; clientSecret: string } {
  const clientId = process.env.MAILER_OAUTH_CLIENT_ID;
  const clientSecret = process.env.MAILER_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      'Set MAILER_OAUTH_CLIENT_ID and MAILER_OAUTH_CLIENT_SECRET in .env (a Desktop OAuth client ' +
        'in your Google Cloud project). See scripts/mock-mailer/oauth.ts header for setup.',
    );
  }
  return { clientId, clientSecret };
}

type TokenStore = Record<string, { refresh_token: string }>;

export function loadTokens(): TokenStore {
  if (!existsSync(TOKEN_FILE)) return {};
  try {
    return JSON.parse(readFileSync(TOKEN_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveTokens(t: TokenStore): void {
  writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2));
}

export function getRefreshToken(email: string): string | undefined {
  return loadTokens()[email.toLowerCase()]?.refresh_token;
}

/** Run the loopback consent flow for one account and cache its refresh token. */
export async function authorizeAccount(email: string): Promise<void> {
  const { clientId, clientSecret } = oauthClientCreds();
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}`;
  const client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);

  const authUrl = client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent', // force a refresh_token even if previously granted
    scope: SCOPES,
    login_hint: email,
  });

  console.log(`\n── Authorize ${email} ──`);
  console.log('Open this URL, sign in AS THAT ACCOUNT, and approve:');
  console.log(authUrl);
  console.log('(If Google warns the app is unverified, choose Advanced → continue — it is your own project.)');

  const code: string = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for consent (5 min).')), 300_000);
    server.on('request', (req, res) => {
      const url = new URL(req.url ?? '/', redirectUri);
      const err = url.searchParams.get('error');
      const c = url.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<html><body style="font-family:sans-serif"><h3>${err ? 'Authorization failed: ' + err : 'Authorized ✓'}</h3><p>You can close this tab and return to the terminal.</p></body></html>`);
      clearTimeout(timeout);
      if (err) reject(new Error(err));
      else if (c) resolve(c);
    });
  });

  const { tokens } = await client.getToken(code);
  server.close();
  if (!tokens.refresh_token) {
    throw new Error(
      `No refresh_token returned for ${email}. Revoke the app's prior access at ` +
        'https://myaccount.google.com/permissions and re-run --auth (prompt=consent is already set).',
    );
  }
  const store = loadTokens();
  store[email.toLowerCase()] = { refresh_token: tokens.refresh_token };
  saveTokens(store);
  console.log(`  ✓ stored refresh token for ${email}`);
}

/** A ready-to-use OAuth2 client for an account (for token-based operations if needed). */
export function oauthClientFor(email: string): InstanceType<typeof google.auth.OAuth2> {
  const { clientId, clientSecret } = oauthClientCreds();
  const refresh = getRefreshToken(email);
  const client = new google.auth.OAuth2(clientId, clientSecret);
  if (refresh) client.setCredentials({ refresh_token: refresh });
  return client;
}
