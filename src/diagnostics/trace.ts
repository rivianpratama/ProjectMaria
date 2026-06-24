// In-memory diagnostics ring buffer. Records prompts/responses flowing between
// agents so the /debug dashboard can show exactly what was sent/received.
// No-op when DIAGNOSTICS_ENABLED=false. Strings are capped so memory stays bounded.

const ENABLED = process.env.DIAGNOSTICS_ENABLED !== 'false';
const CAP = Number(process.env.DIAGNOSTICS_BUFFER || 500);
const STR_CAP = 8000;

export type TraceType = 'llm' | 'delegation' | 'tool' | 'followup' | 'event';

export interface TraceEvent {
  id: number;
  ts: number;
  type: TraceType;
  chatId?: string;
  handle?: string;
  taskId?: string;
  role?: string;        // convo | ops | classify
  label?: string;
  provider?: string;
  model?: string;
  latencyMs?: number;
  system?: string;
  messages?: unknown;
  response?: string | null;
  toolCalls?: Array<{ name: string; input: unknown }>;
  detail?: Record<string, unknown>;
}

let seq = 0;
const buffer: TraceEvent[] = [];

function trunc(v: unknown): unknown {
  if (typeof v === 'string') return v.length > STR_CAP ? v.slice(0, STR_CAP) + `…[+${v.length - STR_CAP}]` : v;
  if (Array.isArray(v)) return v.map(trunc);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = trunc(val);
    return out;
  }
  return v;
}

export function record(ev: Omit<TraceEvent, 'id' | 'ts'>): void {
  if (!ENABLED) return;
  const event: TraceEvent = {
    ...ev,
    id: ++seq,
    ts: Date.now(),
    system: ev.system ? (trunc(ev.system) as string) : undefined,
    messages: ev.messages ? trunc(ev.messages) : undefined,
    response: ev.response != null ? (trunc(ev.response) as string) : ev.response,
  };
  buffer.push(event);
  if (buffer.length > CAP) buffer.splice(0, buffer.length - CAP);
}

export function getTraces(limit = CAP): TraceEvent[] {
  return buffer.slice(-limit);
}

export function clearTraces(): void {
  buffer.length = 0;
}

export const diagnosticsEnabled = ENABLED;
