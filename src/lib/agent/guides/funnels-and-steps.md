---
title: Funnels and steps
summary: How a funnel's steps work, how visitors move through them, and how to build or change a funnel with the funnel tools.
---

A funnel is a name, an optional description, tags, and an ordered list of steps. A step is only `{ stepSlug, pageId }`: there is no stored step type, order field or step id. The step's role comes from the referenced page's type.

## Page types and roles

| Page type | Role | How many |
|---|---|---|
| custom | Landing page | 0 or more |
| checkout | Checkout | exactly 1 needed to take orders |
| upsell | Post-purchase offer | 0 or more |
| thankyou | After payment | 1 |
| error | After a failed payment | 1 |

A page's type is fixed at creation. Visitors move in workflow order, whatever the stored order: landing pages (in stored order), then checkout, then upsells (in stored order), then thank-you. The error page is reached only when payment fails. The "next step" a funnel CTA link points to is computed this way.

## Stored order still matters

`create_funnel` adds the thank-you and error steps first (creating those pages from templates if none exist), so pages you add later come after them in the stored list. Things that read the raw stored order:

- `get_funnel` returns `entryStepSlug` as the first stored step, which can be the thank-you page. To find the real entry, take the first landing page, else the checkout page.
- A/B funnel arms redirect to the target funnel's first stored step.
- Analytics treat only a leading run of landing pages as LP1/LP2 (see `guide:analytics-metrics`).

## Building a funnel

1. A funnel needs at least one domain to exist (`create_funnel` fails otherwise).
2. `create_funnel` with a name (and tags if asked).
3. Create or pick pages. `create_page` can take `funnelId` and `stepSlug` to add the new page as a step in the same call; otherwise use `add_funnel_page`.
4. Add the checkout page, then upsell pages, in the order buyers should see them.
5. Publish every page (`update_page` with publish). Unpublished pages are not served.
6. Make landing page CTAs use the Funnel CTA link type (or a link to `/n/<funnelId>/<stepSlug>`), so they follow the funnel.

Step slugs must be unique within the funnel. `set_funnel_step_slug` changes a step's URL, so live ads or links pointing at the old `/n/` URL break. Steps are identified by their page: `replace_funnel_page` swaps the page and keeps slug and position; `remove_funnel_page` removes the step but never deletes the page. `delete_funnel` keeps all pages.

## Sharing and domains

- One page can be a step in many funnels; a shared checkout page is common. Editing it affects every funnel that uses it.
- Upsell, thank-you and error pages must be attached to every domain of the funnel's checkout pages, or the write is rejected.
- A checkout page that is in no funnel still takes orders (they go to the oldest published thank-you page on that domain) but those orders are not attributed to any funnel.
- Step changes are versioned for checkout: a shopper already in checkout keeps the step list from when the session began.

## Where things live

- Funnel list with tag, LP domain and checkout domain filters: `/funnels`.
- Funnel tabs: Overview `/funnel/<id>`, Pages, Analytics, Marketing (ad account binding), Experiment (A/B), Custom Code (funnel scripts), Settings (name, description, tags).
- Tags: free text, trimmed, case-insensitive, at most 20 per funnel and 32 characters each. `update_funnel` replaces the whole list. Tags filter `/funnels`, Page data and `query_metric`.
- Locked pages: a step whose page is locked cannot be replaced, removed or re-slugged (PAGE_LOCKED). Tell the user; do not retry.
- No funnel versioning or undo. Use `list_audit_log` to see who changed a funnel and how.
