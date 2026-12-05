# Bundle Price Manager (local)

A small app that keeps your Shopify bundle prices in sync with their component
prices. Change one product's price and it instantly shows every bundle that's
now wrong, with the corrected price ready to copy into Shopify.

Runs entirely on your computer. No accounts, no cloud, no Shopify credentials.
All data lives in **`data/data.json`** on your disk.

---

## One-time setup

1. Install [Node.js](https://nodejs.org) (the "LTS" version is fine).
2. Open a terminal **in this folder** and run:

   ```
   npm install
   ```

## Running it

```
npm start
```

Then open **http://localhost:4321** in your browser. Leave the terminal window
open while you use it. To stop, press `Ctrl+C` in the terminal.

Every change you make autosaves to `data/data.json`. A rolling backup of the
last 20 saves is kept in `data/backups/` automatically.

### Changing the app's code

The app is written in `public/app.src.jsx`; the browser runs the compiled
`public/app.js`. After editing the source, rebuild it:

```
npm run build
```

Colours, fonts and the top bar are in `public/theme.css` (shared with the
sign-in page); the sidebar's styles are in `public/index.html`.

---

## Loading your catalog and bundles

Your 738-product catalog is already loaded in `data/data.json`.

To (re)load from CSVs — for example after filling the bundle template:

```
npm run import -- products.csv bundle_template.csv
```

- **products.csv** columns: `name, sku, price` (optional `status`, `dead`).
  Rows with `dead = yes` are skipped.
- **bundle_template.csv** columns: `bundle_name, item_sku, qty`
  (optional `bundle_price` = current live Shopify price). One row per component;
  repeat `bundle_name` across rows for each item in that bundle. Items are
  matched to products by **SKU**.

> Note: `import` **replaces** everything in `data.json`. Your previous file is
> backed up first under `data/backups/`.

---

## How you'll use it day to day

1. A product price changes → edit it once on the **Products** tab.
2. Open **Needs updating** → every affected bundle is listed with old price,
   correct price, and the difference.
3. **Copy all** → paste into Shopify. Click **Mark all updated** so they go green.

That's it.

---

## Your data is yours

`data/data.json` is a plain text file. You can open it, copy it, put it in
Dropbox/Drive, or move it to another computer — the app reads whatever is there.
Back it up by copying that one file.

## Hosting it (free) — Vercel + Upstash Redis

`server.js` writes to a local file, which a serverless host can't keep. The
hosted copy instead uses **`api/data.js`** (a Vercel function) backed by
**Upstash Redis** — both have a permanent free tier, no card. The frontend and
`npm start` for local use don't change.

1. **Push to GitHub.**
2. **Vercel → Add New… → Project → import the repo.** Framework preset:
   **Other**. Deploy. (`public/` is served statically, `api/data.js` becomes the
   `/api/data` endpoint.)
3. **Add the database.** In the Vercel project: **Storage → Upstash → Redis →
   create** (free plan). Connect it to the project — this sets
   `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_*`;
   the code accepts either). Redeploy.
4. **Lock it down.** Project → **Settings → Environment Variables** → add
   `BASIC_AUTH_PASS`. `middleware.js` then sends everything
   to the `/login` page (it stays signed in for 30 days). Until it's set the URL
   is open to anyone.
   Redeploy.
   **A password per person:** add `APP_USERS` instead, as
   `Name:role:password` with a comma between people, e.g.
   `Tanushree:admin:xxxx,Mansi:viewer:yyyy` (no commas in a password, no colons
   in a name). Roles: `admin` can do everything; `viewer` can look at every
   page except Sales and Archive → Deleted, and can't change anything (no edits, Sync,
   Shopify pushes, or Zoho Refresh, notes, dates or quantities). The first
   sign-in copies everyone in `APP_USERS` onto the **Team** page, and from
   then on people are added, removed and given access there (see "Sharing it
   with the team" below). After that only the `admin`s in `APP_USERS` still
   sign in from it, as a backup way in. Keep `APP_USERS` set: without it (and
   without `BASIC_AUTH_PASS`) the site is open. Once `APP_USERS` is set,
   `BASIC_AUTH_PASS` no longer signs anyone in. With only `BASIC_AUTH_PASS`,
   any name works with that password.
5. **Load your catalog once.** Locally, make a `.env` file next to
   `package.json` with the two `UPSTASH_REDIS_REST_*` values (copy from the
   Upstash console), then:

   ```
   npm run seed
   ```

   This pushes `data/data.json` (or `seed/data.json`) into Redis. Without it the
   hosted app starts empty.

Backups: the last 20 pre-save versions are kept in the Redis list
`bundle-manager:backups`. To pull the live data down, open
`https://<your-app>/api/data` (after logging in) and save the JSON.

## Keeping the catalog in sync with Shopify

New products get added in Shopify over time. To pull those into the live app
**without disturbing anything else**, use the sync script. It only ever *adds*
products — it never edits or deletes an existing product, and never touches
bundles, prices you've changed by hand, or history. (Bundles link to products by
an internal id, so replacing the product list would break every bundle — hence
add-only.)

**Matching** (deciding whether an incoming product is already in the catalog):
by **SKU** when both sides have one; by **normalised name** as a fallback when
the incoming product has no SKU. A product with no SKU that isn't found by name
is *reported but not added* unless you pass `--include-nosku`. If an incoming
product has a new SKU but its name already exists, it's still added and flagged
as a likely duplicate for you to merge in the app.

### With a CSV export (no API setup)

1. Shopify admin → **Products → Export → All products → CSV**.
2. Dry run to see what would change:

   ```
   npm run sync-store -- path/to/products_export.csv
   ```

   It lists: new products with a SKU it would add, new products with no SKU
   (reported only by default), likely-duplicate name clashes, products already
   in the catalog (skipped), draft/archived (skipped), price differences
   (reported only, never changed), and catalog products missing from the export.
3. Happy with it? Add `--apply`:

   ```
   npm run sync-store -- path/to/products_export.csv --apply
   ```

   The previous state is backed up to `data/backups/before-sync-*.json` and to
   the Redis backup list first.

Flags: `--include-draft` also adds draft products (as inactive);
`--include-nosku` also adds products that have no SKU (matched by name);
`--base <file>` merges against a local JSON file instead of live data
(needs `--force` to `--apply`).

### Straight from the Shopify API

Create a **custom app** in Shopify admin (Settings → Apps and sales channels →
Develop apps), give it the **`read_products`** Admin API scope, install it, copy
the Admin API access token. Add to `.env`:

```
SHOPIFY_STORE=your-store.myshopify.com
SHOPIFY_ADMIN_TOKEN=shpat_...
```

Then:

```
npm run sync-store -- --shopify          # dry run
npm run sync-store -- --shopify --apply
```

### Automating it

`.github/workflows/sync-store.yml` runs the check **weekly as a dry run** and
posts the diff to the workflow summary. To actually add products, open the
**Actions** tab → *Sync store products* → **Run workflow** with *apply* checked.

Add these repository secrets (Settings → Secrets and variables → Actions):
`KV_REST_API_URL`, `KV_REST_API_TOKEN` (same as Vercel), `SHOPIFY_STORE`,
`SHOPIFY_ADMIN_TOKEN`.

Fully unattended auto-apply is possible (add `--apply` to the schedule step) and
reasonably safe since the script is add-only — but a weekly glance at the report
catches SKU typos and mis-statused products before they land.

### Other helpers

- `npm run pull` — download the current live catalog to `data/live-<time>.json`
  and refresh `data/data.json`. A quick manual backup, or a way to see exactly
  what's live before syncing.

## Seeing which bundles are out of stock

Bundles don't track their own stock — they're only as available as their least
available component. To see that at a glance, `scripts/fetch-stock.js` pulls
current inventory from Shopify and matches it onto your catalog by **SKU**
(same matching rule as the product sync). It only ever updates the `stock`
field on products that already exist — it never adds/removes products or
touches bundles, prices, or history.

```
npm run fetch-stock              dry run — reports what would change
npm run fetch-stock -- --apply   writes the refreshed stock live
```

Needs the same `.env` as `--shopify` sync above, plus your custom app's Admin
API token needs the **`read_inventory`** scope in addition to `read_products`
(Shopify admin → your app → Configuration → Admin API integration → add scope
→ Save; you'll be asked to accept the new scope, the token itself doesn't
change).

Once applied, the app shows:
- An **Out of stock** tab (sorted A–Z) listing every bundle blocked by a
  zero-stock component, and which component(s) those are. An "Out of stock"
  filter pill on both the **Bundles** and **Products** tabs finds the same
  thing without leaving those views.
- An `oos` tag on affected bundles in the **Bundles** list, and a red
  "out of stock" badge on the specific component when you open a bundle.
  Each bundle also shows its own sellable stock — the least of its active,
  tracked components, since that's what actually limits how many you can
  build.
- A **Stock** column on the **Products** tab for each product's own count
  (`—` means Shopify isn't tracking inventory for that item, so it's never
  flagged as a blocker). A discontinued (inactive) product is never counted
  as a stock blocker either — it's already flagged separately as missing.

`.github/workflows/fetch-stock.yml` runs this automatically every 4 hours
(`--apply`, since it only ever touches a stock number — safe to run
unattended) using the same repository secrets as the product sync workflow.
Trigger it manually anytime from the **Actions** tab → *Fetch Shopify stock* →
**Run workflow**.

## Adding bundles Shopify doesn't know are bundles

Shopify has no "bundle" concept the app can read — every bundle here is
built by hand. But on this store, a combo/packaged listing usually shows up
as an **active product with no SKU** (a real standalone product almost always
has one). `scripts/import-bundle-shells.js` uses that pattern: it adds each
matching Shopify listing as an **empty bundle shell** — name and current
price, zero components — so it lands in the same "not built yet" state as a
bundle you started yourself, ready for you to add its real components.

```
npm run import-bundle-shells              dry run
npm run import-bundle-shells -- --apply   writes the new (empty) bundles live
```

Only ever **adds** bundles — never touches an existing bundle or product.
Skips anything whose name already matches an existing bundle or product, and
excludes obvious non-bundles (gift cards, vouchers, partial-payment/test
listings) by name.

## One-click sync

The **"Sync with Shopify"** button in the app header runs all three of the
above in a single pass — new products, new bundle shells, and a stock
refresh — with one Shopify fetch and one write. Throttled to **once every
2 hours**, enforced by the server (`/api/sync`), not just the button, so
it's safe even if the endpoint is hit directly.

For the hosted app, it needs `SHOPIFY_STORE` and `SHOPIFY_ADMIN_TOKEN` added
to the Vercel project's **Environment Variables** (same two values as your
local `.env`) — without them the button fails with a clear "Shopify not
configured" message rather than doing anything unexpected. Locally, it works
through `npm start` as long as `.env` has those two values (server.js loads
`.env` itself for this route; no other local behavior needs it).

## Reorder tab (Zoho Inventory)

Separate from everything Shopify. Lists every active, stock-tracked **Zoho
Inventory** item whose stock on hand is below its reorder level — name, SKU,
vendor, reorder level, stock on hand, quantity to be received — plus an
**Expected by** date and **Notes** you type in. Filter by vendor to get the
same list as Zoho's *Vendor → Order Now* screen.

- **Quantity to be received** is worked out from open purchase orders
  (ordered − cancelled − the larger of received/billed; closed POs ignored),
  the same numbers Zoho's Order Now screen shows.
- **Refresh from Zoho** button (usable once every 2h, counted from the last press; enforced by the server), plus
  `.github/workflows/zoho-reorder.yml` every 8 hours. `npm run zoho-reorder`
  does a dry run locally (`-- --apply` to write).
- Refreshing only updates Zoho's numbers. It **never deletes a row** and never
  touches your dates/notes — items back above their reorder level move to the
  **Restocked** filter, notes intact.
- Stored under its own Redis key `bundle-manager:reorder` (locally
  `data/reorder.json`), never mixed into the catalog document.

**All items / Composite items:** two more views in the same tab, with
stock on hand and committed per active Zoho location that holds stock, in
transit (on a transfer, not received yet), then on hand / committed /
available matching Zoho's **Accounting Stock** box — minus anything sitting in
inactive locations (Head Office, Mumbai), which are left out. Items is cut
down to SKUs active in this catalog (i.e. live on Shopify); Composite items is
every active composite in Zoho. Both are pulled with the same refresh.

**Sharing it with the team:** the **Team** page (Settings, in the sidebar,
for people with the Team permission) lists everyone who can sign in. Add a
person with a name, an optional email and a password you choose and tell
them, and tick what they may do: see or edit the catalog, see or edit Zoho,
Sales, and Team itself. They sign in with their name or email. Access changes
apply within about 10 seconds; a new password, or removing them, signs them
out. People are stored in Redis (`bundle-manager:users`, see `lib/users.js`)
with PBKDF2-hashed passwords; the permissions are listed in `PERMS` in
`lib/auth.js`, and `middleware.js` checks them on every request. You can't
remove yourself or take Team away from yourself. The old no-password
`/inventory` link now just opens the main page, which asks them to sign in.
Price changes made from the old team page still show as "Team edited" in
History.

**Activity:** every delete, restore, rename and other edit to a
product or bundle is logged by the server (see `lib/activity.js`), with
who made it. Admins and viewers can see it. The Activity button beside Sync shows a
small dot when another browser has changed something since you last looked. Bundle price changes are left to History.
Nothing is deleted for good: Archive → Deleted can only be emptied by restoring.

**Sales table:** pieces and value per item for the last month, 6 months and
year, from Zoho sales orders. Admin only. `.github/workflows/zoho-sales.yml`
refreshes it daily, and the token needs `ZohoInventory.salesorders.READ`.

Needs, in `.env`, the Vercel project's Environment Variables, and the GitHub
repository secrets: `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`,
`ZOHO_REFRESH_TOKEN`, `ZOHO_ORG_ID` (a Zoho **Self Client** at
api-console.zoho.in with read-only scopes
`ZohoInventory.items.READ,ZohoInventory.purchaseorders.READ,ZohoInventory.contacts.READ,ZohoInventory.compositeitems.READ,ZohoInventory.settings.READ,ZohoInventory.transferorders.READ,ZohoInventory.salesorders.READ`).
Without the compositeitems scope the reorder list still refreshes; only the
location views don't. Without transferorders the location views load, just
without the TO tags under In transit.

The Zoho user who generates the Self Client code must have **every location**
under Accessible Locations (Zoho → Settings → Users → the user → pencil next
to Accessible Locations), even ones that hold no stock. Missing one, Zoho
leaves stock on hand off every item, so the reorder list reads all stock as 0.

## Later: connecting to Shopify

This version is deliberately standalone. If you later want it to pull and push
prices to Shopify automatically, that needs a hosted version with Shopify API
credentials — the bundle mapping you build here carries over unchanged.
