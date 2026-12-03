---
title: Upsells
summary: How post-purchase upsell pages work, how accepted upsells are charged and recorded, and how to set them up and measure them.
---

An upsell is a page of type upsell placed after checkout in a funnel. After the first payment succeeds, the buyer sees the funnel's upsell pages one by one, in their stored order, and then the thank-you page.

## Setting one up

1. Create a page of type upsell (`create_page`; an upsell template from `list_templates` is the easiest start). Put the offer product on it with `list_products`.
2. The accept button is the AddToOrderButton component; read a template with `get_template` for its exact props instead of guessing.
3. Add the page to the funnel after the checkout step (`add_funnel_page`, or `funnelId` and `stepSlug` on `create_page`). Several upsells run in stored order.
4. Attach the upsell page to every domain of the funnel's checkout pages, or the change is rejected.
5. Publish it.

Upsell pages have no currency of their own: they are priced in the currency of the checkout session that was already paid.

## What happens on accept and decline

- Accept charges the payment method the buyer already used, without asking for details again (one click). Stripe charges the saved card as a separate charge; PayPal adds the upsell to the same approved PayPal order and captures once when the buyer leaves the upsell chain. Plugin providers support one click only if they can charge a saved method; otherwise they may send the buyer to pay again or not support upsells at all.
- The accepted product is added as a line to the same order, and its captured total grows. Analytics record which upsell step it was.
- Decline moves to the next upsell, or to the thank-you page after the last one.
- The order sent to the commerce backend is held until the upsell chain ends, so the backend gets one merged order. If the buyer leaves in the middle, background jobs capture what was accepted (PayPal) or push the held order (Stripe) after a cutoff, so the main sale is never lost.
- If the payment account is deactivated during the chain, the buyer skips to the thank-you page.

## Measuring upsells

- Analytics → Page data has Upsell ATO: paid sales that took at least one upsell, expandable to Upsell 1, Upsell 2 and so on. `query_metric` returns the same counts per funnel.
- The order page shows upsell lines; `list_orders` returns order totals including accepted upsells.
- Upsell revenue is part of Revenue (captured total of paid orders); there is no separate upsell revenue column in core.

## Traps

- Check with `get_funnel` that the funnel still has its thank-you step: it is where buyers land after the last upsell, and a step whose page was deleted is broken.
- A/B tests run only on the entry page, never on upsell steps. To compare two upsell offers, use two funnels behind a funnel-arm experiment.
- An upsell page that is not attached to the domain the buyer checked out on cannot be served there.
