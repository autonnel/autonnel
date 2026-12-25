---
title: Analytics metrics
summary: Exact meaning of LP1, LP2, Checkout, Prod Sel, Uclick, Order, Paid, Pay success, Revenue, AOV, CPA, ROAS, the click id filter and timezones.
---

Core analytics live in Analytics → Overview (`/analytics`), Page data (`/analytics/pages`), Interest (`/analytics/interest`) and each funnel's Analytics tab (`/funnel/<id>/analytics`). `query_metric` returns the Page data numbers per site (host) and funnel. `get_stats` gives per-step unique users for one funnel. Never compare these counts with pageviews from another tool: they are unique visitors.

## Stages (per funnel, per site)

- **LP1**: unique visitors who viewed the funnel's first landing page. Landing pages are the leading run of custom-type pages in the stored step list. If the stored list does not start with a landing page, LP1 counts visitors who viewed any page of the funnel.
- **LP2**: unique visitors of the last landing page, only for funnels with two or more leading landing pages. RP CTR (lp2Ctr) is LP2 / LP1 over those funnels.
- **Checkout**: unique visitors who opened a checkout page. PC CTR (checkoutCtr) is Checkout / LP2 for two-page funnels, else Checkout / LP1. It can exceed 100% (direct links, returning visitors).
- **Prod Sel**: visitors who picked a product or package themselves on checkout; the page's preselection does not count.
- **Uclick**: visitors who clicked a payment button. Uclick Rate is Uclick / Checkout. Page data can split it per payment method.
- **Order**: unique visitors who started a sale (a payment was created on submit), paid or not. orderRate in `query_metric` is Order / Checkout.
- **Paid**: captured sales, counted per sale, not per visitor. payRate in `query_metric` is Paid / Order.
- **Pay success** (Page data): Paid / Uclick, also per method. Above 100% is shown, not capped, and worth investigating. Marketing → Ad spend has a different Pay success: checkouts with an authorized or captured payment out of checkouts that started one.
- **Upsell ATO**: paid sales that took at least one upsell, with a count per upsell step.
- **Revenue**: captured total of the funnel's orders in paid, shipped, delivered, partially refunded or refunded status (refunds are not subtracted), converted to the reporting currency set in Analytics → Currency at each order's daily rate. Amounts with no rate are left out and the result is flagged (currencyIssue in `query_metric`). `query_metric` returns money in minor units: 5000 is 50.00.
- **AOV**: Revenue / Paid (aov in `query_metric`). Not a Page data column.
- **CPA**: Spend / Paid. **ROAS**: Revenue / Spend. Core pages do not show an onsite CPA; Marketing → Ad spend and the funnel's Ad Performance panel show ROAS as platform-reported revenue / spend. To compute onsite CPA or ROAS, take spend from `get_ad_spend` and Paid or Revenue from `query_metric` for the same funnel, dates and currency, and say how you computed it. Never add amounts across currencies.

A sale is counted in the funnel and host recorded at checkout. Sites are the host the visitor actually loaded, so a funnel served on two domains appears under both.

## When a step is empty or low

Call `diagnose_funnel` with the funnel's id or exact name and the day in question. It shows who reached each page, who clicked a button there, when clicks stopped, and whether visits were recorded under another funnel. In Ad Journey, LP2 shows "-" both for a funnel with one landing page and for a two-page funnel where no ad visit was counted on the second page, so "-" on a two-page funnel means zero, not missing data.

## Click ID & non-DC only

Ticked by default on Overview, Page data, Interest and the funnel Analytics tab (URL parameter clid=0 turns it off), and clickIdOnly defaults to true in `query_metric`. A visitor counts only if, inside the date range, they viewed a page of that funnel with an ad click id (fbclid, gclid, gbraid, wbraid, ttclid, msclkid) from a network people browse through. Visits from ad platform crawlers and cloud data centers are excluded; events recorded before version 1.13.0 have no network data and are judged on the click id alone. The filter applies to every stage, including orders and revenue, so it lines onsite steps up with the platform's link clicks. Turn it off (clickIdOnly false) to include organic, direct, test and returning visitors; always state which you used.

## Timezones and dates

- Dates are calendar days in a timezone: the one the person picks, else the site timezone from Settings → Localization. Tools take YYYY-MM-DD dates and a timezone, at most 92 days.
- Visitors are unique over the whole range, so per-day numbers do not add up to the range total.
- Today is partial; prefer yesterday or rates for comparisons.
- Ad spend is stored per ad account reporting day in the account's own timezone (see `guide:ads-and-attribution`), so a range in the site timezone can differ from the platform's numbers.
- Tags narrow any of these reports to matching funnels: `Key:value`, `Key:` for funnels without that key, or a bare value under any key. Several values of one key are alternatives; different keys must all match. People limited to some funnels only ever see those funnels.
