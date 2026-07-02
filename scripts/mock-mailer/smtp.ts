// SMTP send layer (nodemailer). One transport per configured account. Also used in --dry-run to
// COMPOSE the raw MIME (via MailComposer) without sending, so the corpus can be eyeballed offline.

import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { loadAccounts, type AccountCreds } from './config.js';
import { oauthClientCreds, getRefreshToken } from './oauth.js';

export interface OutboundMessage {
  from: string;                // "Display Name" <email>
  to: string[];
  cc?: string[];
  subject: string;
  text?: string;
  html?: string;
  date: Date;                  // resolved Date: header
  messageId: string;           // <beat.run@domain>
  inReplyTo?: string;
  references?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

const transports = new Map<string, Transporter>();

function transportFor(acct: AccountCreds): Transporter {
  // OAuth2 (Gmail): authenticate via the account's refresh token — no password, DMARC-aligned.
  if (acct.authMode === 'oauth') {
    const key = `oauth:${acct.email.toLowerCase()}`;
    let t = transports.get(key);
    if (!t) {
      const { clientId, clientSecret } = oauthClientCreds();
      const refreshToken = getRefreshToken(acct.email);
      if (!refreshToken) {
        throw new Error(`No OAuth token for ${acct.email}. Run: npm run mock:mail -- --auth`);
      }
      t = nodemailer.createTransport({
        host: acct.host ?? 'smtp.gmail.com',
        port: acct.port ?? 465,
        secure: acct.secure ?? true,
        auth: { type: 'OAuth2', user: acct.email, clientId, clientSecret, refreshToken },
      });
      transports.set(key, t);
    }
    return t;
  }

  const user = acct.smtpUser ?? acct.email;
  const pass = acct.smtpPass ?? acct.appPassword;
  const host = acct.host ?? 'smtp.gmail.com';
  const port = acct.port ?? 465;
  const secure = acct.secure ?? port === 465;
  // Key by the actual connection identity so relay accounts sharing one login reuse one transport.
  const key = `${host}:${port}:${user}`;
  let t = transports.get(key);
  if (!t) {
    t = nodemailer.createTransport({ host, port, secure, auth: { user, pass } });
    transports.set(key, t);
  }
  return t;
}

/** Resolve which account owns a From header (by bare email) and return its transport. */
function transportForFrom(from: string): Transporter {
  const bare = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
  const accts = loadAccounts();
  const acct = Object.values(accts).find((a) => a.email.toLowerCase() === bare);
  if (!acct) throw new Error(`No configured account owns From address "${from}"`);
  return transportFor(acct);
}

function toMailOptions(msg: OutboundMessage): nodemailer.SendMailOptions {
  return {
    from: msg.from,
    to: msg.to,
    cc: msg.cc,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
    date: msg.date,
    messageId: msg.messageId,
    inReplyTo: msg.inReplyTo,
    references: msg.references,
    attachments: msg.attachments,
  };
}

/** Actually send `msg` over its account's SMTP transport. Returns the server's accepted messageId. */
export async function sendMessage(msg: OutboundMessage): Promise<string> {
  const t = transportForFrom(msg.from);
  const info = await t.sendMail(toMailOptions(msg));
  return info.messageId ?? msg.messageId;
}

/** Compose the raw RFC822 bytes without sending (for --dry-run inspection). */
export function composeRaw(msg: OutboundMessage): Promise<Buffer> {
  const composer = new MailComposer(toMailOptions(msg) as ConstructorParameters<typeof MailComposer>[0]);
  return new Promise((resolve, reject) => {
    composer.compile().build((err: Error | null, message: Buffer) => {
      if (err) reject(err);
      else resolve(message);
    });
  });
}

/** Verify SMTP credentials for every required account. */
export async function verifyAccounts(): Promise<{ email: string; ok: boolean; error?: string }[]> {
  const accts = loadAccounts();
  const results: { email: string; ok: boolean; error?: string }[] = [];
  for (const acct of Object.values(accts)) {
    try {
      await transportFor(acct).verify();
      results.push({ email: acct.email, ok: true });
    } catch (e) {
      results.push({ email: acct.email, ok: false, error: (e as Error).message });
    }
  }
  return results;
}

export function closeTransports(): void {
  for (const t of transports.values()) t.close();
  transports.clear();
}
