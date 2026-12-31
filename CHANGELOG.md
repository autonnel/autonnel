# Changelog

## 1.50.5

- **Funnel stats accept exact timestamps.** `get_stats` (REST `GET /api/v1.1/analytics`) crashed with a server error when `startDate` or `endDate` was a full timestamp such as `2026-12-31T03:00:00Z`. It now takes either `YYYY-MM-DD`, read as whole days in `timezone`, or a timestamp with `Z` or an offset, used as an exact time. Any other value, including impossible days like `2026-02-30`, returns `400` with the accepted formats. No schema change.

## 1.50.4

- **Pages and admin screens no longer get stuck returning errors on Cloudflare Workers.** When several requests looked up the same uncached page, user permissions or setting at once, they shared one database load, and that load ran on the first request's connection. If the first request ended before the load finished, for example because the visitor closed the tab, every other request waiting on it failed with "This promise was created by a request that has since ended". New requests for the same page or user kept failing until the Worker instance restarted. Concurrent loads are now shared only within a single request. Results that have already loaded are still cached as before. No schema change.

## 1.50.3

- **PayPal Express through a hosted-page plugin.** On a domain with no direct PayPal account, the PayPal Express block no longer disappears when a bound payment plugin offers express checkout (`express: true` in its public config). It shows a PayPal button that sends the buyer to the plugin's hosted page without filling in the form, and PayPal collects the contact details and address. When a domain has both, the direct PayPal account keeps the button. Express orders no longer pass the placeholder buyer (`deferred@express.invalid`, address "Pending") to payment plugins: `context.buyer` is empty until the payer is reported at capture. No schema change.

## 1.50.2

- **Declined PayPal payments no longer become paid orders.** PayPal can return a capture ID and an amount for a card it declined, and checkout recorded that as paid. An order is now created only when PayPal reports the capture as completed. A declined buyer sees an error and can try another card. A payment PayPal is still reviewing creates its order once PayPal completes it. Check earlier PayPal card orders against your PayPal account before shipping. No schema change.

## 1.50.1

- **Date and time in the order list.** The **Created** column shows the full date and time in the site time zone instead of "12h ago". Hover over it for the relative time and the time zone. No schema change.

## 1.50.0

- **Bind domains from the payment account page.** An account's page (`/payment/accounts/<id>`) now has an editable **Domains** section: bind a domain, change its binding fields such as PhotonPay's Site ID, or unbind it. Replacing another account on a domain asks for confirmation first. Creating an account opens its page so it can be bound right away. The **Payment** tab on each domain works as before. No schema change.

## 1.49.2

- **Variant images in the order list.** Every variant of a product showed the same product image. The list now shows the variant's own image and falls back to the product image when it has none. Needs a schema update (`catalog_variant_views.imageUrl`); images appear after the next catalog sync.

## 1.49.1

- **Large order exports no longer run out of memory.** Exporting thousands of orders to CSV, most of all with unpaid checkouts included, could fail on Cloudflare Workers. The export now loads orders in small batches. Columns, order, filters and the 10,000 row limit are the same.

## 1.49.0

- Payment plugins can update individual non-secret account fields that they explicitly declare writable. Updates check for concurrent edits and record a redacted audit entry.

## 1.48.2

- **Page Currency in the page editor.** The setting had no label and looked different from the options above it. It now has its title and the same style as the rest.

## 1.48.1

- **Repeated partial refunds.** Refunding the same amount or percentage twice on one charge showed a success message the second time, but no money was sent. Each refund now goes through until the charge is fully refunded. Retrying a refund that the payment provider rejected also sends it again instead of showing success.

## 1.48.0

- **More detail in the order list.** Each row now shows the user ID (the visitor ID used in analytics, click to copy), the product variant, the country and the last payment error of that checkout. Unpaid checkouts use the country of the visitor's connection, because PayPal Express has no real address until the buyer pays. The search box also finds a user ID, and the CSV export has the same details. An attempt that failed before a payment was started still has no row.

## 1.47.0

- **Unpaid checkouts in the order list.** The status filter on the Orders page is now one select: All, Paid, Shipped, Delivered and Refunded. It opens on Paid, which covers paid, shipped and delivered orders. All also lists buyers who started a payment that never became an order, with products, amount, payment method and domain. The CSV export follows it. The 24-hour numbers, the API and reports still count orders only.
- **"To" date in the order filter.** On servers not running in UTC, the end date could cut off part of the chosen day. It now always covers the whole UTC day.

## 1.46.0

- **More complete Meta conversion events.** Storefront payment and purchase events can include the checkout page, product variants, quantities and prices. Purchases also carry the sale reference. With advanced matching enabled, Meta can match events using browser information and hashed customer details. A refusal takes priority. The postback now checks and records Meta's received event count.

## 1.45.3

- **Sales go first when ad events wait to be sent.** An ad event that could not be sent right away waits for the next scheduled run, and after a busy hour many page views can be waiting too. Purchases and affiliate sales are now sent first, then payment starts, then page and checkout views. Order pushes and emails waiting in the job queue also go ahead of page views.

## 1.45.2

- **Purchases reach ad platforms on time.** Internal records of page view postbacks shared one queue with payments. On a busy store that queue could run hours or days behind, and purchase events, payment start events and order notifications waited in it. Those records no longer take a place in the queue, and an existing backlog clears on the first scheduled run after the upgrade.

## 1.45.1

- **Orders show how a PayPal order was paid.** The order list and the order page now say PayPal Express, PayPal or PayPal Card instead of PayPal for all three. Orders placed before 1.14.0 have no record of the button and still say PayPal.
- **Card details on PayPal card orders.** New orders paid through the PayPal card form show the card brand and last four digits on the order page.

## 1.45.0

- **Scheduled work for several tenants.** `runScheduled` takes `{ tenantIds }`, for hosts that serve several tenants from one database. Ad spend, postback retries, recall, payments, fulfillment and the other tenant-scoped sweeps then run for each tenant that has something to do. Such a host runs plugin crons itself. Single-store installs are unchanged.
- **Uploads stay inside their storage prefix.** A crafted file name with encoded `..` segments could write outside the configured key prefix. Such names are now refused.

## 1.44.4

- **Store orders go to the clicked ad's pixel.** On a funnel without a bound ad account, an order from a Meta ad now goes only to the pixel that ad's ad set optimizes for. When that pixel is unknown or not connected, or the order did not come from a Meta ad, it still goes to every account with a Purchase mapping, so no order is lost. Bound funnels are unchanged.

## 1.44.3

- **Page view events go only where they can be matched.** Page view, checkout view and payment start events from a visitor without a Meta click are no longer sent to Meta, which rejected them. On a funnel without a bound ad account, these events now go only to the platform the visitor clicked from, and for Meta only to the pixel of the clicked ad. If you have several Meta pixels and that pixel is unknown, bind the funnel to keep sending them. Purchases are unchanged.

## 1.44.2

- **Affiliate sales find their pixel.** Affiliate conversions on a funnel without a bound ad account now go to the Meta pixel that the clicked ad's ad set optimizes for, as long as that pixel is connected. Before, they were not sent. Bound funnels and store orders are unchanged.
- **Upgrade:** run `prisma db push` first (one nullable column, `ad_creatives.conversionPixelId`). It fills on the next ad spend sync.

## 1.44.1

- **The REST switch covers plugin routes.** With the REST API off in Settings → API Keys, routes that plugins add under `/api/v1.1` now answer `403 rest_disabled` like the built-in ones. Integrations that call them stop too.

### Upgrade from 1.31

`prisma db push` stops with a data loss warning, because this version adds unique indexes to existing tables. With Docker Compose the `schema` service then fails and the app does not start. The columns are new and empty, so nothing is lost. Back up the database, then add them by hand **before** you start the new version:

```sql
ALTER TABLE funnels ADD COLUMN IF NOT EXISTS "urlDomainId" TEXT, ADD COLUMN IF NOT EXISTS "urlPath" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "funnels_urlDomainId_urlPath_key" ON funnels ("urlDomainId", "urlPath");
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "memberships_tenantId_code_key" ON memberships ("tenantId", code);
```

With the bundled Compose database, save this as `upgrade.sql` and run `docker compose exec -T db psql -U autonnel -d autonnel < upgrade.sql`.

Then upgrade as usual (`docker compose pull && docker compose up -d`, or `prisma db push` and deploy). Finally copy existing funnel and order tags to the new tag keys, otherwise they are not shown. This can be repeated:

- Docker Compose: `docker compose run --rm app node dist/cli/index.js tags:migrate`
- Elsewhere: `npx autonnel tags:migrate`

## 1.44.0

- **Plugin tools for AI agents.** A plugin's `agentTools` entry with a `rest` address is offered to API keys over MCP and in `GET /api/v1.1/tools`, with the same permission and Write checks as built-in tools. Without `rest`, only the admin assistant has it. A plugin error named `PluginToolError` shows its message to the caller.

## 1.43.0

- **Tags on plugin objects.** Plugins declare their own object types in `taggables` and read and write tags with `runtime.tags`. The types appear under Used on in Settings → Tags. Run `prisma db push` before deploying: `tag_assignments` gets two columns and a unique index.

## 1.42.1

- **Visitors keep their identity when the browser drops the cookie.** Links between funnel steps on one domain carry the visitor id, so in-app browsers that lose the cookie no longer count one person twice.

## 1.42.0

- **User codes.** Settings → Users has a Code per member, 2 to 10 letters or digits and unique in the workspace. Plugins read it with `runtime.read.userCode` and `runtime.read.members`. Run `prisma db push` before deploying: `memberships` gets a column and a unique index.

## 1.41.0

- **Tag values in the sync API.** `GET /api/v1.1/sync/tag-values?key=<key>` (tool `sync_tag_values`) returns the tag value of every campaign and funnel. Order sync rows carry `funnelId`.

## 1.40.2

- **Visits stay with the funnel they came in through.** When cloaking shows another page at a funnel's address, page views and other behaviour events are recorded under the requested funnel and step. They used to go to the shown page's own funnel, or to none. The shown page keeps its own scripts, pixels, links and checkout.

## 1.40.1

- **Ad spend no longer lands on a page shown in place of the ad's page.** Ads are assigned to the funnel their visitors reach. When cloaking showed another page at the ad's address, mostly to platform crawlers, the ad could be assigned to that page's funnel and its spend reported there. Such visits now count for the funnel whose page the address names, and people outrank crawlers. Existing ads are corrected by the next hourly sync; manual assignments are untouched.

## 1.40.0

- **New funnels get their own URL.** When the first landing or checkout page is added, the funnel gets a free address, `<page slug>-<number>`, on that page's domain. Change or clear it in the funnel's Settings tab. A duplicated funnel gets one too; experiment variants and existing funnels are unchanged.
- **A funnel URL can follow the first page's domain.** Leave the domain at "Same as the first page" and enter only a path: the address works on every domain the first page is attached to and moves with it. On other domains of the store it redirects to the page. New funnels use this. In the API, leave `domain` out of `url`; responses carry `followsPage`. Removing a domain now moves the URLs that used it to the first page's domain, with the same path.
- **Copy ad link and View name the funnel.** For a funnel without its own URL, the link carries `funnelId`, so visits to a page shared by several funnels are recorded under the right one. `entryUrl` of `get_funnel` does the same, and ad destination links with `funnelId` match that funnel.

## 1.39.0

- New read-only tool `diagnose_funnel` (assistant, MCP and `GET /api/v1.1/funnels/:funnelId/diagnosis`): explains why a funnel step has few visitors, clicks or conversions, including visits recorded under another funnel and button clicks that stopped.

## 1.38.0

### Added

- **A tag key can accept listed values only.** Turn on "Only allow listed values" on a key in Settings > Tags. People then pick from the values listed under the key and cannot type new ones. This holds on every path: funnel, order and ad account pages, the order list's bulk tagging, the API, MCP and the assistant. Values already in use stay listed. Admins add values with the new Add value box on each key's card (`POST /api/settings/tags/:keyId/values`), and rename or delete them as before. `list_tag_keys` returns `restricted`.
- **Tag fields open a searchable list.** Clicking a tag field lists the key's values, and typing narrows the list. Arrow keys and Enter pick a value. On free-text keys, a typed value that isn't listed yet appears as the first entry. The order list's bulk tag box uses the same field.

### Upgrade

- `db push` adds `tag_keys.restricted` (boolean, default false). Push before deploying.

## 1.37.0

### Added

- **Plugin read port `paypalAccessTokens()`**: an access token for each active PayPal account, from the same cache checkout uses. The client secret is never returned. For private deployments where another system calls PayPal with the same app.
- **API key routes can require a feature.** `apiGuard({ auth: 'externalApi', feature })` checks the feature against the key's permissions (the owner's grants narrowed by the key's ceiling) instead of refusing every request. It works on paths where API keys are accepted (`/api/v1.1/*`, `/api/mcp`), so plugin routes there can be gated on their own features.

## 1.36.0

### Changed

- **A tag key says which types it is required on**, instead of a single "required on funnels" switch. In Settings > Tags each type the key is used on has its own Required box, offered only on types people create by hand (funnels today; orders and ad accounts are created automatically). The API and `list_tag_keys` use `requiredOn` (a list of types); `list_tag_keys` still returns `required`, true when funnels are in the list. A type the key stops being used on leaves the list.

### Upgrade

- `db push` adds `tag_keys.requiredOn`. Run `npx autonnel tags:migrate` before and after deploying: it carries the 1.35 required flag over. The old `required` column is kept in step, so going back to 1.35 keeps the rule.

## 1.35.0

### Added

- **Tags have keys.** Settings > Tags defines the keys (for example Project or Owner), which objects they apply to (funnels, orders, ad accounts), whether an object can have several values, and whether a new funnel must have one. Only people with the new `settings.tags` permission create keys; everyone else picks a key and fills in a value. Values can be renamed, moved to another key or deleted for every object at once.
- **Ad accounts can be tagged** on their page under Marketing, and the list filters by tag.
- Tag filters list values under their key, with "Not set" for keys that allow one value. Values of one key are alternatives; different keys must all match. In URLs and tools: `Key:value`, `Key:` for objects without the key, or a bare value under any key.
- `attributes` (key name to values) on funnels and orders in the API and the MCP tools, and a `list_tag_keys` tool. `tags` keeps working and means the default key.
- The plugin read port has `tagKeys(entity)`, and `funnels()` returns `attributes`.

### Upgrade

- `db push` adds three tables (`tag_keys`, `tag_values`, `tag_assignments`). Then run `npx autonnel tags:migrate`, deploy, and run it once more. It puts every existing tag under a default key called `name`, and can be repeated.

## 1.34.1

### Fixed

- **A funnel URL no longer returns 404 after its landing page is deleted.** If the checkout page that takes its place is not attached to the domain of the funnel URL, visitors are redirected to the checkout page's own address, with their query parameters and the funnel id.

## 1.34.0

### Added

- **Funnels can have their own URL.** Settings tab, `url` on `POST`/`PUT /api/funnel`, `create_funnel` and `update_funnel`. It opens the funnel's first page on any of your domains, and everything that belongs to the visit (analytics, ads, cloaking) uses that funnel. Without one, the first page's address is used as before. `get_funnel` returns `url` and `entryUrl`; `list_live_pages` returns `funnelUrl`.
- The plugin read port's `funnels()` returns each funnel's `url`.

### Upgrade

- `db push` refuses to add a unique index on its own. Run this first, then `db push`, then deploy:

  ```sql
  ALTER TABLE funnels ADD COLUMN IF NOT EXISTS "urlDomainId" TEXT, ADD COLUMN IF NOT EXISTS "urlPath" TEXT;
  CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "funnels_urlDomainId_urlPath_key" ON funnels ("urlDomainId", "urlPath");
  ```

## 1.33.0

### Added

- **Plugins can add tabs inside a funnel.** The new `funnel.tabs.append` UI slot puts a plugin page next to the built-in funnel tabs.
- **Storefront guards know the funnel.** `storefrontGuard` input carries `funnel` (`id`, `entryOf`), and the plugin read port's `funnels()` returns each funnel's `firstPageId`.

## 1.32.1

### Fixed

- **Meta catalog and dynamic creative ads get their destination URL.** The sync now also reads the link of catalog ads (`object_story_spec.template_data.link`) and dynamic creatives (`asset_feed_spec.link_urls[].website_url`). Before, these ads had no destination URL, so they could only be matched to a funnel through visits that carried their `ad_id`.
- **Unassigned creatives list tells same-named ads apart.** **Marketing → Ad spend → Unassigned creatives** now shows each ad's campaign, ad set and ad id, so ads that share a name (common with duplicated ad sets) can be assigned to the right funnel.

## 1.32.0

### Added

- **Marketplace page.** A new top-level **Marketplace** item in the admin lists the plugins and templates sold on autonnel.com, grouped by kind, each opening its product page. The catalog is loaded by the browser from autonnel.com; when it can't be reached the page says so and links to https://autonnel.com/marketplace. The built-in admin role sees it; custom roles need the new **Marketplace** permission. autonnel.com counts self-hosted deployments from the origin of these catalog requests and receives nothing else.
- **Activate purchased plugins and templates in a source checkout.** `pnpm autonnel install <item>` downloads the package into `packages/`, records it in `autonnel.plugins.json`, regenerates `autonnel.plugins.ts` (loaded on Node and Workers) and runs `schema:sync` to merge the plugin's tables into `prisma/composed/`. `pnpm autonnel uninstall <item>` removes it and lists the tables it leaves behind. The published `npx autonnel` refuses to install into a checkout. Marketplace packages declare their factory export in `package.json` `autonnel.factory`.
- **`docker-compose.build.yml`** builds your own image with the installed plugins; the official image can't load plugins.

### Fixed

- **Marketplace images load on self-hosted deployments.** Catalog images are resolved against autonnel.com instead of the admin's own origin, where every one returned 404 (this also affected the templates section of the new page dialog).

## 1.31.0

### Added

- **Shopify Dev Dashboard apps.** Since January 1, 2026 Shopify no longer lets stores create custom apps that show a permanent Admin API access token, so **Settings → Ecommerce** now takes the **Client ID** and **Client secret** of an app created in the Dev Dashboard from the store's own admin (**Authentication → Dev Dashboard app**). autonnel requests a 24-hour token with the client credentials grant, caches it in `ecommerce.shopify_token` and requests a new one 10 minutes before it expires. Saving checks the credentials against Shopify and refuses them with the reason (app in another organization, app not installed, unknown Client ID, wrong store domain). Setup guide: https://autonnel.com/docs/settings/shopify-app
- **Access token** stays available for legacy custom apps created before 2026. Choosing one mode drops the other's stored credentials.

### Changed

- **The Shopify Connect button only shows when `SHOPIFY_CONNECT_APP_URL` is set.** It no longer defaults to the hosted helper app, which now serves Autonnel Cloud consoles only.
- **Resync reports why Shopify refused a token** instead of "No active e-commerce backend".

## 1.30.1

### Fixed

- **A spend refresh cut off by Workers no longer blocks every spend sync for an hour.** Manual syncs (`runtime.refreshAdSpend()`, Refresh now) run in `waitUntil`, which Workers end about 30 seconds after the response; the cut-off run never released the shared `ads.insights` lock, which had the hourly sweep's 3600s TTL. Manual syncs now stop starting accounts after 18 seconds (least recently synced first) and take the lock for 60 seconds. The hourly sweep's lock TTL drops to 20 minutes.

### Changed

- **Ad creatives and daily metrics are written in one statement per account** (`INSERT ... ON CONFLICT` over a jsonb parameter) instead of one upsert per row. An account with about 100 ads took 50 to 100 seconds, almost all of it database round trips.
- **The active-account spend sync runs every 5 minutes** instead of 10, and the ad sweeps start at the beginning of the scheduled tick, beside the other sweeps, instead of about 4 minutes in.
- Accounts are synced through a pool of 6 workers instead of fixed batches of 6, so one slow account no longer holds up the others.

## 1.30.0

### Added

- **Spend of active ad accounts refreshes every 10 minutes.** A new `ads.insights.active` cron re-pulls today and yesterday (daily, hourly and country rows) for the accounts that had spend in the last 2 days. It shares the hourly sync's lock and is skipped in a tick where the hourly sync ran. Thumbnails stay on the hourly sync.
- **`runtime.refreshAdSpend()`** for plugins starts the same sync in the background, at most once per tenant every 2 minutes, and returns `{ started: true }` or `{ started: false, reason: 'cooldown' | 'busy', retryAfterSeconds }`. `read.adSyncStatus()` also returns `lastRunAt` (start of the latest account sync, failed ones included) and `syncing` (a sync started in the last 15 minutes is still running).
- Cron catalog entries can share another job's lock with `lockAs`.

### Changed

- The ad sync runs 6 accounts at a time instead of 3.

## 1.29.2

### Fixed

- **Meta ad thumbnails are 320px again.** The size was sent as top-level query parameters, which Meta ignores for the nested creative, so every thumbnail came back 64x64. It is now a parameter of the `creative` field. Thumbnails copied by 1.29.0 or 1.29.1 are re-copied once their `thumbnailKey` is cleared.

## 1.29.1

### Fixed

- **Concurrent outbound fetches on Node no longer fail closed.** When several `safeFetch` calls started together before the DNS and pinned-client probes finished, all but the first were rejected with "this runtime provides neither DNS validation nor address pinning". `ads:backfill-thumbnails` hit this on every ad; Workers were not affected.
- **`ads:backfill-thumbnails` no longer abandons uploads after 1 ms.** Its unbounded budget became a 1 ms timer. The command now also exits when it is done instead of being held open by keep-alive sockets.

## 1.29.0

### Added

- **Ad creative sync with thumbnails.** The ad sync stores each ad's creative (format, headline, body) and keeps a copy of its thumbnail in site storage. `npx autonnel ads:backfill-thumbnails` fills existing ads.
- **`read.adCreatives` for plugins.** Returns an ad's creative fields and thumbnail URL by ad id (at most 1000 ids per call).
- **`leading` slot on `MetricsTableRow`.** Renders content (such as a thumbnail) before the row label; rows without it look the same.

## 1.28.2

### Changed

- **NTT America (ASN 2914) counts as a crawler network.** Meta re-opens ad links from NTT addresses with a phone user agent and an `l.facebook.com` referer, and these visits never run the page's JS. Analytics, Page data and Affiliate leave traffic from ASN 2914 out when "Click ID & non-DC only" is on, including past data. In Ad Journey, visits from ASN 2914 stop counting as real visitors from the next rollup on; visits already rolled up keep their flag. Storefront 404s from ASN 2914 are counted as crawler hits.

## 1.28.1

### Fixed

- **Closing the PayPal window showed "PayPal checkout failed".** When a buyer closed the PayPal window before it finished loading, the PayPal SDK reported it as an error, so the PayPal Express button and the PayPal button in the payment form showed "PayPal checkout failed. Please try again." and recorded a `PAYPAL_ERROR`. It is now handled as a cancel: no message and no error event, and clicking PayPal again reuses the same order.

## 1.28.0

### Fixed

- **Checkout could submit an empty cart.** The checkout session (cart, coupon, buyer, linked sale) was kept in Workers KV, which can return the previous value for up to a minute after a write. A buyer who picked a product and paid within that window could get `Cannot assemble a checkout from an empty cart` and the PayPal button showed "PayPal checkout failed". Sessions are now stored in Postgres (new table `checkout_sessions`), so the submit always sees the cart the previous request wrote. The session written at submit is now saved before the response instead of after it.

### Changed

- The daily `maintenance.jobs` sweep deletes expired checkout sessions.
- Sessions created in KV before the upgrade are still read when no row exists, so buyers who are mid-checkout or on an upsell page during the deploy keep their cart. This fallback will be removed in a later release; KV sessions expire after an hour.

### Upgrading

- Run `db:push`. The diff must be only the new table `checkout_sessions` and its `expiresAt` index. Push before deploying: the new code reads and writes this table on every checkout request.

## 1.27.1

### Fixed

- **Assistant on phones.** On a page wider than the screen (for example **Overview**), the full-width assistant panel widened with it and scrolled sideways, cutting off its right side. The page behind the open panel is now locked on phones, the header buttons wrap, and the **Overview** funnels table scrolls inside its card.

## 1.27.0

### Added

- **Assistant memory.** Two kinds, both in **Settings → Agent → Memory** (`/settings/agent-memory`):
  - **Core memory**: short text read on every turn. One **store memory** shared by everyone (up to 3,000 characters, store-wide facts and rules only; text naming a funnel or page id is refused, and so is a store note that names one) and one **personal memory** per person (up to 1,500 characters, how they like to work), which only that person sees and edits under the user menu → **Assistant memory** (`/account/assistant`).
  - **Notes**: titled documents the assistant reads on demand. Each belongs to the store, a goal, a watch, a funnel or a page, and is visible only to people who can see that goal, watch, funnel or page. The prompt carries an index of up to 40 notes; notes of the task at hand come first, and goal reviews and investigating watches get their own notes' text up front.
- **The assistant keeps memory itself.** When asked to remember or forget something it saves it at once (no card) and says what it saved, at most 5 changes a turn. Changes to store memory and store notes, and notes on someone else's goal or watch, by people without **Settings: Agent** go to a **Suggested** list for someone with that permission to accept or dismiss. Every change has an author, a reason and a revision that can be restored. In the chat such a change shows as **Suggested: waiting for someone with Settings: Agent to accept it**, and a suggestion can no longer be accepted once the memory or note it would replace has changed since (it would undo that change; dismiss it and edit by hand).
- **Review after a quiet conversation.** 30 minutes after a conversation goes quiet, the assistant reviews only what the person typed (never tool results or its own answers) and updates memory under the same rules, at most 20 reviews a store a day (output the model gets wrong is logged and skipped), counted in `agent_usage.memoryRuns` and against the AI allowance.
- **Daily upkeep.** Once a day notes whose goal, watch, funnel or page was deleted are archived, notes naming something the audit log shows as deleted are marked stale, store notes unread for 90 days are archived, and notes archived for 180 days are deleted; this runs even without a model or AI allowance. With a model, a core memory over 80% full or edited 5 times since the last upkeep is rewritten shorter (kept only if shorter; a rejected rewrite is not retried until the memory is edited again) and store notes with the same title are merged, at most 20 model calls a day and only while the tick has time. Goal reviews read notes but never change memory: only a person's request or the review of their own messages does.
- **Built-in guides.** Eleven short guides on how the product works (funnels, pages and domains, checkout, upsells, A/B tests, analytics metrics, ads, watches and goals, orders, permissions), read by the assistant before answering how-to questions and shown read-only in the Memory page's **Guides** tab. Plugins can add their own with `agentGuides`.
- Scoped notes are also listed on their goal and watch in **Analytics → Watches**.

### Changed

- Goal reviews, assistant suggestions and memory upkeep now get 4 minutes from when the agent sweep starts (at most 13 minutes into the tick), instead of 4 minutes from the tick start. Earlier sweeps in a production tick can take several minutes, which left them no time at all.
- The `{ type: 'me' }` watch channel is described to the assistant as the person's own notification method (it still said email), and the Feishu channel is listed.
- `/agent` is reserved, so a plugin public route cannot claim it.

### Upgrading

- Run `db:push`. The diff must be only the new tables `agent_memory`, `agent_notes`, `agent_memory_revisions` and `agent_memory_suggestions`, and the columns `agent_conversations.memoryPassAt` and `agent_usage.memoryRuns`. None touches a large table.
- Conversations from the last 3 days are reviewed after the upgrade; older ones are not.

## 1.26.0

### Added

- **Personal notification method.** Each person sets where their own notifications go under the user menu → **Notifications** (`/account/notifications`): an email address, a Feishu (Lark) custom bot (optional signing secret) or a Slack incoming webhook, with **Send test** for the values in the form. Stored encrypted per user in `notifications.personal_channels`; hook addresses are shown back only by their last characters.
- **Feishu bot as a watch destination**, next to email, Slack and webhook (needs **Settings: Notifications**, like the others).

### Changed

- **Notifications never go to the sign-in email.** With single sign-on that address may not be a real inbox. A watch's `{ type: 'me' }` now means the owner's own notification method; the assistant refuses to save such a watch until the method is set and points the user to the page. Admin notices (watch paused, AI allowance used up) and owner notices (coverage warnings) also go to each person's method; people without one are skipped.

### Upgrading

- No schema change. Existing watches that notify **You** record a failed channel until their owner sets a method, so ask watch owners and admins to open **Notifications** in the user menu after upgrading.

### Fixed

- **Long assistant answers no longer stop without a word.** A turn now has 3 minutes instead of 60 seconds, and after about 2 minutes the assistant stops calling tools and answers from what it has fetched, saying what it could not finish, instead of being cut off mid-lookup. Goal reviews and investigating watches end the same way within their own limits.
- **Continue no longer starts over.** A turn cut off before its answer is passed to the next turn as the list of tools it already called, so the assistant carries on instead of repeating the same lookups.

## 1.25.0

### Changed

- **The assistant model is tested before it is saved.** Saving **Settings → Agent** makes one real tool call with the chosen model (or the model **Default text model** resolves to); a model that does not call the tool, or whose call fails, is refused with the reason and marked "(failed the tool check)". Results are kept per model configuration (provider, endpoint, model id) in `agent.tool_checks`. The chat, goal reviews and investigating watches use a model only if its last test passed; without a test, Anthropic and OpenAI-compatible models are presumed able as before.
- **Cloudflare Workers AI models can run the assistant** once they pass the test (for example `@cf/deepseek-ai/deepseek-v4.1-flash-1017`). They were refused as a whole before.

### Upgrading

- No schema change. On a deployment whose assistant model is on Workers AI, open **Settings → Agent** and click **Save** once to test it.

## 1.24.0

### Upgrading

- **Run `db:push` for agent goals.** The diff adds the tables `agent_goals` and `agent_suggestions` (with their indexes), the columns `agent_watches.goalId` (foreign key to `agent_goals`, set null on delete) and `agent_watches.managedBy` with an index, and `agent_actions.autoApplied`. Nothing else; no `--accept-data-loss`.

### Added

- **Goals.** The assistant can take on a goal stated once in chat ("look after my live landing pages"): it plans the watches and proposes them on one **Start goal** card (`create_goal`, 1 to 6 watches, saved in one transaction). Goal watches carry `goalId` and `managedBy = 'agent'`; `save_watch` accepts `goalId`; `list_goals` lists goals (the last review note only under the same rule as the Watches page). At most 20 active goals per store. Audit actions `goal.created`, `goal.deleted`, `goal.reviewed`, `goal.paused`, `goal.resumed`.
- **`get_watch` tool** (Agent: Watches, read-only): one watch with its full spec, owner, state and goal; Slack and webhook URLs keep only their origin and webhook secrets are hidden, each replaced by a marker `[redacted:N]` naming the channel. `update_watch` replaces the spec whole, so the assistant reads `get_watch` first; a channel copied unchanged keeps its own stored values, and any other redacted value is refused. A changed webhook secret counts as a new destination.
- **Direct changes under a policy.** For watches of its own goal the assistant applies `update_watch` and `pause_watch` without a card when the new spec keeps exactly the watch's current channels (adding or removing a destination needs a card), the goal is active and belongs to the user, and the watch is still the goal's; the rules are checked again just before applying. Applied changes are stored as done actions (`autoApplied`), recorded in the audit log with the assistant as actor, and shown as **Applied by the assistant** cards; at most 5 per answer. New watches, deletions, new destinations, person-created watches and other people's goals still need **Run**. A **Run** on a goal watch by someone other than the goal owner detaches it from the goal.
- **Goal reviews.** The `agent.watches` cron reviews a goal when one of its watches fails 3 runs in a row, is paused by the system, or the goal sends more than 10 alerts in a day (at most 4 such reviews per goal and day, and not within an hour of the last review), and otherwise once a day. The prompt carries each goal watch's spec with secrets redacted. A goal without watches finishes its review with the note "This goal has no watches." and no model call. A goal is paused when its owner no longer has Agent: Watches (`goal.paused`); the cron checks paused goals (up to 50 a tick, each at most hourly) and resumes them with a review due once the owner has it again (`goal.resumed`), within the limit of 20 active goals. A review is an agent turn with the owner's permissions: it applies allowed changes, leaves other changes as cards valid for 24 hours in the goal's conversation, and writes a short note there. One review per tick, started only with a minute of the tick left. Without a tool-capable model reviews are off and the watches keep running; tokens count against the AI allowance.
- **Uncovered pages suggestion.** Once a day the cron lists live pages that no collection watch over `list_live_pages` or `list_live_links` covers. A watch covers a page only when its owner can see the page's funnel (pages without a funnel only for owners who see every funnel) and its args do not narrow the list: `adOnly`, `minVisits` above 1, `days` under 3 or a `limit` below the number of live pages do not count. The assistant panel shows "N live pages have no guard." to people with Agent: Watches and Pages, counting only their visible funnels, with actions to add them to their goal, ask the assistant, or dismiss (`GET /api/agent/suggestions`, `POST /api/agent/suggestions/dismiss`).
- **Watches page.** Goal watches are grouped under their goal with the owner, review state and last note (the note only for the owner and people who can read every goal watch), **Open conversation** for the owner, and **Delete goal** for the owner or Settings: Agent (`DELETE /api/agent/goals/:id`, session only).

## 1.23.0

### Upgrading

- **Build one index first on large databases, then run `db:push`.** `CREATE INDEX CONCURRENTLY IF NOT EXISTS "Postback_tenantId_createdAt_idx" ON "Postback" ("tenantId", "createdAt");` avoids locking the postback table. Then `db:push` adds the table `storefront_not_found`, the column `agent_watches.foreachState` and that index (skipped when already present). Nothing else; no `--accept-data-loss`.

### Added

- **Page structure tools** (feature Pages, read-only; REST `GET /api/v1.1/live-pages`, `/page-links`, `/live-links`). `list_live_pages` lists published pages with sessions in the last 1 to 30 days with URL, funnel and step, next-step URL, visits, ad visits and last visit (up to 500 pages). `get_page_links` lists the outgoing links of one published page (`next_step`, `internal`, `external`, with their source), read from Puck props, HTML `<a href>` and `<form action>`, rich text and markdown links; links built by page scripts at runtime and plugin buttons that store only a link id are not visible, and at most 200 links are returned. `list_live_links` returns the links of every live page as one flat list for collection watches (up to 500, links of unchanged pages cached for 10 minutes). Callers limited to some funnels see only pages in those funnels.
- **`page.links_changed` audit action.** Publishing an already published page records the links it added and removed. The first publish of a page and slug or domain changes alone do not.
- **Missing-page counter.** Storefront 404s are counted per host, path and hour in `storefront_not_found` (paths normalised; scanner paths, file requests other than `.html` and agent probes not counted; ad hits and ad-platform crawler hits kept apart; at most 200 new non-ad paths per host and hour, the rest in a `(other)` row; kept 30 days). New tool `list_not_found_hits` (feature Analytics, REST `GET /api/v1.1/analytics/not-found`).
- **`get_postback_health` tool** (feature Marketing, REST `GET /api/v1.1/postbacks/health`): conversion postbacks per ad platform by status, failure rate and top errors.
- **Collection watches.** A scheduled watch may set `forEach { tool, args, key, limit }` to check every item of a list tool, with `$item.<field>` macros in observe args and the item readable as `item` in the rule. Alert state and reminders are per item, and items that leave the list stop alerting. Each run checks up to 50 items (20 for AI tiers), new items first and then a rotation in key order, 2 at a time within about 45 seconds. The owner gets one coverage warning when a full pass needs more than 4 runs or the list was truncated. No backtest; a draft tries the first 3 items. The Watches page shows the item count, items alerting and per-run item summaries. Stored in `agent_watches.foreachState`.

## 1.22.0

### Upgrading

- **Run `db:push` for event watches.** The diff adds `agent_watches.eventCursor`, the table `agent_watch_keys` (with its indexes) and `audit_log.recordedAt` with a default. Nothing else; no `--accept-data-loss`.

### Added

- **Event watches.** A watch can have `trigger.events` (actions or group wildcards such as `page.*`, optional `entityType` and `entityIds`, `timezone`) instead of a schedule; exactly one of the two is set. Each matching audit entry is judged on its own, with the entry readable as `event` in rules and as `$event` macros in observe args. The owner must hold the permission of every subscribed action, and entries about funnels the owner cannot see are skipped. Draft saves (`page.content_saved`) cannot trigger; use `page.published`.
- **Speed and limits.** Tier A watches with at most 2 observe steps run about 15 seconds after the change; others run within about 5 minutes through the `agent.watches` cron. A run handles up to 50 entries, and tiers B and C run at most 12 times an hour.
- **Per-entity alert state.** Alerts are tracked per changed entity in `agent_watch_keys`: an entity in cooldown is not notified again until the cooldown passes, and event watches send no recovery message. One notification per run lists up to 20 changes.
- **Event backtest.** Tier A event watches replay the matching audit entries of the last 30 days (up to 500) when their observe steps are date based or absent; the dry run tries the newest matching change.
- **Watches and alert pages.** The Watches page shows the trigger and per-run change counts; alert pages list the changes that alerted. Pausing and resuming an event watch restarts it from now.

## 1.21.0

### Added

- **`MetricsTable` accepts caller-supplied columns.** New optional `columns` prop, exported `adColumns`, and `MetricsRowData.extra` for plugin-defined numbers. Default columns are unchanged.

## 1.20.0

### Upgrading

- **Run `db:push` for the audit log.** New table `audit_log` (with its indexes). The diff must contain nothing else; no `--accept-data-loss`. A daily cron prunes entries older than 365 days.

### Added

- **Audit log** (feature `settings.audit`, Admin has it). Every change made in the admin, through REST, through MCP, by the assistant, by a watch, by the CLI or by a scheduled task is recorded with the actor and channel, the action, the entity, a summary and before and after values. Secret-looking fields and credentials inside URLs are redacted, repeated draft saves by the same actor within 10 minutes are merged, writes that go live directly are recorded as `page.published`, and mutating admin requests without a dedicated entry are recorded as `request` entries. Entries about pages, funnels and experiments are visible only to readers who can see the funnel. Entries about pages and funnels carry the affected pages as they were before the change with their sessions and ad-click sessions in the 3 days before.
- **`Settings → Audit log` page and CSV export.** Filters for range (24h, 7d, 30d, 365d or custom days), actor, action group, entity type and text; expandable details; **Export CSV** of the current filters (up to 10,000 rows).
- **History links** on the page editor, the funnel overview and the domain page, opening the log filtered to that entity.
- **`list_audit_log` tool** (MCP and REST `GET /api/v1.1/audit-log`, feature Settings: Audit log), read-only, up to 200 entries per call with a cursor.
- **Plugin `auditActions` and `runtime.recordAudit`.** A plugin declares its events in `auditActions` and records them as `plugin.<plugin name>.<event>`; undeclared events throw.

### Changed

- **Secret-name detection is broader.** Field names are split into words, so a secret word anywhere in the name (for example `clientSecret`, `refresh_token`, `webhook` URLs, `signing key`) counts. The assistant's confirmation cards use the same detection and now mask more fields.

## 1.19.0

### Upgrading

- **Run `db:push` for the checkout guard indexes.** The diff adds three indexes and nothing else; no `--accept-data-loss`: `orders ("tenantId", "customerEmail", "createdAt")`, a GIN index on `orders.attribution` (`jsonb_path_ops`) and `payment_intents ("tenantId", "createdAt")`. On large tables create them first so the push does not lock them (the names are Prisma's defaults, so `db:push` sees them as existing): `CREATE INDEX CONCURRENTLY IF NOT EXISTS "orders_tenantId_customerEmail_createdAt_idx" ON orders ("tenantId", "customerEmail", "createdAt");`, `CREATE INDEX CONCURRENTLY IF NOT EXISTS "orders_attribution_idx" ON orders USING GIN (attribution jsonb_path_ops);` and `CREATE INDEX CONCURRENTLY IF NOT EXISTS "payment_intents_tenantId_createdAt_idx" ON payment_intents ("tenantId", "createdAt");`.

### Added

- **`checkoutGuard` plugin hook.** `checkoutGuard(input, runtime)` can refuse a purchase. It runs when a payment intent is created for any payment method (stage `submit`; skipped for one-click upsells and when an existing `REQUIRES_PAYMENT` intent is reused) and for PayPal Express after the buyer approves, before capture or deferral, with the real payer email (stage `approve`); a denial there cancels the intent. Return `{ allow: false, code, message?, previousSaleRef? }` to deny. Guards run in registration order, the first denial wins, and a guard that throws is logged and skipped. The email is trimmed and lowercased, and is null for phone-only buyers and the PayPal Express placeholder. Core turns `previousSaleRef` into a thank-you URL for that order (its funnel thank-you page on the current host, else the order's storefront host, else its default mount; none when not found).
- **Checkout denial modal.** A denied submit returns 409 `{ error, message, previousOrderUrl }`. For the code `ORDER_LIMIT_REACHED` the checkout opens a modal with **Close** and, when `previousOrderUrl` is a valid `http` or `https` URL, **View my order**; with no message from the guard it shows translated default copy, a custom message is shown as written. Any other denial code shows its message in the normal payment error area. A PayPal Express denial after approval opens the same modal, and `POST /api/shop/payment/paypal` returns `message` and `previousOrderUrl` on that failure.
- **Buyer reads for plugins.** `runtime.read.ordersByBuyer({ email, visitorId, since })` (newest first, at most 500, every status), `runtime.read.pendingIntentsByBuyer({ email, visitorId, since })` (`PROCESSING` or `AUTHORIZED` intents with no order yet, at most 100), `runtime.read.paymentMethods()` and `runtime.read.domains()`.
- **`getPayerEmail(providerIntentId)`** is an optional method on payment providers; PayPal implements it, which is how the approve stage gets the payer email.

### Fixed

- **No PayPal capture after a denial.** Approving a PayPal order whose intent is already canceled or failed now returns `intent_canceled` / `intent_failed` without calling PayPal, and the checkout drops its cached PayPal order after an approve-stage limit denial so the next click starts a new sale. With no previous order to link, the limit modal's default text no longer mentions one.

## 1.18.0

### Upgrading

- **Run `db:push` for watch AI runs.** New column `agent_usage.watchLlmRuns` (integer, default 0). The diff must contain nothing else; no `--accept-data-loss`.
- **Optional: Browser Rendering for `render_page`.** On Cloudflare Workers, uncomment `[browser]` with `binding = "BROWSER"` in `wrangler.toml.template`. Without the binding, the Browser Rendering API key from `Settings → Integrations` (or `CF_BROWSER_RENDERING_ACCOUNT_ID` / `CF_BROWSER_RENDERING_API_TOKEN`) is used, on Workers and Node. With neither, the tool is not offered.

### Added

- **AI watches.** A watch's judge now has three tiers: A (the existing fixed rule, 5 minutes minimum interval), B (an AI yes/no question over the observed data, at least 1 hour apart, up to 500 characters) and C (an AI investigation with the read-only tools, at least 6 hours apart, up to 1,000 characters). The assistant picks the lowest tier that fits. B and C have no backtest, use the model from `Settings → Agent`, and show the AI's one-sentence reason in alerts. Without a model they fail like any other error; when the daily allowance is used up they are skipped and admins get one email per day.
- **Alert explanations.** `notify.explain` adds a short AI explanation (read-only tools, at most 600 characters, links removed) to alerts and reminders; it is sent without it when the allowance is used up.
- **`agentBudget` policy hook.** Platforms can set a daily token allowance for platform-provided models, a watch limit and a minimum watch interval. `Settings → Agent` shows the allowance and the usage now counts watch AI runs.
- **`probe_url` and `render_page` tools** (MCP and REST `POST /api/v1.1/probes/url` and `/probes/render`, feature Pages). `probe_url` walks redirects on the store's own domains hop by hop with optional `expect` checks and returns numeric `status` (0 when there was no response) and `failedChecks`, so tier A watches can alert on them. `render_page` loads a page in a headless browser and reports console errors and failed requests; it needs the `BROWSER` binding or a Browser Rendering API key.
- **`render_page` through the Browser Rendering API.** When there is no `BROWSER` binding, `render_page` uses the Browser Rendering API key configured in `Settings → Integrations` (token permission Browser Rendering - Edit). It returns the final URL, status and title with a `note`; console errors and failed requests need the binding. `Settings → Agent` shows which backend is active. Tool availability (`isAvailable`) may now be async.
- **Signed storefront probes.** Probe requests carry an HMAC signature over host, path and side. The storefront treats a valid one as a probe: no analytics, no ad postbacks, no attribution, no A/B assignment. An invalid signature is an ordinary visit. `Settings → Agent` has **Rotate probe key**. The Cloaking plugin sends probes to the requested side and logs them with reason `probe`.

## 1.17.0

### Upgrading

- **Run `db:push` for the admin agent.** New tables `agent_conversations`, `agent_messages`, `agent_actions`, `agent_usage`, `agent_watches` and `agent_watch_runs` (with their indexes, including a unique index on `agent_conversations (tenantId, userId, alertRunId)`). The diff must contain nothing else; no `--accept-data-loss`. New cron `agent.watches` (every 5 minutes) comes from the cron catalog, so Workers deployments regenerate `wrangler.toml` on build.

### Added

- **Assistant panel on every dashboard page** (feature `agent`, Admin has it; open with the top bar button or Cmd/Ctrl+J). It answers with live data through the same tools as MCP, acting as the signed-in user with that user's permissions and funnel visibility, keeps the conversation across page navigation, knows the funnel or order on screen, and keeps a private history per user. Bounds: 12 steps and 60 s per answer, 20 questions per person per minute. `Settings → Agent` (feature `settings.agent`) picks the model (`agent.model`, a text model from `Settings → LLM`; policy hook `agentModel` can supply a platform model) and shows token usage.
- **Changes with confirmation.** The assistant can propose writes through the MCP write tools; each one is a card (before and after table where the tool has a `preview`, otherwise the arguments; deletes marked **Run (deletes)**) that runs only on **Run**, rechecking the user's current permissions. Cards expire after 1 hour, one per answer, and a new message cancels a waiting card.
- **Watches** (feature `agent.watches`, Admin has it). "Watch X and notify me" in chat compiles to a validated rule (cron schedule, read-only tool reads with `$today` date macros, a JSON rule, a minimum sample and a cooldown), shown with a 30-day backtest on a **Save watch** card. The `agent.watches` cron evaluates due watches without any model call, as the watch owner, and sends alerts, reminders after the cooldown, recoveries and a notice after 3 consecutive errors to the owner's email, notification pairings, or email, Slack and webhook destinations (those need `settings.notifications`). A watch pauses when its owner loses access; admins get one email. **Analytics → Watches** (`/agent/watches`) lists, pauses, resumes and deletes watches; alert links (`/agent/alerts/<runId>`) open a private conversation about the alert. Run history is kept 30 days.
- **Monitoring MCP tools:** `query_metric` (Page data metrics for a range, host, funnel and tags), `get_ad_spend`, `get_payment_health`, `list_dispatches` and `get_system_health`, also used by the assistant and watches.
- **Plugin agent tools.** Plugins can contribute `agentTools` (name, description, zod input, `requiredFeature`, optional `writeAccess` and `preview`); they are offered to the assistant and to MCP under `<plugin>_<name>`.
- **Agent access settings** (shipped in an earlier build without a version bump): MCP and REST switches and operator instructions under `Settings → API Keys`, applied to MCP, REST and the assistant.

### Changed

- Write tool failures that the user can act on (`PAGE_LOCKED`, tag validation, slug conflicts) keep their message in the assistant instead of a generic error; MCP and the assistant share the same mapping.

## 1.16.0

### Upgrading

- **Run `db:push` for page lock.** New nullable columns `pages.lockedAt` and `pages.lockedById` (metadata-only) and a new table `user_totp`. The diff must contain nothing else; no `--accept-data-loss`.

### Added

- **Page lock.** A person with the new `pages.lock` permission (Admin has it) can lock a page from the Pages list or the editor toolbar with one click. Every write to a locked page fails with `PAGE_LOCKED` (HTTP 423 on admin and REST routes, the same message in the MCP error): content, settings, slug, publish, delete, assets, domain attach and detach, its own funnel step (replace, remove, slug change), deleting a funnel that contains it and deleting a domain it is attached to. The check sits in the repositories, so MCP, REST v1.1, admin routes and the editor's AI chat are all covered. The editor opens a locked page as a read-only card with Preview and Unlock. Copies of a locked page start unlocked.
- **Unlocking needs a 6-digit code** from an authenticator app (TOTP, RFC 6238), set up per person under the user menu's **Security** page (`/account/security`). Only a code from an authenticator set up before the page was locked can unlock it, and replacing an authenticator needs a code from the old one, so an agent driving a signed-in browser cannot set up its own. Lock, unlock and setup are session-only routes; API keys get 403 and there is no MCP tool for them.
- **`list_pages` / `get_page` return `locked` and `lockedAt`.** The admin `GET /api/page` and `GET /api/page/:pageId` do too.
- **CLI recovery:** `npx autonnel totp:reset --email <email>` removes a user's authenticator (lost phone); `npx autonnel pages:unlock --page <id>` or `--all` clears locks without a code.

## 1.14.0

### Added

- **Analytics → Page data** (`/analytics/pages`, feature `analytics`). One row per storefront host, expandable to its funnels, with LP1, LP2 and RP CTR, Checkout and PC CTR, Prod Sel, Uclick (expandable per payment method), Order, Paid (per method), pay success rate (Paid / Uclick, per method), Upsell ATO (per upsell step) and Revenue in the reporting currency. Hovering Order or Paid shows the buyer-address countries. Order counts visitors who started a sale (a payment intent), Paid counts captured sales, upsells come from the sale's upsell lines, so all of these include history. "Click ID & non-DC only" works as on Overview and is on by default.
- **`MetricsTable`** (`autonnel/components/analytics/metrics-table/MetricsTable`) with the column model in `.../metrics-table/columns` and the counters in `autonnel/lib/analytics/funnel-metrics`, so plugins can render the same table with their own rows (`mode: 'ad'` adds ad platform, seam, AOV, CPA and ROAS columns).
- **Plugin read port: payment intents and event details.** New `paymentIntents({ after, limit })` (paged by `updatedAt`) and `paymentIntentsByVisitors(visitorIds)` return one row per checkout attempt from its snapshot: visitor, funnel, host, provider, PayPal flow, status, `capturedAt`, buyer country and the 1-based upsell steps on the sale. Buyer contact details are not included. Activity events gain `paymentMethod` (on `payment_button_click`) and `buyerPicked` (on `add_to_cart`); raw metadata stays private.
- **PayPal flow is recorded.** `payment_button_click` events from PayPal buttons keep which button was used (`flow`: `express`, `form` or `card`), and the sale's checkout snapshot stores it as `paymentFlow`. Methods are keyed `paypal_express`, `paypal_form`, `paypal_card`, or the provider slug (`autonnel/lib/analytics/payment-methods`). Earlier PayPal clicks and sales stay `paypal`.

### Changed

- **One date range control for Analytics.** Overview, Page data, Interest and Marketing → Ad spend render the same Quick range / From / To / Timezone fields from `autonnel/components/analytics/RangeFields` (`RangeFormFields` for GET-form pages, the default export for pages that load data client-side), instead of a copy of the markup and preset script per page. Plugins use it for the same look; Ad Journey does.

## 1.13.0

### Upgrading

- **Run `db:push` for the visitor ASN.** New nullable column `user_activity_events.asn`. The table is large: add the column by hand first with `ALTER TABLE user_activity_events ADD COLUMN IF NOT EXISTS asn INTEGER;` (metadata-only), then `db:push` (only this column, no `--accept-data-loss`), then deploy.

### Added

- **Visitor ASN on activity events.** New `user_activity_events` rows record the autonomous system of the visitor's IP from the Workers runtime (`request.cf.asn`), and the plugin read port returns it as `asn`. There is no header fallback, so Node deployments and events before the upgrade have null. Plugins use it to tell platform crawlers and cloud traffic from people; the list of such networks is exported from `autonnel/lib/analytics/crawler-asn` (`CRAWLER_ASNS`, `isCrawlerAsn`), and `autonnel/lib/geo/request-asn` reads a request's ASN.

### Changed

- **"Click ID only" is now "Click ID & non-DC only"** on Analytics Overview, Interest and the funnel Analytics tab, still ticked by default. A click-id landing from an ad platform's crawler or a cloud host no longer counts: Meta re-opens every ad link from its own data centers with a fresh `fbclid` and runs the page's JS. Events before this version have no ASN and are judged on the click id alone.
- **Analytics → Currency is titled "Currency rate for Analytics".** The menu label stays "Currency".
- **Analytics → Ads moved to Marketing → Ad spend** (`/marketing/ads`; the old URL redirects with its query). It shows only platform-reported spend, so it now sits with the ad accounts. The page and its endpoints (`POST /api/ads/sync`, `GET /api/ads/sync/status`, `POST /api/ads/creatives/:id/assign`) require the `marketing` feature instead of `analytics` (the sync endpoints still also accept `settings.ads`); give `marketing` to roles that used the old tab.
- **Analytics is a sidebar submenu** (Overview, Interest, plugin items, Currency) instead of a tab bar on each page, like Orders and Payment. Filters are no longer carried from one Analytics page to the next. Plugins keep using `analytics.tabs.append`; their page should pass `activeNav="analytics.<item id>"` and stop importing `autonnel/components/analytics/AnalyticsTabs.astro`, which is removed. Currency needs only `settings.currency`, no longer `analytics` as well.

## 1.12.0

### Upgrading

- **Run `db:push` for ad spend breakdowns.** New tables `ad_hourly_metrics` (spend, impressions and clicks per ad per UTC hour) and `ad_daily_country_metrics` (per ad per account-local day per country), plus nullable columns `user_activity_events.country` and `ad_sync_runs.breakdownError`. `user_activity_events` is large: add its column by hand first with `ALTER TABLE user_activity_events ADD COLUMN IF NOT EXISTS country TEXT;` (metadata-only), then `db:push` (only new tables and columns, no `--accept-data-loss`), then deploy, then run `npx autonnel ads:backfill-breakdowns` once so existing Meta and TikTok connections get hourly and country history (default 90 days, `--days` up to 400; idempotent). The command fetches 7-day chunks newest first, leaves the most recent 3 days to the hourly sync, and refuses to start while the `ads.insights` lock is held in the cache it can reach.

### Added

- **Hourly and per-country ad spend.** The `ads.insights` sync (and Refresh now) fetches Meta and TikTok spend per hour and per country for its 3-day window (`ZZ` when the platform does not know the country), and `ads:backfill-breakdowns` fills older history in 7-day chunks, each all or nothing on its own. The 30-day backfill of a newly connected or rediscovered account is daily only; its breakdowns arrive with the next hourly sync. Breakdowns are best-effort: a failure, page cap or dropped row deletes that breakdown's rows for the connection and window instead of writing a partial set, the run stays `OK`, and the error is kept in `ad_sync_runs.breakdownError`. `ad_daily_metrics` and its readers are unchanged. Google Ads has no breakdowns.
- **Visitor country on activity events.** New `user_activity_events` rows record the visitor's country from Cloudflare (`request.cf.country`, else `cf-ipcountry` when `cf-ray` is present; unknown values are stored as null), and the plugin read port returns it. Events before the upgrade have no country; Node deployments without Cloudflare headers record null.
- **Plugin read port: spend on any timezone and by country.** `adMetrics({ from, to, tz })` re-cuts spend into days in `tz` from hourly rows for every connection whose hourly rows cover each account day with spend in the range; other connections keep their account days and are listed in `fallbackAccounts`. Every row now carries `dayZone`, the timezone its `date` is a day in; without `tz` the output is otherwise unchanged. New `adMetricsByHour({ from, to, tz })` (covered connections' spend per ad per hour of day in `tz`) and `adCountryMetrics({ from, to })` (country rows on account days). Unknown time zones throw; a zone the runtime accepts but Postgres does not know returns every connection on account days (all listed in `fallbackAccounts`, `adMetricsByHour` returns no rows). Coverage is checked on account days from the day before `from` to the day after `to`, since a viewer day can reach them. All three return at most 50000 rows with `truncated`.

### Changed

- **Storefront market detection treats Cloudflare's `XX` (unknown country) as unknown.** `/api/shop/products` used to pass `XX` on as a country; it now falls back to the `Accept-Language` region and then `US`, like a missing header.

## 1.11.0

### Upgrading

- **Currency settings moved to Analytics → Currency** (`/analytics/currency`, same `settings.currency` permission). `/settings/currency` redirects there and the Settings menu no longer lists it. The API moved from `/api/settings/currency` to `/api/analytics/currency`; update scripts that call the old path.
- **Maintenance mode is per domain and now actually blocks traffic** (run `db:push`: three `Domain.maintenance*` columns). Settings → Maintenance is gone; each domain has a Maintenance tab (permission `settings.maintenance`) that answers 503 on that domain's storefront pages and funnel steps, with an optional bypass password whose cookie only opens that host. APIs, webhooks and assets stay reachable. The tenant-wide `maintenance.config` is no longer read (it was never enforced) and is not migrated; `PATCH /api/settings/maintenance` is replaced by `PATCH /api/settings/domains/:id/maintenance`.
- **A domain's noindex now overrides the site-wide switch instead of only adding to it** (run `db:push`: `Domain.noindex` becomes nullable). A domain without its own value follows the site-wide switch, shown faded on its Branding tab; an explicit on or off wins. `npx autonnel pages:backfill-domains` turns every stored `false` into "follow the site-wide switch" once per tenant (marker `domains.noindex_inherit_done`), so run it after `db:push` and before deploying, or domains would stay indexed while the site-wide switch is on. The `update_domain` MCP tool and `PATCH /api/v1.1/domains/:domain` accept `noindex: null` to clear a domain's value.
- **Breaking: payment accounts replace the tenant-wide payment configuration** (version 1.8.0; plugins now require `>=1.8.0`). Run `db push`, then `npx autonnel payments:migrate-accounts` (turns the old payment config into accounts, backfills the account on existing payments, binds no domain, idempotent), then bind an account on every domain (Pages → Domains → a domain → Payment) before traffic resumes: an unbound domain cannot check out (the intent API returns 409 `no payment account bound to this domain`) and there is no fallback. PayPal accounts require a Client ID (no environment fallback any more). Plugin API: `runtime.paymentConfig(slug)` is replaced by `runtime.paymentAccounts(slug)`, and registrations can declare `bindingFields` (see `PLUGIN.md`).
- **Breaking: REST read endpoints now return the MCP tool output.** Every MCP tool is a REST endpoint running the same handler, and `GET /api/v1.1/tools` lists them with method, path and JSON Schema. `GET /api/v1.1/funnels`, `/funnels/:funnelId`, `/pages`, `/pages/:pageId`, `/products`, `/analytics` and `POST /orders/:orderId/deliver` changed shape: no `funnel` / `page` wrapper, `id` instead of `funnelId` / `pageId`, paginated lists, `GET /pages` includes drafts (use `status=PUBLISHED`), page detail has `draftData` / `publishedData` instead of `document` / `html`, products take `search` instead of `q`, analytics returns `{ stats, query }`, and delivering an order that cannot be delivered returns `409` (unknown order `404`).
- **Settings → API Keys has a ready-to-paste agent prompt**, and every deployment serves the `self-hosted-funnel-launch` skill at `/SKILL.md` (synced from autonnel-skills by `build:package`).

- **Breaking: email sending is configured per domain** (run `db:push`: new `Domain.emailTransport` column). Settings → Email Provider, `/api/settings/email`, `/api/settings/email/test` and `/api/settings/store-name` are removed; each domain's page (Pages → Domains → a domain → Email & branding) sets its sender, reply-to and provider (Cloudflare Email or Resend, with Send test) via `/api/settings/domains/:id/email`. A domain without its own provider keeps using the existing `email.config`, so nothing stops sending on upgrade. There is no default store name any more: a domain without a store name is named after its host, and the setup wizard no longer asks for a site name.
- **Breaking: custom code belongs to domains.** Settings → Custom Code and `/api/settings/custom-code` are removed; each domain's **Custom code** (Pages → Domains) holds its own scripts, served only on that domain, via `/api/settings/domains/:id/scripts`. Managing them needs the Domains permission (the Custom Code permission is gone). `npx autonnel pages:backfill-domains` also copies every existing script onto every existing domain, so storefronts keep their scripts.
- **Breaking: pages are served only on the domains they are attached to.** Unregistered hosts and the admin host's `/storefront/` no longer serve pages (a coming-soon page is shown); there is no fallback. Run `npx autonnel pages:backfill-domains` once after `db:push` and before deploying the new build: it attaches every existing page to every existing domain (once per tenant; a tenant with no domain gets its pages attached when it adds its first domain). Without it every storefront page stops being served.
- **Rerun `npx autonnel pages:backfill-domains` after this update, before deploying** (it is idempotent). Besides pages and custom code it now: moves roles' old Branding and Custom Code permissions onto the Domains permission; moves the old global logo onto the primary domain; and records the checkout domain on older orders from their entry URL, so the orders domain filter covers them.
- **Adding a domain only inherits the pre-domain pages, custom code and logo when it is the first domain.** Later domains start empty (they are new brands).
- **Run `npx autonnel pages:backfill-domains` again after upgrading.** It gives every page that has domains exactly one default domain (marker `pages.default_domain_backfill_done`) and repairs pages missing a default on every run.
- **Default static subdomain is now `static`.** When neither the domain nor Settings → Storage sets a static subdomain, upload URLs use `static.<root domain>` instead of a relative `/key` URL. The root domain is the registrable domain from the public suffix list (`shop.example.co.uk` uses `static.example.co.uk`); IP addresses, `localhost`, unknown TLDs and hosts on platform subdomains such as `*.workers.dev` or `*.pages.dev` keep relative URLs. A bare label (`cdn`) follows the same rule. Make sure that host serves your bucket, or set the static domain. Static domain values must be a DNS label, a hostname or an `https://` URL; `http://` is rejected.

### Added

- **Funnel list filters by domain.** `/funnels` filters by landing page domain (`?lp=`) and checkout domain (`?checkout=`) next to the search box, and shows an empty state when nothing matches. The pages list filters by funnel (`?funnel=`, or `none` for pages outside any funnel).
- **Two-step page create.** Create Page picks a template first, then asks for the page details; the domain multi-select is more compact and gets a search box once there are more than six domains.
- **External conversions from plugins** (version 1.10.0; run `db:push`: new `external_conversions` table). `runtime.recordExternalConversion` stores a sale made outside autonnel (for example on an affiliate network) against a visitor, funnel and page, idempotent per `(source, externalId)`, and can send it to the funnel's bound ad destinations once it is approved, with a caller-chosen event id for pixel deduplication. Sales are never sent for pages outside a funnel or funnels without an ad binding. The read port adds `externalConversions`, `externalConversionsByVisitors`, `postbacksByEventIds` and `attributionClickIds`; `recordActivityEvent` accepts `outbound_click` and `plugin:<name>:` kinds.
- **Public plugin routes.** `PluginRoute.public` serves a plugin route on storefront hosts (static prefix, dynamic segments only after it, reserved top-level segments and cross-plugin overlaps rejected at startup). `PluginFetchInit.method` accepts `PUT`.
- **Puck components and fields know their page.** Renders, previews and the editor pass `metadata: { pageId }`, readable as `props.puck.metadata.pageId` or `useGetPuck()().metadata.pageId`.
- **Plugins can register their own permissions.** `AutonnelPlugin.features` declares lower.dotted ids (for example `cloaking` and `cloaking.edit`). They appear as their own group in Settings → Permissions, the Admin role always has them, other roles get them only when granted, and `apiGuard({ feature })`, `userHasFeature` and `MenuItem.feature` accept them. Ids that collide with a core feature or another plugin's are rejected at startup. Grants left on a role after the plugin is removed are ignored. The core `marketing.edit` permission is removed (it only existed for the cloaking plugin, which now uses `cloaking` / `cloaking.edit`); roles that relied on `marketing` for cloaking must be granted the new permissions.
- **PayPal accounts detect their environment on save.** Creating a PayPal account, or saving it with new credentials or settings, requests a token from both the live and the sandbox API and stores `mode` from whichever accepts the Client ID and Secret; the Mode field is read-only for PayPal. Credentials that neither accepts are rejected with 400 (502 when PayPal is unreachable), so a sandbox app saved as live no longer fails only at checkout with `invalid_client`. A Client Secret is now required. Accounts created by `payments:migrate-accounts` keep their old mode until saved again.
- **Payment accounts bound to domains.** **Payment** (`/payment`) lists accounts grouped by provider; **Add account** creates one (`/payment/accounts/new?provider=`), and `/payment/accounts/<id>` edits credentials (secrets masked), activates or deactivates it, lists bound domains and deletes it (blocked while bound or used by payments). `/payment/<provider>` redirects to `/payment`. Each domain's **Payment** tab binds one account per provider plus the provider's binding fields (PhotonPay: Site ID); the domains list shows a `No payment account` badge. Checkout offers only the providers bound to the visited domain, admin preview shows the default domain's methods with checkout disabled, and a payment keeps the account and binding settings it was created with, so returns, webhooks, reconcile, upsells and refunds survive rebinding. Deactivating an account skips an in-progress upsell chain to the thank-you page. Webhook URLs are unchanged (`/api/shop/payment/webhook/<slug>`). `get_domain_settings` includes `payment` bindings; new MCP tool `set_domain_payment_account` and `PUT /api/v1.1/domains/:domain/payment` (accounts cannot be created through the API).
- **A page per domain.** `/pages/domains/:id` has Pages, Email & branding, Storage and Custom code tabs; the Domains list keeps add, set primary, delete and the site-wide noindex switch.
- **Default domain per page and per-domain storage.** Every page with domains has one default domain (the current one, else the primary domain, else the earliest attached; re-picked when it is detached or deleted). Uploads made for a page (editor uploads, media fields, AI generation from the editor, AI panel uploads, page import) go to the default domain's storage and use its static base. URLs are not rewritten per host, and changing the default does not move existing assets; migrate them manually. Each domain row has a **Storage** button (Domains permission): a static subdomain override (bare label, full host or URL) and **Use separate storage for this domain** with its own S3 fields, verified by an upload-then-fetch before saving; secrets are masked. `PUT /api/settings/domains/:id/storage`. Page REST/MCP accept `defaultDomainId`, and the page DTO has `domains[].isDefault`. AI generation with a `pageId` now requires the Pages permission.
- **Pages belong to domains.** `/pages` has Pages and Domains tabs; **Settings → Domains** now redirects to `/pages?tab=domains`. Page create and the page Settings panel have a domain multi-select (create defaults to the primary domain; a page with no domain shows "No domain" and is not served). Slugs are unique per domain. REST: `GET /api/page/domains`, `POST /api/page/domains/:domainId/attach|detach` with `{ pageIds }`; the page DTO has `domains`. REST/MCP page creation without `domainIds` attaches the primary domain.
- **Cross-domain funnels.** The landing page may live on a different domain than the checkout (`anid` is carried only to your own domains). UPSELL, THANKYOU and ERROR pages must be attached to every domain of every CHECKOUT page in the funnel, and A/B variant pages to every domain of the entry page.
- No recall email is sent when the checkout page has no domain.
- **Per-domain scope for brand-sensitive settings** (run `db:push`: new `GlobalScript.domainId`, `Domain.noindex` and `Domain.timeZone` columns).
  - Ad conversions: a funnel bound to ad accounts on its Marketing tab now reports purchases only to those accounts' destinations; unbound funnels still report to every mapped destination. Meta CAPI events carry `event_source_url` (the checkout domain).
  - Search indexing: each domain has its own "Discourage search engines" switch; the site-wide switch still covers every domain.
  - Payments: PayPal orders show the sale domain's store name (`brand_name`); Stripe card payments get it as `statement_descriptor_suffix` (Latin only, up to 10 characters, omitted when unusable) and `metadata[brand]`.
  - Emails use the sale domain's time zone when set, and a configured unsubscribe base URL is moved onto the sending brand's domain.
  - Interest analytics depth links open each page on its own domain and slug instead of the primary domain.
- **Brand safety on the Domains tab.** A host matching `ADMIN_DOMAIN` can no longer be bound as a storefront domain. The primary domain cannot be removed while other domains exist. Deleting a domain asks you to type its host and lists what goes offline; making a domain primary explains what moves. Pasting `https://shop.com/` is accepted as `shop.com`, and an invalid host returns 400 instead of 500. A domain without its own From email now signs mail with its own store name and reply-to on the shared address. An unbound host is named after itself instead of showing the primary brand, and page previews use the page's own domain. A domain's `/` never falls back to a checkout, upsell, thank-you or error page.
- **Orders show their brand.** Orders list, order detail, CSV export (which now honors the active filters), the email log and MCP/REST `list_orders` show the checkout domain; the orders list, export and `list_orders` filter by `domain`.
- **The Domains permission is labelled "Domains & brands"**, appears as Settings → Domains & brands for roles without the Pages permission, and the onboarding checklist starts with "Bind a domain". `/settings/branding` and `/settings/custom-code` redirect to the Domains tab.
- **`autonnel/domains` export.** `repairPageDefaultDomains(tenantId)` re-picks page defaults and drops storefront caches; call it after deleting a `Domain` row outside the core domain service (overlays with their own domain routes).

### Fixed

- The PayPal card form brand strip uses the official PayPal logo.
- Media library uploads (`/api/media/upload`, `/api/media/upload-base64`) now honour the storage `keyPrefix`, like other uploads; their URLs leave the prefix out, as site uploads do.
- `/api/page/:pageId/upload-asset` and `/api/media/upload|upload-base64|generate` return 403 (401 when signed out) instead of 500 when a permission is missing.
- Pages created with several domains and no primary among them default to the first domain given.

## 1.7.0

### Upgrading

- **Run `db:push` (or the Docker `schema` service).** New tables `AdCreative`, `AdDailyMetric`, `AdSyncRun` and `PageEngagement`, plus new nullable columns on users, payment intents and ad account connections.
- **Node / Docker installs now run scheduled tasks.** See "Scheduled tasks run on Node" below.
- **`@autonnel/plugin-ads` is retired.** Ad-platform OAuth and ad data are built in; remove the plugin from your plugin list.

### Added

- **Ad spend sync and funnel reconciliation.** Connect Meta, Google Ads or TikTok under Settings → Ads (your own OAuth app, or the hosted relay for Meta and Google Ads). Spend, impressions, link clicks, checkouts and conversions are pulled hourly per ad, attributed to a funnel by the ad's landing-page path, and compared with on-site visitors, checkouts, orders and revenue at `/analytics/ads` and in each funnel's analytics. Ads whose URL matches no funnel or several funnels can be assigned by hand. Bing is not covered.
- **Custom events.** `data-autonnel-event="name"` on any clickable element, or `window.autonnel?.track(name, metadata)`, records an event that shows under its funnel step in Analytics.
- **Interest panel** at `/analytics/interest`: visitors per page grouped by scroll depth and time on page, with deep links to each depth.
- **Ad parameters survive every link.** All outbound links, GET forms and common `data-url`-style attributes on customer pages carry the current URL's query parameters, including cross-origin links and script-driven redirects, so click IDs are not lost between pages.
- **Checkout preselection** with `?variant=<id>[,<id>]` on checkout pages.
- **Page language and currency** settings for checkout pages; prices and coupons follow the page currency.
- **Discourage search engines** toggle under Settings → Domains (`robots.txt`, `X-Robots-Tag` and a robots meta tag).
- **Admin sessions that expire** send the user back to the login page instead of showing a bare error.

- **Payment gateways from plugins.** `paymentProviders` is now a working extension point (`PluginPaymentProvider`: a settings/UI `registration` plus `create(config, runtime)` returning a `PaymentProviderPort`). Plugin gateways appear on `/payment`, in the checkout payment form as a pay button, and can redirect the buyer to a hosted payment page. New routes `GET /api/shop/payment/return/:provider` and `POST /api/shop/payment/webhook/:provider` finish hosted-page payments; the return redirect, the provider notification and the 10-minute reconcile cron share one completion path that publishes `payment.captured` exactly once. Gateways that implement `chargeOffSession` get one-click upsells through a new provider-agnostic `PaymentIntent.vaultRef`. Settings forms gain a `textarea` field type and `secret` flag. See PLUGIN.md.

- **Cloudflare Workers AI models.** Settings → LLM → Cloudflare Workers AI, for text (including the page-builder and analyst agents) and image models. Transport is chosen per model row: the Worker's `AI` binding (no credentials, the deploying account only; the `[ai]` block in `wrangler.toml.template` is commented out because it makes `wrangler dev` require Cloudflare credentials), or the REST API with an account-scoped base URL and an API token, which works on Node and for any Cloudflare account. Image models are text-to-image only; FLUX models that reject `width`/`height` are retried without them. There are no Workers AI video models.

- **Cloudflare Email provider.** Settings → Email Provider → Cloudflare Email sends through the Workers `send_email` binding (`EMAIL`, now declared in `wrangler.toml.template`) or, on Node, through the Cloudflare REST API with an account ID and API token. There are no delivery webhooks, so bounces do not reach the suppression list. On Workers the SMTP option is hidden and rejected by the API, since Workers cannot open SMTP connections.

- **Plugins can react to paid orders.** New `AutonnelPlugin` members: `onConversion` (fired on payment capture and on each Stripe upsell charge, with the buyer's visited URLs for click-id lookup), `jobHandlers` (plugin jobs on the core Job queue with retry and backoff) and `settingsPanels` (a core-rendered configured-card form at `/settings/plugins/<id>` with a delivery log). See PLUGIN.md.
- **Scheduled tasks run on Node.** The production Node server now runs the same 5-minute tick as the Workers cron trigger (recall emails, fulfillment sync, postback retries, the job queue, ad insights, cleanup), started by the first request. It is on unless `NODE_ENV` is `development` or `test` (the rule that already makes the secrets mandatory); `AUTONNEL_SCHEDULER=off|on` overrides. **Behaviour change for Docker / Node installs:** these tasks never ran there before, so anything already enabled starts acting after the upgrade. With several replicas, share `REDIS_URL` or leave the scheduler on for one replica only.
- **Plugin crons.** `crons: [{ name, intervalMs, run }]` run as isolated, locked, interval-gated sweeps once per 5-minute tick: on Workers only on the `*/5` invocation (so a minute matching several triggers still runs each once), on Node from the in-process scheduler, and on demand via `POST /api/cron/plugins`.
- **Plugins work in the production server.** The build-time plugin registry never reached the server bundle, so plugin hooks, panels, jobs and crons were live only in `astro dev`. The new `pluginsModule` integration option (a module exporting `createPlugins()`) makes the server re-register the same list at startup, on Node and on Workers (both the request and the `scheduled` path).
- **`autonnel/node` build preset** (`defineAutonnelNodeConfig`) for overlay deployments on Node: bundles the core's dependencies so the deployment only needs `sharp` and its own `@prisma/client`.
- **Plugin tables.** A plugin's `schemaExtension` (new models / enums only, each with `tenantId`, no references to core models) is validated at registration and merged into a multi-file schema by the new `autonnel schema:compose` command; `runtime.model(name)` gives the plugin a tenant-scoped delegate of its own models only.
- **Plugin runtime cache and payment config.** `runtime.cache` is a plugin and tenant scoped key-value cache (Workers KV on Cloudflare, Redis or memory on Node); `runtime.paymentConfig(slug)` returns the decrypted config of a payment provider the plugin registered, so crons and jobs can call the gateway outside a payment request. See PLUGIN.md.
- **`autonnel/cloudflare` build preset** for overlay deployments: the workerd build fixes live in one place (`src/integration/cloudflare-base.ts`) instead of being copied into each deployment's Astro config.

### Fixed

- **One-click upsells failed on the upsell page.** The checkout orchestrator also runs on upsell pages and, when the URL carried `?variant=`, opened a new checkout session whose cookie replaced the one that paid the first order, so `/api/shop/upsell` answered 403. Upsell pages no longer sync a cart or open a session.
- **Upsell button reported "Missing order information" for buyers who arrived without `?anid`.** It only read the tracking id from the URL; it now falls back to the server-resolved id and the `anid` cookie, the same chain as the behavior tracker.
- **Deferred work threw "Illegal invocation" on Workers.** `waitUntil` was called detached from the execution context, so any job enqueue that drains in the background (for example the merged commerce push after an upsell) failed until the sweep cron picked it up.
- **Paid checkouts were not suppressed from recall emails.** The suppression upsert left `tenantId` out of its compound key and was rejected on every `payment.captured`.
- **A provider error on a hosted-payment return showed a 500.** The return and upsell-return routes now keep the buyer on the waiting page while retrying, then send them back to checkout; the reconcile cron still settles the payment.
- **Refund rows recorded every refund as Stripe.** The reserved refund transaction now takes its provider from the parent payment intent.
- **Reconcile could starve on abandoned payments.** Pending intents are polled oldest first, and intents left in `PROCESSING` for 24 hours are canceled.
- **AI chat agents used the model row's display name as the model ID.** The page-builder, GrapesJS and analyst agents sent `name` instead of `modelId`, and picked the Anthropic protocol only when the base URL contained `/anthropic`, so an `anthropic-messages` row pointing at `https://api.anthropic.com` was called as an OpenAI endpoint.
- **Settings → LLM "+ Add Image Model" / "+ Add Video Model" opened the drawer as a text model.** The model was then saved under Text Models; the drawer now starts with the type and default provider of the table it was opened from.
- **Email provider edits keep the stored secret.** Saving the form with the password / API key left blank (as the placeholder says) overwrote the stored secret with an empty string.

- **New funnels could not be checked out.** Funnel snapshots are now published on every step edit, and republished on demand when a checkout finds none.
- **Page clone (Import from URL) broke some sites.** Rehosted assets drop their SRI hashes, relative CSS `url()`s are made absolute, and server-rendered pages are cloned from the raw HTML.
- **GrapesJS component reset dropped `#id` style rules.**
- **The storefront bundle loaded the Puck editor runtime**, which also failed on Workers.

## 1.6.0

### Added

- **MCP server at `POST /api/mcp`.** Streamable HTTP, stateless, authenticated with the same API keys as the REST API. 20 tools covering funnels, funnel steps, pages, page templates, the product catalog, orders and reporting; 13 of them share their zod schema and handler with a `/api/v1.1/` endpoint, so the two surfaces cannot drift. Write tools require a key with `writeAccess`.
- **Write endpoints under `/api/v1.1/`** for funnels, funnel pages, pages and media, gated by `writeAccess` through a single `requireWriteAccess` check.
- **Live visitor badges in the funnel activity feed.** Truncated visitor id, a stable colour per visitor and dwell formatting, shared by the server-rendered rows and the SSE rows so both render identically.
- **Docker images are published to Docker Hub** (`autonnel/autonnel`) alongside GHCR, from the same multi-arch build.

### Fixed

- **Conversion postbacks are retried on Cloudflare deployments.** The retry sweep only ran from the `/api/cron/postbacks` HTTP endpoint, so a Workers deployment with no external scheduler never retried a failed postback. The scheduled handler now drives it.
- **Cron sweeps no longer write to KV on every tick.** The interval gate ran *inside* the distributed lock, so each job paid a KV write plus a delete on every 5-minute tick even when the interval then skipped it — a job declaring 30 minutes burned roughly 288 write/delete pairs a day to do nothing. The gate now runs before the lock, with the authoritative re-check kept under it.
- **Cached reads collapse concurrent misses.** On Cloudflare KV a read is served from a ~60s edge cache, so an expired key keeps reading as absent long after the refresh is written, and every request in that window re-ran the loader and rewrote the same value. Read-through caching is now single-flight per key (`cacheGetOrSet`), used by the API-key and RBAC lookups on the per-request auth paths.
- **Database connections no longer exhaust the Hyperdrive pool.** Concurrent Prisma queries are serialized and dashboard fan-out is bounded.
- **Outbound fetches work on workerd again.** IP pinning has no equivalent on Cloudflare Workers — there is no `node:http` and `fetch` cannot be pointed at an address — so pinning is skipped there instead of failing closed. Node keeps DNS validation plus pinning.
- **A rejected outbound URL now says which URL was rejected** instead of surfacing as a generic MCP failure.
- **Revoked API keys no longer appear in the key list.** Revocation is a soft delete; those rows are kept for auth lookups but are no longer listed as live keys.
- **Media upload fails with 412 when storage was never configured**, instead of letting blank S3 credentials reach the PUT and reading as a generic upload fault.

### Documentation

- README restructured around the two install paths: the Docker image for running the product, a source checkout for modifying Autonnel or deploying to Cloudflare Workers.

## 1.5.0

### BREAKING CHANGES

- **`domains.host` is now globally unique.** Two tenants can no longer claim the same host. `npm run db:push` cannot create the constraint while duplicates exist, so de-duplicate the `domains` table before upgrading.
- **Forwarding headers are no longer trusted by default.** Per-IP rate limiting read `x-forwarded-for` / `x-real-ip` unconditionally, so on a directly reachable deployment a client could rotate the header and get a fresh bucket per request. The source IP now comes only from what the new `TRUSTED_PROXY` env allows: `cloudflare` trusts `cf-connecting-ip`, `forwarded` trusts `x-forwarded-for`, `none` attributes nothing. Unset means trust `cf-connecting-ip` on Cloudflare Workers and nothing on other runtimes. **If you run behind your own reverse proxy, set `TRUSTED_PROXY="forwarded"`**, otherwise all traffic collapses into one shared rate-limit bucket.

### Security

Remediation of a 28-finding audit.

- **Authorization:** API keys are capped by their creator's permissions, every `/api/v1.1/` route enforces its feature grant, draft page preview requires PAGES, and invitation roles come from the invite token instead of the request body.
- **Checkout ownership:** the signed checkout session must own the sale before an upsell charge, a Stripe confirm, or buyer PII on the thank-you page. Knowing an order id was previously enough.
- **SSRF:** outbound fetches pin the connection to the address that passed validation, closing DNS rebinding between check and connect; runtimes that can neither resolve nor pin now refuse the request instead of proceeding.
- **Credential replay:** a stored LLM API key is only ever replayed to the provider, model and base URL it was stored with, so a caller cannot point the connection test at their own endpoint to read a masked key back out.
- **Tenant isolation:** RBAC cache keys and background job execution are tenant-scoped.
- **Input bounds:** the activity beacon and catalog fan-out have explicit caps, and the maintenance unlock is throttled before it reaches bcrypt.
- **Atomicity:** coupon usage increments conditionally, outbox events are claimed by lease.
- **Hygiene:** CSV export neutralizes formula injection, `/api/health` no longer returns exception detail, OAuth state is signed and single-use, and postbacks honour the recorded consent decision.

### Added

- **`CHECKOUT_COOKIE_SECRET`** (optional) signs storefront checkout cookies with a key separate from the admin session key, and falls back to `AUTH_SESSION_SECRET` when unset.
- Checkout API requests are validated at the adapter boundary.
- A versioned codec for the live cached catalog store, so a payload written by an older release is discarded rather than misread.

### Fixed

- **Fulfillment sync no longer polls dead orders forever.** An order the commerce backend never resolves (deleted upstream, or carrying a ref from a previous provider) stayed PAID and was re-polled on every tick, costing one upstream API call each time. The sweep now only considers orders created within the last 30 days.

### Documentation

- README rewritten with demo GIFs.
- `TRUSTED_PROXY` and `CHECKOUT_COOKIE_SECRET` documented in `.env.example`.

## 1.4.0

### BREAKING CHANGES

- **Funnel redirect URL changed:** `/go/{funnelId}/{slug}` is now `/n/{funnelId}/{slug}`. Any landing-page CTAs hard-coded with the old prefix in custom HTML need to be re-pointed. The funnel validator surfaces broken links in the funnel admin page.
- **DB field renamed:** `FunnelPage.goSlug` -> `FunnelPage.stepSlug` (column `go_slug` -> `step_slug`). External API responses and request bodies now use `stepSlug`. Run `npm run db:push` after upgrade to apply the column rename.
- **Service exports renamed:** `getFunnelGoUrlForPage` -> `getFunnelStepUrlForPage`, `getFunnelGoUrlForPageInFunnel` -> `getFunnelStepUrlForPageInFunnel`. Return keys `goUrl` -> `stepUrl`, `currentGoSlug` -> `currentStepSlug`.

### Added

- **`docker-compose.yml`**: one command brings up Postgres, applies the schema and starts Autonnel on port 4321. No Node toolchain, no external database, no S3 bucket, no email provider needed to boot. This is now the recommended way to run Autonnel.

### Fixed

- **The published container image could not start.** `react` and `react-dom` were declared as devDependencies, so the production image (built with `pnpm install --prod`) shipped without them and the server crashed at boot with `Cannot find package 'react'`. Both are now runtime dependencies. Images built before this release are affected.

### Documentation

- README rewritten around running Autonnel as an application, with the Docker path first.
- Removed references to the `autonnel-cli` npm package, which was never published, and to the `autonnel-deploy-example` repository, which does not exist. Scaffolding is `npm create autonnel@latest`, which clones this repository; the docs now describe what it actually does instead of an interactive wizard that does not exist.
- Docker examples now use image tags that exist (`:latest`, `:1.3.0`, `:1.3`, `:1`) instead of `:0.1.0`.
- Documented how to apply schema changes in a Docker deployment, and how to run the CLI (`admin:create`, `password:reset`) inside a container.

### Tests

- `tests/unit/cli/create.test.ts` still tested `detectPackageManager` and `buildCreateCommand`, two functions that were removed when the scaffolder was reduced to a shallow clone. Every release build failed on them, which is why `v1.3.1` and `v1.3` never produced a container image. The suite now covers what `runCreate` actually does.

### CI

- The `latest` tag is now published on tag builds. Previously `latest` was gated on `is_default_branch`, which is false during a tag push, so `latest` never moved past the first image that was pushed.
