import { TABLES, invalidate, lastRefresh, markRefreshed } from "@/db/db";

export const dynamic = "force-dynamic";

// Anyone may ask for a refresh (e.g. after editing Airtable directly), but at
// most once a minute, since every refresh costs Airtable API calls.
const MIN_INTERVAL_MS = 60_000;

async function refresh() {
  const since = Date.now() - (await lastRefresh());
  if (since < MIN_INTERVAL_MS) {
    const wait = Math.ceil((MIN_INTERVAL_MS - since) / 1000);
    return new Response(`Refreshed recently. Try again in ${wait} seconds.`, { status: 429 });
  }
  await markRefreshed();
  await invalidate(...TABLES);
  return new Response(
    "Done. The schedule will load fresh data from Airtable within about 30 seconds.",
    { headers: { "Content-Type": "text/plain; charset=utf-8" } }
  );
}

export const GET = refresh;
export const POST = refresh;
