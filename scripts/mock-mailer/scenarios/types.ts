// Data model for the mock-mailer corpus.
//
// A Scenario is one "deal" (or a relationship/noise bucket). It owns a set of Beats.
// A Beat is a single email in a thread: who sends it, to whom, what it says (intent),
// which facts MUST appear verbatim (the answer key), and any attachments.
//
// Live SMTP delivery cannot backdate arrival, so `dayOffset` governs (a) the calendar
// dates written INTO the content and the Date: header, and (b) send ordering. See dates.ts.

export type PersonaId = string;

/** A PDF/attachment to generate and attach. `template` selects a generator in pdf/templates.ts. */
export interface AttachmentSpec {
  filename: string;
  template:
    | 'purchase-agreement'
    | 'counter-offer'
    | 'inspection-report'
    | 'repair-addendum'
    | 'as-is-addendum'
    | 'preapproval-letter'
    | 'hoa-disclosure'
    | 'title-commitment'
    | 'termination-notice'
    | 'closing-disclosure'
    | 'generic-letter'
    | 'image-jpg'      // non-PDF edge: a photo of a signed page (tests not_pdf path)
    | 'docx-stub'      // non-PDF edge: a .docx addendum (tests not_pdf path)
    | 'scanned-pdf';   // image-only PDF (no text layer; tests vision/OCR path)
  /** Field values interpolated into the template. Date-like fields use resolved calendar dates. */
  data?: Record<string, string | number>;
}

export interface Beat {
  /** Stable, unique id (e.g. "main-st-03"). Used for threading + body cache keys. */
  id: string;
  /** Days relative to the anchor date. Negative = in the past. Drives content dates + ordering. */
  dayOffset: number;
  /** Local clock time "HH:mm" (24h). Defaults to a spread time if omitted. */
  time?: string;
  fromPersona: PersonaId;
  toPersonas: PersonaId[];
  ccPersonas?: PersonaId[];
  /** Thread subject. The root beat sets it; replies inherit it with an "Re: " prefix. */
  subject: string;
  /** Beat id this is a reply to (for In-Reply-To / References threading). */
  replyTo?: string;
  /** Instruction to the body writer: what this email should say and in what spirit. */
  intent: string;
  /** Facts that MUST appear in the body verbatim (prices, dates, names). The answer key. */
  facts?: Record<string, string | number>;
  attachments?: AttachmentSpec[];
  /** 'html' produces an HTML-only email (edge case). Default 'plain'. */
  format?: 'plain' | 'html';
  /** If set, this exact text is the body — the LLM/body-cache is skipped. */
  bodyOverride?: string;
  /** Mark a beat as label-only noise category (promotions/updates) rather than primary. */
  category?: 'primary' | 'promotions' | 'updates';
}

export interface Scenario {
  slug: string;
  title: string;
  /** Primary property address, if the scenario is a deal. Used by verification hints. */
  address?: string;
  /** Persona ids that appear in this scenario (for validation + party-map expectations). */
  parties: PersonaId[];
  /** One-line note on what docx sections / edge cases this scenario exercises. */
  covers: string;
  beats: Beat[];
}
