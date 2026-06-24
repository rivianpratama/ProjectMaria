// DealMachine property lookup (inventory bucket 2).
//
// FLAG: the exact endpoint path, auth header style, and response field names are
// behind auth-gated docs (https://api.docs.dealmachine.com/ai-assistants/introduction).
// Everything provider-specific is isolated in LOOKUP_PATH / buildHeaders / mapResponse
// so a single edit fixes the integration once the docs are confirmed. The full raw
// payload is always preserved in `raw` and persisted to properties.specs.

import { getFreshPropertyByAddress, saveProperty } from '../db/repositories/properties.js';
import { normalizeAddress } from '../db/repositories/deals.js';

const BASE_URL = process.env.DEALMACHINE_API_BASE_URL || 'https://api.dealmachine.com/v2';
const API_KEY = process.env.DEALMACHINE_API_KEY;
const DAILY_CAP = Number(process.env.DEALMACHINE_DAILY_CAP || 5000);
const MIN_SPACING_MS = Number(process.env.DEALMACHINE_MIN_SPACING_MS || 120);

// CONFIRM against docs: resource path + auth header.
const LOOKUP_PATH = '/property/lookup';
function buildHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' };
}

export interface PropertyDetails {
  address: string;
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

export const EQUITY_DISCLAIMER =
  'Rough estimate from last sale price vs. market value — context only, not financial advice.';

export interface LookupResult {
  status: 'ok' | 'not_found' | 'rate_limited' | 'error' | 'unconfirmed_fields' | 'not_configured';
  property: PropertyDetails | null;
  source: 'cache' | 'api';
  warnings: string[];
}

// --- rate-limit guard (serialized, min-spaced, daily cap, fail soft) ------
let lastCallAt = 0;
let dailyCount = 0;
let dailyWindow = '';
let queue: Promise<unknown> = Promise.resolve();

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

async function rateLimitedFetch(url: string): Promise<Response> {
  const run = queue.then(async () => {
    if (dailyWindow !== todayKey()) { dailyWindow = todayKey(); dailyCount = 0; }
    if (dailyCount >= DAILY_CAP) throw new RateLimitError();
    const wait = MIN_SPACING_MS - (Date.now() - lastCallAt);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastCallAt = Date.now();
    dailyCount++;
    return fetch(url, { method: 'GET', headers: buildHeaders() });
  });
  queue = run.catch(() => undefined);
  return run;
}

class RateLimitError extends Error {}

// CONFIRM field names against docs. Missing fields degrade to null; whole-bucket
// gaps set status 'unconfirmed_fields' so the caller hedges.
function mapResponse(raw: Record<string, unknown>, address: string, warnings: string[]): PropertyDetails {
  const num = (v: unknown): number | null => (typeof v === 'number' ? v : v != null && !isNaN(Number(v)) ? Number(v) : null);
  const yearBuilt = num(raw.year_built ?? raw.yearBuilt);
  const lotSqft = num(raw.lot_sqft ?? raw.lotSquareFeet);
  const lastSale = num(raw.last_sale_price ?? raw.lastSalePrice);
  const avm = num(raw.estimated_value ?? raw.avm ?? raw.market_value);
  const occRaw = String(raw.owner_occupied ?? raw.occupancy ?? '').toLowerCase();
  const occupancy: PropertyDetails['occupancy'] =
    occRaw === 'true' || occRaw === 'owner_occupied' || occRaw === 'owner' ? 'owner_occupied'
    : occRaw === 'false' || occRaw === 'absentee' ? 'absentee' : 'unknown';

  const saleHistoryRaw = (raw.sale_history ?? raw.sales ?? []) as Array<Record<string, unknown>>;
  const saleHistory = Array.isArray(saleHistoryRaw)
    ? saleHistoryRaw.map(s => ({ date: String(s.date ?? s.sale_date ?? ''), price: num(s.price ?? s.amount) }))
    : [];

  if (!('year_built' in raw) && !('yearBuilt' in raw)) warnings.push('year built unavailable');
  if (avm === null) warnings.push('no market value (AVM) returned — equity estimate unavailable');

  const estimatedEquity = avm !== null && lastSale !== null ? avm - lastSale : null;

  return {
    address,
    beds: num(raw.beds ?? raw.bedrooms),
    bathsFull: num(raw.baths_full ?? raw.bathrooms),
    bathsHalf: num(raw.baths_half),
    sqftAboveGrade: num(raw.sqft_above ?? raw.building_sqft ?? raw.sqft),
    sqftBelowGrade: num(raw.sqft_below),
    sqftTotal: num(raw.sqft_total ?? raw.total_sqft ?? raw.sqft),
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

export async function lookupPropertyByAddress(address: string): Promise<LookupResult> {
  const warnings: string[] = [];
  const norm = normalizeAddress(address);

  // 1. cache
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

  // 2. API
  try {
    const url = `${BASE_URL}${LOOKUP_PATH}?address=${encodeURIComponent(address)}`;
    const resp = await rateLimitedFetch(url);
    if (resp.status === 404) return { status: 'not_found', property: null, source: 'api', warnings };
    if (!resp.ok) {
      console.error(`[dealmachine] API error ${resp.status}`);
      return { status: 'error', property: null, source: 'api', warnings: [`API error ${resp.status}`] };
    }
    const raw = (await resp.json()) as Record<string, unknown>;
    const details = mapResponse(raw, address, warnings);

    await saveProperty({
      addressNorm: norm,
      addressRaw: address,
      beds: details.beds,
      baths: details.bathsFull,
      sqft: details.sqftTotal,
      lotSqft: details.lotSqft,
      yearBuilt: details.yearBuilt,
      specs: raw,
    });

    return { status: warnings.length ? 'unconfirmed_fields' : 'ok', property: details, source: 'api', warnings };
  } catch (err) {
    if (err instanceof RateLimitError) {
      return { status: 'rate_limited', property: null, source: 'api', warnings: ['daily DealMachine cap reached'] };
    }
    console.error('[dealmachine] lookup failed:', err);
    return { status: 'error', property: null, source: 'api', warnings: ['network error'] };
  }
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
  bubbles.push(`${p.address}${specBits.length ? `\n${specBits.join(' / ')}` : ''}`);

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

  if (p.estimatedEquity !== null) {
    bubbles.push(`~est. equity: $${fmt(p.estimatedEquity)}\n⚠️ ${EQUITY_DISCLAIMER}`);
  }

  return bubbles;
}
