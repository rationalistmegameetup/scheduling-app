import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Airtable access with a shared cache, to keep Airtable API calls (which are
 * metered per month) to a minimum.
 *
 * - Each table is read whole and kept in Workers KV (binding AIRTABLE_CACHE),
 *   shared by every visitor worldwide. Pages filter the cached rows in memory.
 * - A table's cached copy is replaced only when it's stale: when this app
 *   writes to it (adding a session, RSVPing), when someone asks for a refresh
 *   at /api/refresh-cache (after editing Airtable directly), or after
 *   CACHE_MAX_AGE_SECONDS as a safety net.
 * - If Airtable refuses or doesn't answer within AIRTABLE_TIMEOUT_MS, the last
 *   good copy is served. With no copy at all, an AirtableUnavailableError is
 *   thrown and the error page asks people to email the organizers.
 */

const AIRTABLE_API = "https://api.airtable.com/v0";
const AIRTABLE_TIMEOUT_MS = 10_000;
export const CACHE_MAX_AGE_SECONDS = 6 * 60 * 60;
// How long a refreshed table stays fresh everywhere: KV edge copies of the
// version number can lag by up to this long after a write.
const VERSION_EDGE_TTL_SECONDS = 30;

export const TABLES = ["Events", "Days", "Locations", "Sessions", "Guests", "RSVPs"] as const;
export type TableName = (typeof TABLES)[number];

export type AirtableRecord = { id: string; fields: Record<string, any> };

export class AirtableUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AirtableUnavailableError";
    console.error("Airtable unavailable:", message);
  }
}

type KV = {
  get(key: string, options?: { type?: "text" | "json"; cacheTtl?: number }): Promise<any>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
};

function env(): Record<string, any> {
  try {
    return getCloudflareContext().env as Record<string, any>;
  } catch {
    return process.env as Record<string, any>;
  }
}

function config() {
  const e = env();
  const apiKey = e.AIRTABLE_API_KEY ?? process.env.AIRTABLE_API_KEY;
  const baseId = e.AIRTABLE_BASE_ID ?? process.env.AIRTABLE_BASE_ID;
  if (!apiKey || !baseId) throw new AirtableUnavailableError("Airtable isn't configured.");
  return { apiKey, baseId, kv: e.AIRTABLE_CACHE as KV | undefined };
}

async function airtableRequest(path: string, init: RequestInit = {}) {
  const { apiKey, baseId } = config();
  let res: Response;
  try {
    res = await fetch(`${AIRTABLE_API}/${baseId}/${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(AIRTABLE_TIMEOUT_MS),
    });
  } catch (err) {
    throw new AirtableUnavailableError(`Airtable didn't respond: ${String(err)}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new AirtableUnavailableError(`Airtable returned ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json() as Promise<any>;
}

/** Reads every record of a table straight from Airtable (no cache). */
export async function fetchTable(table: TableName, filterByFormula?: string): Promise<AirtableRecord[]> {
  const records: AirtableRecord[] = [];
  let offset: string | undefined;
  do {
    const params = new URLSearchParams({ pageSize: "100" });
    if (filterByFormula) params.set("filterByFormula", filterByFormula);
    if (offset) params.set("offset", offset);
    const page = await airtableRequest(`${encodeURIComponent(table)}?${params}`);
    page.records.forEach((r: any) => records.push({ id: r.id, fields: r.fields }));
    offset = page.offset;
  } while (offset);
  return records;
}

type CachedTable = { version: string; fetchedAt: number; records: AirtableRecord[] };

const cacheKey = (baseId: string, table: string) => `table:${baseId}:${table}`;
const versionKey = (baseId: string, table: string) => `version:${baseId}:${table}`;

// Within one Worker instance, avoid repeating KV reads in a single page load.
const memo = new Map<string, { at: number; value: CachedTable }>();

/** All records of a table, from the shared cache when it's current. */
export async function getTable(table: TableName): Promise<AirtableRecord[]> {
  const { baseId, kv } = config();
  if (!kv) return fetchTable(table); // e.g. local `next dev` without bindings

  const version = (await kv.get(versionKey(baseId, table), { cacheTtl: VERSION_EDGE_TTL_SECONDS })) || "0";
  const local = memo.get(table);
  if (local && local.value.version === version && Date.now() - local.at < 5_000) {
    return local.value.records;
  }

  const cached = (await kv.get(cacheKey(baseId, table), { type: "json" })) as CachedTable | null;
  const fresh =
    cached &&
    cached.version === version &&
    Date.now() - cached.fetchedAt < CACHE_MAX_AGE_SECONDS * 1000;
  if (fresh) {
    memo.set(table, { at: Date.now(), value: cached });
    return cached.records;
  }

  try {
    const records = await fetchTable(table);
    const value: CachedTable = { version, fetchedAt: Date.now(), records };
    await kv.put(cacheKey(baseId, table), JSON.stringify(value));
    memo.set(table, { at: Date.now(), value });
    return records;
  } catch (err) {
    if (cached) {
      console.warn(`Serving stale ${table} because Airtable failed:`, String(err));
      return cached.records;
    }
    throw err;
  }
}

/** Marks tables as changed, so the next read fetches them from Airtable again. */
export async function invalidate(...tables: TableName[]) {
  const { baseId, kv } = config();
  memo.clear();
  if (!kv) return;
  const stamp = String(Date.now());
  await Promise.all(tables.map((t) => kv.put(versionKey(baseId, t), stamp)));
}

export async function createRecords(table: TableName, records: { fields: Record<string, any> }[]) {
  const result = await airtableRequest(encodeURIComponent(table), {
    method: "POST",
    body: JSON.stringify({ records }),
  });
  return result.records as AirtableRecord[];
}

export async function deleteRecords(table: TableName, ids: string[]) {
  for (let i = 0; i < ids.length; i += 10) {
    const params = new URLSearchParams();
    ids.slice(i, i + 10).forEach((id) => params.append("records[]", id));
    await airtableRequest(`${encodeURIComponent(table)}?${params}`, { method: "DELETE" });
  }
}

/** Last refresh request time, to rate-limit /api/refresh-cache. */
export async function lastRefresh(): Promise<number> {
  const { baseId, kv } = config();
  return Number((kv && (await kv.get(`refreshed:${baseId}`))) || 0);
}
export async function markRefreshed() {
  const { baseId, kv } = config();
  if (kv) await kv.put(`refreshed:${baseId}`, String(Date.now()));
}
