const Airtable = require("airtable");

// Configured lazily on first use: on Cloudflare Workers the secrets are only
// available at request time, not at build time or module load.
let _base: any = null;
function getBase() {
  if (!_base) {
    Airtable.configure({
      endpointUrl: "https://api.airtable.com",
      apiKey: process.env.AIRTABLE_API_KEY,
    });
    _base = Airtable.base(process.env.AIRTABLE_BASE_ID);
  }
  return _base;
}

export const base = (tableName: string) => getBase()(tableName);
