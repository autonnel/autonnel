---
title: Ads and attribution
summary: How ad accounts connect, how conversions are posted back, how ad spend is synced and tied to funnels, and how visitors are attributed.
---

## Two ways to connect an ad account

- **Token mode** (Facebook, TikTok, Bing): Marketing → + Connect platform with a pixel id and access token (Bing: UET tag id and its token). It only sends conversion postbacks; it brings no spend.
- **OAuth mode** (Facebook, Google Ads, TikTok): Settings → Ads (`settings.ads`). It discovers every ad account the authorization can reach and syncs ad-level spend, impressions, clicks and platform conversions every hour, with a 30-day backfill on first connect. Accounts created or shared later are picked up by the hourly sync. Google Ads postbacks need OAuth mode. Bing has no spend reporting.

Admin: Marketing (`/marketing`, `marketing` permission) lists accounts, postbacks and funnel bindings; an account page is `/marketing/<id>`; Marketing → Ad spend (`/marketing/ads`) reconciles platform numbers with onsite numbers.

## Conversion postbacks

- The funnel's Marketing tab binds ad accounts: at most one per platform per funnel. A funnel with bindings reports only to them; a funnel with none reports a store sale to the Meta pixel of the clicked ad, and to every account that maps Purchase when that pixel is unknown or not connected, so in a multi-brand store unbound funnels can still leak sales into other brands' pixels. Page view, checkout view and payment start events of an unbound funnel go only to the platform the visitor clicked from, and for Meta only to the pixel of the clicked ad; visitors without a Meta click send nothing to Meta. Affiliate conversions are the exception: on an unbound funnel they go only to the Meta pixel that the clicked ad's ad set optimizes for, if that pixel is connected.
- Events: Purchase (on capture, on by default), and opt-in PageView, CheckoutView, InitiatePayment. Each account's Conversion Event Mappings card decides what is sent and under which name; once saved, only saved rows are sent.
- Postbacks run server-side from queued jobs. HTTP 5xx and 429 are retried with backoff up to six attempts; other errors, or the sixth failure, end as dead. Statuses: PENDING, DISPATCHING, ACKNOWLEDGED, FAILED, DEAD, SUPPRESSED (not sent by consent or rules).
- Meta checks the received event count before acknowledging a postback. Receipt does not establish ad attribution. Storefront payments and purchases can include item details and purchases use the sale reference as order ID. Advanced matching adds browser data and hashed customer details when permitted. A refusal suppresses the Meta event. Never share raw buyer data or cookie values when troubleshooting.
- Check delivery with `get_postback_health` (per platform, failure rate, top errors). The order list also shows each order's postback state.

## Ad spend and funnel attribution

- Spend is stored per ad per day in the ad account's own reporting timezone. Facebook and TikTok also sync hourly and per-country breakdowns, which lets Marketing → Ad spend re-cut spend to another timezone (badge "spend re-cut"); Google does not.
- Each ad is attributed to the funnel most of its visitors landed on, using the ad id in landing URLs over the last 90 days. With no visitors yet, the platform's destination URL is matched against page slugs; ambiguous or unmatched ads wait in an assignment list on Marketing → Ad spend for a person to assign. Manual assignments are never overwritten.
- `get_ad_spend` returns spend, impressions, link clicks and platform conversions and revenue per funnel and ad account, grouped by currency, next to onsite orders. `sync_ad_spend` and `sync_ad_objects` are incremental exports for external systems, and `sync_tag_values` exports the tag value (for example the project) of every campaign and funnel; prefer `get_ad_spend` for questions.
- An ad whose account is not connected by OAuth has no spend at all. "Ads running but no spend" usually means the account is not connected in Settings → Ads.

## Ad links and visitor identity

- Copy ad link (funnel list and funnel header) copies the entry URL with platform macros: utm source and campaign plus campaign id, adset id and ad id parameters. It needs the entry page attached to a domain. These parameters travel through every funnel step.
- Each visitor gets an anid cookie (visitor id) that follows them across your own domains. Click ids (fbclid, gclid, gbraid, wbraid, ttclid, msclkid) and UTM values are recorded on page events and orders. The order page shows the first visited URL, which is the source of truth for an order's ad attribution.
- Meta and cloud data centers re-open ad links; those visits are excluded when the Click ID & non-DC only filter is on (see `guide:analytics-metrics`).
- `list_not_found_hits` shows ad traffic landing on missing pages, including crawler hits, which still means a live ad points at a dead URL.

## Comparing platform and onsite numbers

Expect differences: attribution windows, ad blockers, crawler clicks, timezone of the ad account, unassigned ads, and orders without click ids. Marketing → Ad spend and the funnel's Ad Performance panel show both sides as reported and never adjust either. When answering, give both numbers, the timezone basis and the likely cause.
