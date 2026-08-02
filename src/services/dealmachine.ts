// DealMachine integration — Gmail-free property/people/owner intelligence.
//
// One choke point (`dealmachineRequest`) fronts the whole REST surface: it fixes the
// base URL + auth, serializes + rate-limits calls, enforces a read-only allowlist
// (writes/spend are blocked unless DEALMACHINE_ALLOW_WRITES=true), clamps page sizes
// to cap credit burn, and truncates responses for the model. `lookupPropertyByAddress`
// is a thin convenience over `POST /v1/enrichment/address` that also caches into the
// `properties` table. The bundled API reference (`dealmachine.llms-full.txt`) is exposed
// via `getDealMachineDocs` so the Ops agent can read the docs before constructing a call.
//
// Real API facts (https://api.docs.dealmachine.com): base host api.v2.dealmachine.com,
// all paths prefixed /v1/, Bearer auth, 60 req/min + 5000 req/day per org (429 carries
// Retry-After + X-RateLimit-Day-Remaining). The enrichment response shape is not fully
// documented, so `mapResponse` stays best-effort and the full raw record is always kept
// in `properties.specs`; when typed fields come back thin, the Ops agent falls back to
// `dealmachine_request` against /v1/enrichment/address and reads the raw JSON itself.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getFreshPropertyByAddress, saveProperty } from '../db/repositories/properties.js';
import { normalizeAddress } from '../db/repositories/deals.js';

const BASE_URL = (process.env.DEALMACHINE_API_BASE_URL || 'https://api.v2.dealmachine.com').replace(/\/+$/, '');
const API_KEY = process.env.DEALMACHINE_API_KEY;
const DAILY_CAP = Number(process.env.DEALMACHINE_DAILY_CAP || 5000);
const MIN_SPACING_MS = Number(process.env.DEALMACHINE_MIN_SPACING_MS || 1100); // ~<60/min
const TIMEOUT_MS = Number(process.env.DEALMACHINE_TIMEOUT_MS || 15000);
const MAX_RESPONSE_CHARS = Number(process.env.DEALMACHINE_MAX_RESPONSE_CHARS || 8000);
const MAX_PER_PAGE = Number(process.env.DEALMACHINE_MAX_PER_PAGE || 10);
const ALLOW_WRITES = process.env.DEALMACHINE_ALLOW_WRITES === 'true';

function buildHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' };
}

// --- read-only allowlist -----------------------------------------------------
// Reads use a mix of verbs (search/count/enrichment/comps/validate/dnc are POST).
// Default-deny: GET is always a read; a POST is a read only if it matches one of
// these (so any future credit/mutation endpoint fails closed). Tested against the
// path with the leading "/v1" stripped and the query string removed.
const POST_READ_ALLOW: RegExp[] = [
  /^\/(properties|people)\/search(\/count)?$/,
  /^\/enrichment\/(address|reverse-geocode|latlng|apn|email|phone|name)$/,
  /^\/comps$/,
  /^\/addresses\/validate$/,
  /^\/phones\/dnc$/,
];

export type DealMachineStatus =
  | 'ok' | 'not_found' | 'blocked' | 'not_configured'
  | 'rate_limited' | 'unauthorized' | 'forbidden' | 'error';

export interface DealMachineResponse {
  status: DealMachineStatus;
  httpStatus: number | null;
  json?: unknown;   // full parsed response body (untruncated; truncate via summarizeRequestResult)
  error?: string;
}

// --- rate-limit guard (serialized, min-spaced, daily cap, 429-aware, fail soft) ---
let lastCallAt = 0;
let dailyCount = 0;
let dailyWindow = '';
let lastDayRemaining: number | null = null;
let queue: Promise<unknown> = Promise.resolve();

class RateLimitError extends Error {}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

function captureRateHeaders(res: Response): void {
  const dr = res.headers.get('x-ratelimit-day-remaining');
  if (dr !== null && dr !== '') {
    const n = Number(dr);
    if (!Number.isNaN(n)) {
      lastDayRemaining = n;
      if (n <= 5) console.warn(`[dealmachine] daily credits/requests low: ${n} remaining`);
    }
  }
}

async function rateLimitedFetch(url: string, init: RequestInit): Promise<Response> {
  const run = queue.then(async () => {
    if (dailyWindow !== todayKey()) { dailyWindow = todayKey(); dailyCount = 0; lastDayRemaining = null; }
    if (dailyCount >= DAILY_CAP) throw new RateLimitError();
    if (lastDayRemaining !== null && lastDayRemaining <= 0) throw new RateLimitError();

    const wait = MIN_SPACING_MS - (Date.now() - lastCallAt);
    if (wait > 0) await sleep(wait);

    let res = await timedFetch(url, init);
    lastCallAt = Date.now();
    dailyCount++;
    captureRateHeaders(res);

    // One polite retry on 429, honoring Retry-After.
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after')) || 2;
      await sleep(Math.min(retryAfter * 1000, 10000));
      res = await timedFetch(url, init);
      lastCallAt = Date.now();
      dailyCount++;
      captureRateHeaders(res);
    }
    return res;
  });
  queue = run.catch(() => undefined);
  return run;
}

// --- generic request ---------------------------------------------------------
function extractApiError(json: unknown): string | undefined {
  if (json && typeof json === 'object') {
    const err = (json as Record<string, unknown>).error;
    if (err && typeof err === 'object' && typeof (err as Record<string, unknown>).message === 'string') {
      return (err as Record<string, unknown>).message as string;
    }
    if (typeof err === 'string') return err;
  }
  return undefined;
}

function clampSpend(subPath: string, body: unknown): unknown {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return body;
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  const isSearch = /^\/(properties|people)\/search$/.test(subPath);
  const isEnrich = /^\/enrichment\//.test(subPath);
  if (isSearch || isEnrich) {
    if (typeof out.per_page === 'number' && out.per_page > MAX_PER_PAGE) out.per_page = MAX_PER_PAGE;
    if (typeof out.limit === 'number' && out.limit > MAX_PER_PAGE) out.limit = MAX_PER_PAGE;
  }
  if (/^\/comps$/.test(subPath) && out.criteria && typeof out.criteria === 'object' && !Array.isArray(out.criteria)) {
    const c: Record<string, unknown> = { ...(out.criteria as Record<string, unknown>) };
    if (typeof c.limit === 'number' && c.limit > MAX_PER_PAGE) c.limit = MAX_PER_PAGE;
    out.criteria = c;
  }
  return out;
}

async function interpretResponse(res: Response): Promise<DealMachineResponse> {
  const httpStatus = res.status;
  let json: unknown;
  let text: string | undefined;
  try {
    json = await res.json();
  } catch {
    try { text = (await res.text()).slice(0, MAX_RESPONSE_CHARS); } catch { /* ignore */ }
  }

  if (res.ok) return { status: 'ok', httpStatus, json: json ?? text };

  const msg = extractApiError(json) ?? text ?? `HTTP ${httpStatus}`;
  if (httpStatus === 404) return { status: 'not_found', httpStatus, error: msg };
  if (httpStatus === 401) return { status: 'unauthorized', httpStatus, error: msg };
  if (httpStatus === 403) return { status: 'forbidden', httpStatus, error: msg };
  if (httpStatus === 429) return { status: 'rate_limited', httpStatus, error: msg };
  console.error(`[dealmachine] API error ${httpStatus}: ${typeof msg === 'string' ? msg.slice(0, 200) : ''}`);
  return { status: 'error', httpStatus, error: typeof msg === 'string' ? msg : `HTTP ${httpStatus}` };
}

/**
 * The single entry point for every DealMachine call. Validates the path, enforces the
 * read-only allowlist, clamps page sizes, rate-limits, and returns a structured result.
 */
export async function dealmachineRequest(opts: {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
}): Promise<DealMachineResponse> {
  if (!API_KEY) return { status: 'not_configured', httpStatus: null, error: 'DEALMACHINE_API_KEY not set' };

  const method = String(opts.method || 'GET').toUpperCase();
  const [rawPath, rawQs] = String(opts.path || '').split('?');

  // 1. Path validation — must be a /v1/ path on the DealMachine host, no traversal/injection.
  if (!/^\/v1\/[A-Za-z0-9/_.-]+$/.test(rawPath) || rawPath.includes('..') || rawPath.includes('//')) {
    return { status: 'error', httpStatus: null, error: `invalid path "${opts.path}" — must start with /v1/ and contain no host, "..", or "//"` };
  }
  const subPath = rawPath.slice(3); // strip leading "/v1"

  // 2. Read-only allowlist (default-deny on writes/spend).
  const isWrite = method !== 'GET' && !POST_READ_ALLOW.some(re => re.test(subPath));
  if (isWrite && !ALLOW_WRITES) {
    return { status: 'blocked', httpStatus: null, error: `write/spend blocked: ${method} ${rawPath} (set DEALMACHINE_ALLOW_WRITES=true to enable mutations/spend)` };
  }

  // 3. Clamp page sizes to cap credit consumption.
  const body = clampSpend(subPath, opts.body);

  // 4. Build URL + merged query string.
  const qs = new URLSearchParams();
  if (rawQs) for (const [k, v] of new URLSearchParams(rawQs)) qs.append(k, v);
  if (opts.query && typeof opts.query === 'object') {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v === null || v === undefined) continue;
      qs.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
  }
  const url = `${BASE_URL}${rawPath}${qs.toString() ? `?${qs.toString()}` : ''}`;

  // 5. Fetch (serialized + rate-limited).
  try {
    const res = await rateLimitedFetch(url, {
      method,
      headers: buildHeaders(),
      body: body !== undefined && method !== 'GET' ? JSON.stringify(body) : undefined,
    });
    return await interpretResponse(res);
  } catch (err) {
    if (err instanceof RateLimitError) {
      return { status: 'rate_limited', httpStatus: 429, error: 'DealMachine rate limit / daily cap reached' };
    }
    const aborted = (err as Error)?.name === 'AbortError';
    console.error('[dealmachine] request failed:', err);
    return { status: 'error', httpStatus: null, error: aborted ? 'request timed out' : 'network error' };
  }
}

/** Array-aware shrink: keep whole records, never cut JSON mid-token. */
function truncateForModel(value: unknown): unknown {
  const KEEP = 5;
  if (Array.isArray(value)) {
    return value.length > KEEP ? { _truncated: true, _total: value.length, items: value.slice(0, KEEP) } : value;
  }
  if (value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).data)) {
    const obj = value as Record<string, unknown>;
    const data = obj.data as unknown[];
    if (data.length > KEEP) return { ...obj, data: data.slice(0, KEEP), _data_truncated: true, _data_total: data.length };
  }
  return value;
}

/** Compact a request result into the plain-text string the Ops loop threads back to the model. */
export function summarizeRequestResult(r: DealMachineResponse): string {
  const out: Record<string, unknown> = { status: r.status, httpStatus: r.httpStatus };
  if (r.error) out.error = r.error;
  if (r.json !== undefined) out.json = truncateForModel(r.json);
  let s: string;
  try { s = JSON.stringify(out); } catch { s = String(out.json ?? out.error ?? r.status); }
  return s.length > MAX_RESPONSE_CHARS ? `${s.slice(0, MAX_RESPONSE_CHARS)} …[truncated ${s.length - MAX_RESPONSE_CHARS} chars]` : s;
}

// --- bundled API reference (read by the Ops agent before calling the API) -----
let docsCache: string | null = null;

/** Return the bundled DealMachine API reference, or a single `## / ### <section>` slice. */
export function getDealMachineDocs(section?: string): string {
  if (docsCache === null) {
    const path = process.env.DEALMACHINE_DOCS_PATH || join(__dirname, 'dealmachine.llms-full.txt');
    try {
      docsCache = readFileSync(path, 'utf8').trim();
      if (!docsCache) throw new Error('empty');
    } catch {
      throw new Error(`[dealmachine] Missing API reference at ${path}. Did the build copy step run (npm run build copies src/**/*.txt into dist)?`);
    }
  }
  if (!section) return docsCache;

  const lines = docsCache.split('\n');
  const wanted = section.trim().toLowerCase();
  let start = -1;
  let startLevel = 2;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{2,3})\s+(.*)$/);
    if (m && m[2].trim().toLowerCase() === wanted) { start = i; startLevel = m[1].length; break; }
  }
  if (start === -1) {
    return `Section "${section}" not found. Call dealmachine_docs with no section for the full reference. Top-level sections include: Authentication, Base URL, Rate Limits, Credits, Common Schemas, Properties, People, Enrichment, Comparable Properties, Phones, Addresses, Filters & Fields, Locations, Lists, Activity, Exports, Tasks, CRM, Driving, Mail, OAuth.`;
  }
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    const h = lines[i].match(/^(#+)\s/);
    if (h && h[1].length <= startLevel) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
}

// --- typed property fact-sheet (convenience over /v1/enrichment/address) ------
export interface PropertyDetails {
  address: string;
  /** The canonical address DealMachine matched ("Street, City, State ZIP"), for confirm-back. */
  matchedAddress: string | null;
  beds: number | null;
  bathsFull: number | null;
  bathsHalf: number | null;
  sqftAboveGrade: number | null;
  sqftBelowGrade: number | null;
  sqftTotal: number | null;
  yearBuilt: number | null;
  ageYears: number | null;
  ownerName: string | null;
  ownerMailingAddress: string | null;
  occupancy: 'owner_occupied' | 'absentee' | 'unknown';
  lotSqft: number | null;
  lotAcres: number | null;
  propertyType: string | null;
  zoning: string | null;
  saleHistory: Array<{ date: string; price: number | null }>;
  lastSalePrice: number | null;
  estimatedMarketValue: number | null;
  estimatedEquity: number | null;
  raw: Record<string, unknown>;
}

export interface LookupResult {
  status: 'ok' | 'not_found' | 'rate_limited' | 'error' | 'unconfirmed_fields' | 'not_configured';
  property: PropertyDetails | null;
  source: 'cache' | 'api';
  warnings: string[];
}

// Best-effort map. The enrichment response shape is not fully documented, so missing
// fields degrade to null and whole-bucket gaps push warnings → status 'unconfirmed_fields'
// so the caller (and the Ops agent) hedge or fall back to the raw record.
function mapResponse(raw: Record<string, unknown>, address: string, warnings: string[]): PropertyDetails {
  const num = (v: unknown): number | null => (typeof v === 'number' ? v : v != null && !isNaN(Number(v)) ? Number(v) : null);
  // Field names confirmed against the live /v1/enrichment/address response; older guesses kept as fallbacks.
  const yearBuilt = num(raw.year_built ?? raw.yearBuilt);
  const lotSqft = num(raw.lot_size_sqft ?? raw.lot_sqft ?? raw.lotSquareFeet ?? raw.lot_size);
  const livingSqft = num(raw.living_area_sqft ?? raw.sqft_total ?? raw.total_sqft ?? raw.building_sqft ?? raw.sqft);
  const lastSale = num(raw.last_sale_amount ?? raw.last_sale_price ?? raw.lastSalePrice);
  const avm = num(raw.estimated_value ?? raw.avm ?? raw.market_value ?? raw.estimated_market_value);
  const providedEquity = num(raw.estimated_equity_amount ?? raw.estimated_equity);
  const occRaw = String(raw.owner_occupied ?? raw.occupancy ?? '').toLowerCase();
  const occupancy: PropertyDetails['occupancy'] =
    occRaw === 'true' || occRaw === 'owner_occupied' || occRaw === 'owner' ? 'owner_occupied'
    : occRaw === 'false' || occRaw === 'absentee' ? 'absentee' : 'unknown';

  // The address DealMachine actually matched, in "Street, City, State ZIP" form — the user's
  // input can be partial or misspelled, so the caller confirms this back instead of echoing input.
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const mStreet = str(raw.property_address ?? raw.address_line_1 ?? raw.street_address);
  const mCity = str(raw.property_address_city ?? raw.city);
  const mState = str(raw.property_address_state ?? raw.state);
  const mZip = str(raw.property_address_zip ?? raw.zip ?? raw.zipcode);
  const matchedAddress = mStreet && mCity && mState
    ? `${mStreet}, ${mCity}, ${mState}${mZip ? ` ${mZip}` : ''}`
    : str(raw.property_address_full ?? raw.full_address ?? raw.formatted_address);

  const saleHistoryRaw = (raw.sale_history ?? raw.sales ?? []) as Array<Record<string, unknown>>;
  const saleHistory = Array.isArray(saleHistoryRaw)
    ? saleHistoryRaw.map(s => ({ date: String(s.date ?? s.sale_date ?? ''), price: num(s.price ?? s.amount) }))
    : [];
  if (!saleHistory.length && lastSale !== null) {
    saleHistory.push({ date: String(raw.last_sale_date ?? '').slice(0, 10), price: lastSale });
  }

  if (yearBuilt === null) warnings.push('year built unavailable');
  if (avm === null) warnings.push('no market value (AVM) returned — equity estimate unavailable');

  const estimatedEquity = providedEquity !== null ? providedEquity : (avm !== null && lastSale !== null ? avm - lastSale : null);

  return {
    address,
    matchedAddress,
    beds: num(raw.num_bedrooms ?? raw.beds ?? raw.bedrooms),
    bathsFull: num(raw.num_bathrooms ?? raw.baths_full ?? raw.bathrooms),
    bathsHalf: num(raw.baths_half),
    sqftAboveGrade: num(raw.living_area_sqft ?? raw.sqft_above ?? raw.building_sqft ?? raw.sqft),
    sqftBelowGrade: num(raw.sqft_below),
    sqftTotal: livingSqft,
    yearBuilt,
    ageYears: yearBuilt ? new Date().getFullYear() - yearBuilt : null,
    ownerName: (raw.owner_name ?? raw.ownerName ?? null) as string | null,
    ownerMailingAddress: (raw.owner_mailing_address ?? raw.mailing_address ?? null) as string | null,
    occupancy,
    lotSqft,
    lotAcres: lotSqft ? Math.round((lotSqft / 43560) * 100) / 100 : null,
    propertyType: (raw.property_type ?? raw.propertyType ?? null) as string | null,
    zoning: (raw.zoning ?? null) as string | null,
    saleHistory,
    lastSalePrice: lastSale,
    estimatedMarketValue: avm,
    estimatedEquity,
    raw,
  };
}

/** Pull the first property record out of an enrichment response (array, {data:[]}, or object). */
function extractFirstRecord(json: unknown): Record<string, unknown> | null {
  if (Array.isArray(json)) return json.length ? (json[0] as Record<string, unknown>) : null;
  if (json && typeof json === 'object') {
    const data = (json as Record<string, unknown>).data;
    if (Array.isArray(data)) return data.length ? (data[0] as Record<string, unknown>) : null;
    return json as Record<string, unknown>;
  }
  return null;
}

export async function lookupPropertyByAddress(address: string): Promise<LookupResult> {
  const warnings: string[] = [];
  const norm = normalizeAddress(address);

  // 1. cache (30-day TTL; saves a credit + latency)
  const cached = await getFreshPropertyByAddress(norm);
  if (cached) {
    return {
      status: 'ok',
      source: 'cache',
      property: mapResponse(cached.specs as Record<string, unknown>, address, warnings),
      warnings,
    };
  }

  if (!API_KEY) {
    return { status: 'not_configured', property: null, source: 'api', warnings: ['DEALMACHINE_API_KEY not set'] };
  }

  // 2. API — POST /v1/enrichment/address
  const r = await dealmachineRequest({
    method: 'POST',
    path: '/v1/enrichment/address',
    body: { data: [{ full_address: address }] },
  });

  if (r.status === 'rate_limited') {
    return { status: 'rate_limited', property: null, source: 'api', warnings: ['daily DealMachine cap reached'] };
  }
  if (r.status === 'not_found') {
    return { status: 'not_found', property: null, source: 'api', warnings };
  }
  if (r.status !== 'ok') {
    return { status: 'error', property: null, source: 'api', warnings: r.error ? [r.error] : [] };
  }

  const record = extractFirstRecord(r.json);
  if (!record) return { status: 'not_found', property: null, source: 'api', warnings };

  const details = mapResponse(record, address, warnings);
  const dmId = typeof record.dm_property_id === 'string' ? record.dm_property_id : null;
  await saveProperty({
    dealmachineId: dmId,
    addressNorm: norm,
    addressRaw: address,
    beds: details.beds,
    baths: details.bathsFull,
    sqft: details.sqftTotal,
    lotSqft: details.lotSqft,
    yearBuilt: details.yearBuilt,
    specs: record,
  });

  return { status: warnings.length ? 'unconfirmed_fields' : 'ok', property: details, source: 'api', warnings };
}

/** Format a property fact-sheet into iMessage-friendly bubbles (plain text, no markdown). */
export function formatPropertyForIMessage(p: PropertyDetails): string[] {
  const bubbles: string[] = [];
  const fmt = (n: number | null) => (n === null ? null : n.toLocaleString('en-US'));

  const specBits = [
    p.beds !== null ? `${p.beds} bd` : null,
    p.bathsFull !== null ? `${p.bathsFull}${p.bathsHalf ? `.${p.bathsHalf}` : ''} ba` : null,
    p.sqftTotal !== null ? `${fmt(p.sqftTotal)} sqft` : null,
    p.yearBuilt !== null ? `built ${p.yearBuilt}${p.ageYears !== null ? ` (${p.ageYears} yrs)` : ''}` : null,
  ].filter(Boolean);
  bubbles.push(`${p.matchedAddress ?? p.address}${specBits.length ? `\n${specBits.join(' / ')}` : ''}`);

  const lotBits = [
    p.lotAcres !== null ? `lot: ${p.lotAcres} ac${p.lotSqft ? ` (${fmt(p.lotSqft)} sqft)` : ''}` : null,
    p.propertyType,
    p.zoning ? `zoned ${p.zoning}` : null,
  ].filter(Boolean);
  if (lotBits.length) bubbles.push(lotBits.join(' / '));

  if (p.ownerName) {
    const occ = p.occupancy === 'absentee' ? 'absentee owner' : p.occupancy === 'owner_occupied' ? 'owner-occupied' : '';
    bubbles.push(`owner: ${p.ownerName}${occ ? ` (${occ})` : ''}${p.ownerMailingAddress ? `\nmailing: ${p.ownerMailingAddress}` : ''}`);
  }

  if (p.saleHistory.length) {
    const hist = p.saleHistory.slice(0, 3).map(s => `${s.date}${s.price ? ` — $${fmt(s.price)}` : ''}`).join('\n');
    bubbles.push(`sale history:\n${hist}`);
  }

  // Deliberately NOT surfaced: estimated market value / estimated equity. These are AVM-derived value
  // opinions, which the no-valuation charter forbids Maria from stating (charter §"never a property-
  // worth opinion"). Recorded sale history above is a permitted raw public record; a computed AVM/equity
  // dollar is not. The value fields stay on PropertyDetails for internal/raw-record use, never rendered.

  return bubbles;
}
