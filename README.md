# cdmx_trip_planner

A Mexico City walking-trip planner: three walking routes that open in Google Maps, a checklist of 40 places, and a trip budget calculator.
One static page and a small Cloudflare Worker API, with Gmail sign-in. The interface is in Thai.

**Live:** https://cdmx.kasion.dev (Cloudflare Worker `cdmx-trip`)

## Run

Needs Node 22 (`nvm use 22`). There is no build step.

```bash
npm install
npx wrangler dev     # http://localhost:8787
```

The page stays locked until you sign in. Local data stays in the browser, because `OWNER_EMAILS` is not set locally.

## Deploy

By hand:

```bash
npm run deploy
```

## Settings

- `OWNER_EMAILS`: Worker secret, comma-separated Gmail addresses whose data is synced. Set with `npx wrangler secret put OWNER_EMAILS`. Other accounts can sign in, but their data stays in their browser. If it is missing, nobody syncs.
- `FIREBASE_PROJECT_ID`: in `wrangler.jsonc`, the Firebase project whose sign-in tokens the Worker accepts. The matching web config is in `public/index.html`.

## Good to know

- The D1 database `kasidit-money-db` belongs to the `kasidit-money` project, and so do its migrations. Never add or run migrations from here.
- This Worker reads and writes only the `mexico_state` key, which it shares with `kasidit_mexico` (mexico.kasion.dev). Before every save, the page reads the latest record and changes only the places and `settings.trip` it touched. Keep it that way, or edits made in the other app are lost.
- Places are matched by exact name. `kasidit_mexico` carries its own copy of the list, so rename a place in both projects. A saved visit stays under the old name.
- A new hostname must be added to the authorized domains in Firebase Authentication, or sign-in fails.
