import { Router } from 'express';
import { consumeOAuthState } from '../db/repositories/oauth.js';
import { exchangeCodeForTokens, DeferredTask } from './google.js';
import { voiceOutcome } from '../agents/fallfirm/client.js';

export interface OAuthRouterDeps {
  sendFollowUp: (chatId: string, text: string) => Promise<void>;
  runDeferredTask: (task: DeferredTask) => Promise<void>;
  onConnected?: (handle: string, chatId: string) => void; // first-connect backfill hook
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
  `<style>body{font-family:-apple-system,system-ui,sans-serif;max-width:30rem;margin:4rem auto;padding:0 1.5rem;text-align:center;color:#111}h1{font-size:1.4rem}p{color:#555}</style>` +
  `</head><body>${body}</body></html>`;

const SUCCESS = PAGE('Gmail connected', '<h1>✅ Gmail connected</h1><p>You can close this tab and head back to iMessage — Maria can read your deal emails now (read-only).</p>');

const EXPIRED = PAGE('Link expired', '<h1>This link expired</h1><p>Text Maria again and she\'ll send a fresh connect link.</p>');
const DENIED = PAGE('Not connected', '<h1>No problem</h1><p>You can connect Gmail later — just ask Maria.</p>');

export function createOAuthRouter(deps: OAuthRouterDeps): Router {
  const router = Router();

  router.get('/oauth/google/callback', async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const error = typeof req.query.error === 'string' ? req.query.error : '';

    if (error) { res.status(200).send(DENIED); return; }
    if (!code || !state) { res.status(400).send(EXPIRED); return; }

    const consumed = await consumeOAuthState(state);
    if (!consumed) { res.status(400).send(EXPIRED); return; }

    try {
      await exchangeCodeForTokens(consumed.handle, code);
    } catch (err) {
      console.error('[oauth] token exchange failed', err);
      res.status(400).send(EXPIRED);
      return;
    }

    res.status(200).send(SUCCESS);

    // Fire-and-forget: backfill their inbox, post-connect follow-up, deferred task.
    const deferred = consumed.deferredTask as unknown as DeferredTask | null;
    deps.onConnected?.(consumed.handle, consumed.chatId);
    const originalRequest = (deferred as { request?: string } | null)?.request;
    void (async () => {
      try {
        // No conversational turn happened here (this is an OAuth callback), so Fallfirm voices the
        // connect confirmation in Maria's tone — seamlessly picking up whatever they were connecting for.
        const line = await voiceOutcome({
          kind: 'confirmed',
          summary: deferred?.kind === 'reply_in_chat'
            ? "their gmail is now connected and you're about to dig into what they asked"
            : 'their gmail is now connected',
          originalRequest,
        }, consumed.chatId, consumed.handle);
        await deps.sendFollowUp(consumed.chatId, line);
        if (deferred?.kind === 'reply_in_chat') await deps.runDeferredTask(deferred);
      } catch (e) {
        console.error('[oauth] post-connect follow-up failed', e);
      }
    })();
  });

  return router;
}
