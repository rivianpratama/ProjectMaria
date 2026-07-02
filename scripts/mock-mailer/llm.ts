// Body writer. Turns a beat's `intent` + pinned `facts` + persona voice + thread context into a
// natural email body. Uses the Anthropic SDK directly (ANTHROPIC_API_KEY) — kept decoupled from the
// app's callLLM (which records token usage to the DB) so this dev tool has no side effects.
//
// The persona-agent SWARM (scripts run via the Workflow tool) writes bodies into
// corpus/bodies.generated.json; this module is the runtime fallback when a beat has no cached body
// (or when --regenerate is passed). Facts are injected verbatim and asserted post-hoc by run.ts.

import Anthropic from '@anthropic-ai/sdk';
import type { Beat } from './scenarios/types.js';
import { persona } from './personas.js';

const MODEL = process.env.MAILER_MODEL || 'claude-haiku-4-5';

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  if (!client) {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is required to generate email bodies (or pre-generate them via the swarm).');
    }
    client = new Anthropic();
  }
  return client;
}

export interface ThreadContextEntry {
  fromName: string;
  subject: string;
  body: string;
}

function factLines(beat: Beat): string {
  if (!beat.facts || Object.keys(beat.facts).length === 0) return '(none)';
  return Object.entries(beat.facts)
    .map(([k, v]) => `  - ${k}: ${v}`)
    .join('\n');
}

/** Generate one email body. `resolvedIntent` has date tokens already substituted by run.ts. */
export async function generateBody(
  beat: Beat,
  resolvedIntent: string,
  resolvedFacts: Record<string, string | number>,
  thread: ThreadContextEntry[],
): Promise<string> {
  const p = persona(beat.fromPersona);
  const factBlock = Object.keys(resolvedFacts).length
    ? Object.entries(resolvedFacts).map(([k, v]) => `  - ${k}: ${v}`).join('\n')
    : '(none)';

  const threadBlock = thread.length
    ? thread.map((t, i) => `--- prior message ${i + 1} (from ${t.fromName}) ---\nSubject: ${t.subject}\n${t.body}`).join('\n\n')
    : '(this is the first message in the thread)';

  const system =
    `You are writing a single real-estate email as ${p.name} (${p.role}). ` +
    `Voice: ${p.voice}\n` +
    `Write ONLY the email body — no subject line, no "From:", no markdown, no preamble. ` +
    `Do NOT append a signature (one is added automatically). ` +
    `Keep it realistic and appropriately brief for the situation. ` +
    `You MUST naturally include every fact listed, verbatim where it is a number, date, or name.`;

  const user =
    `Situation / what this email must accomplish:\n${resolvedIntent}\n\n` +
    `Facts that MUST appear (use them verbatim):\n${factBlock}\n\n` +
    `Thread so far:\n${threadBlock}\n\n` +
    `Write the email body now.`;

  const resp = await anthropic().messages.create({
    model: MODEL,
    max_tokens: 700,
    system,
    messages: [{ role: 'user', content: user }],
  });
  const text = resp.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
  return text || resolvedIntent;
}
