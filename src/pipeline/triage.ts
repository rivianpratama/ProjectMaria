// Email triage: decide if an incoming email matters to a real-estate agent, how
// urgent it is, and whether it implies a deadline/obligation worth a reminder.
// Discards spam/promotions/noise. Cheap classify-tier LLM, JSON-only output.
import { callLLM } from '../llm/callLLM.js';
import type { DealEmail } from '../services/gmail.js';

export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type EmailCategory = 'deal' | 'client' | 'vendor' | 'lender' | 'title' | 'spam' | 'promo' | 'personal' | 'other';

export interface Triage {
  important: boolean;        // worth surfacing/reminding at all
  category: EmailCategory;
  severity: Severity;
  hasDeadline: boolean;
  deadlineDate: string | null;   // ISO date if a concrete date/obligation is implied
  deadlineLabel: string | null;  // short label, e.g. "inspection deadline", "wire funds"
  summary: string;               // one line, what the agent needs to know
}

const PROMPT = `You triage an incoming email for a busy residential real-estate AGENT. Decide what (if anything) they need to be reminded about. Be strict: most promotional, newsletter, social, and automated noise is NOT important.

Return ONLY a JSON object:
{
  "important": boolean,            // true only if the agent would want to know / act
  "category": "deal"|"client"|"vendor"|"lender"|"title"|"spam"|"promo"|"personal"|"other",
  "severity": "low"|"medium"|"high"|"critical",  // impact if missed: critical=could kill a deal or miss a legal deadline; low=minor
  "hasDeadline": boolean,          // does it imply a time-bound action?
  "deadlineDate": string|null,     // ISO date (YYYY-MM-DD) if a concrete date is stated/implied, else null
  "deadlineLabel": string|null,    // short action label if any
  "summary": string                // one short line the agent should see
}
Rules: spam/promo/newsletters => important=false, severity=low. A signed contract, inspection/financing/appraisal/closing/title deadline, an unanswered offer, a lender/title request, or a client needing a response => important=true with appropriate severity. Never invent a date that isn't supported by the text.`;

export async function triageEmail(email: DealEmail): Promise<Triage> {
  const body = `From: ${email.from}\nSubject: ${email.subject}\nDate: ${email.date}\nSnippet: ${email.snippet}\n\n${email.bodyText.slice(0, 4000)}`;
  try {
    const res = await callLLM({
      role: 'classify',
      maxTokens: 400,
      system: PROMPT,
      messages: [{ role: 'user', content: body }],
      trace: { handle: undefined, label: 'email_triage' },
    });
    const parsed = parse(res.text);
    if (parsed) return parsed;
  } catch (err) {
    console.error('[triage] failed', err);
  }
  // Conservative default: treat as unimportant rather than spamming reminders.
  return { important: false, category: 'other', severity: 'low', hasDeadline: false, deadlineDate: null, deadlineLabel: null, summary: email.subject || '(no subject)' };
}

function parse(text: string | null): Triage | null {
  if (!text) return null;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    return {
      important: !!o.important,
      category: o.category ?? 'other',
      severity: ['low', 'medium', 'high', 'critical'].includes(o.severity) ? o.severity : 'medium',
      hasDeadline: !!o.hasDeadline,
      deadlineDate: o.deadlineDate ?? null,
      deadlineLabel: o.deadlineLabel ?? null,
      summary: String(o.summary ?? '').slice(0, 240),
    };
  } catch {
    return null;
  }
}
