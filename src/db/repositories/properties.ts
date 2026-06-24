import { randomUUID } from 'node:crypto';
import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';
import type { Property } from '../types.js';

// 30-day freshness window for the DealMachine specs cache.
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function rowToProperty(r: any): Property {
  return {
    id: r.id,
    dealmachineId: r.dealmachine_id ?? null,
    addressNorm: r.address_norm ?? null,
    beds: r.beds ?? null,
    baths: r.baths ?? null,
    sqft: r.sqft ?? null,
    lotSqft: r.lot_sqft ?? null,
    yearBuilt: r.year_built ?? null,
    specs: r.specs ?? {},
    fetchedAt: r.fetched_at ?? null,
  };
}

export interface PropertyUpsert {
  dealmachineId?: string | null;
  addressNorm: string;
  addressRaw?: string;
  beds?: number | null;
  baths?: number | null;
  sqft?: number | null;
  lotSqft?: number | null;
  yearBuilt?: number | null;
  specs: Record<string, unknown>;
}

export async function getFreshPropertyByAddress(addressNorm: string): Promise<Property | null> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('properties')
        .select('*')
        .eq('address_norm', addressNorm)
        .order('fetched_at', { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const prop = rowToProperty(data);
      if (prop.fetchedAt && Date.now() - Date.parse(prop.fetchedAt) < CACHE_TTL_MS) return prop;
      return null;
    } catch (error) {
      logDbError('getFreshPropertyByAddress', error);
    }
  }
  const prop = mem.properties.get(addressNorm);
  if (prop?.fetchedAt && Date.now() - Date.parse(prop.fetchedAt) < CACHE_TTL_MS) return prop;
  return null;
}

export async function saveProperty(input: PropertyUpsert): Promise<Property> {
  const fetchedAt = new Date().toISOString();
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('properties').insert({
        dealmachine_id: input.dealmachineId ?? null,
        address_norm: input.addressNorm,
        address_raw: input.addressRaw ?? null,
        beds: input.beds ?? null,
        baths: input.baths ?? null,
        sqft: input.sqft ?? null,
        lot_sqft: input.lotSqft ?? null,
        year_built: input.yearBuilt ?? null,
        specs: input.specs,
        fetched_at: fetchedAt,
      }).select().single();
      if (error) throw error;
      return rowToProperty(data);
    } catch (error) {
      logDbError('saveProperty', error);
    }
  }
  const prop: Property = {
    id: randomUUID(),
    dealmachineId: input.dealmachineId ?? null,
    addressNorm: input.addressNorm,
    beds: input.beds ?? null,
    baths: input.baths ?? null,
    sqft: input.sqft ?? null,
    lotSqft: input.lotSqft ?? null,
    yearBuilt: input.yearBuilt ?? null,
    specs: input.specs,
    fetchedAt,
  };
  mem.properties.set(input.addressNorm, prop);
  return prop;
}
