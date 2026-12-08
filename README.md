# ECRM Schedule

Schedule app for the East Coast Rationalist Megameetup, live at
https://schedule.rationalistmegameetup.com.

It is a Next.js 14 app whose data (events, days, locations, sessions, guests, RSVPs)
lives in the Airtable base `appnUhmGRDs5DBARP`. It runs on Cloudflare Workers via
[OpenNext](https://opennext.js.org/cloudflare).

## Configuration

| Name | Kind | Where |
| --- | --- | --- |
| `AIRTABLE_BASE_ID` | plain variable | `wrangler.jsonc` (`vars`) |
| `AIRTABLE_API_KEY` | secret (Airtable personal access token with `data.records:read` and `data.records:write` on the base) | Cloudflare dashboard → Workers & Pages → `ecrm-schedule` → Settings → Variables and Secrets, or `npx wrangler secret put AIRTABLE_API_KEY` |

Event-specific text (title, description, time zone, year) is in `utils/constants.ts`.

## Development

```bash
npm install
# create .dev.vars with AIRTABLE_API_KEY=... and AIRTABLE_BASE_ID=appnUhmGRDs5DBARP
npm run dev        # Next.js dev server on http://localhost:5000
npm run preview    # build for Workers and run locally in workerd
```

## Deployment

Pushes to `main` are built and deployed by Cloudflare Workers Builds
(build command `npx opennextjs-cloudflare build`, deploy command
`npx opennextjs-cloudflare deploy`). To deploy by hand: `npm run deploy`
(requires `wrangler login`).

The custom domain `schedule.rationalistmegameetup.com` is attached to the Worker
in the Cloudflare dashboard (Settings → Domains & Routes).
