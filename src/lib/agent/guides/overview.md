---
title: How autonnel fits together
summary: Map of the main concepts (funnels, pages, domains, orders, payments, analytics, ads, watches, memory) and which guide to read next.
---

autonnel is a funnel builder: it serves landing, checkout, upsell and thank-you pages on the store's own domains, takes payments, and hands paid orders to a headless ecommerce backend. Use this map to pick the right guide before answering a how-to question.

## Concepts

- **Funnel**: an ordered list of steps that moves a visitor from landing pages through checkout and upsells to a thank-you page. Admin: Funnels → Funnels (`/funnels`), one funnel at `/funnel/<id>` with tabs Overview, Pages, Analytics, Marketing, Experiment, Custom Code, Settings. Read `guide:funnels-and-steps`.
- **Step**: a pair of a step slug and a page. Its role (landing, checkout, upsell, thank-you, error) comes from the page's own type, not from the step. Step URL: `/n/<funnelId>/<stepSlug>`.
- **Page**: a Puck (component) or HTML page with a draft and a published version. A page is served only on the domains it is attached to. Admin: Funnels → Pages (`/pages`), editor at `/page/<id>`. Read `guide:pages-and-domains`.
- **Domain**: a bound host that is also a brand (store name, logo, sender, payment accounts, custom code, files). Admin: `/pages?tab=domains`, one domain at `/pages/domains/<id>`.
- **Product**: products and variants are not stored in autonnel; they come from the connected backend (Shopify, WooCommerce or Picocart) set in Settings → Headless Ecommerce. Search them with `list_products`.
- **Payment account**: one set of provider credentials (Stripe, PayPal, or a provider added by a plugin) created under Payment (`/payment`) and bound per domain. Read `guide:checkout-and-payments`.
- **Order**: created when a payment is captured, then pushed to the backend, which drives shipping and delivery. Read `guide:orders-and-fulfillment`.
- **Upsell**: a post-purchase offer page after checkout; accepting charges the saved payment method and adds a line to the same order. Read `guide:upsells`.
- **A/B test**: an experiment on a funnel's entry page that splits new visitors between arms. Admin only, no tools. Read `guide:ab-tests`.
- **Analytics**: unique-visitor funnel counts (LP1, Checkout, Uclick, Order, Paid, Revenue) in Analytics → Page data and through `query_metric`. Read `guide:analytics-metrics`.
- **Ads**: ad accounts connected in Marketing and Settings → Ads, server-side conversion postbacks, ad spend and its attribution to funnels. Read `guide:ads-and-attribution`.
- **Watches and goals**: saved checks that read data on a schedule or on a change and notify people; a goal is a set of watches the assistant maintains. Read `guide:watches-and-goals`.
- **Memory and notes**: store memory and personal memory are short texts in your instructions; notes are longer documents scoped to the store, a funnel, a page, a goal or a watch, read with `read_note`. Built-in guides are read the same way with ids starting `guide:`.
- **Permissions**: every tool is gated by a feature key, and some people only see some funnels. Read `guide:permissions`.
- **Plugins**: a deployment can add payment providers, admin pages, settings panels and tools through plugins. Plugin tools have their own descriptions and plugins may add their own guides to the index; do not assume a plugin feature exists unless a tool, guide or page shows it.

## Working rules

- Read before you write: `get_funnel` before step changes, `get_page` before editing a page, `get_watch` before `update_watch`.
- Every write you propose shows a card and runs only when the person clicks Run (except memory, notes and adjustments to your own goal's watches).
- A locked page refuses every write with PAGE_LOCKED. Only a person can unlock it in the admin; never try to work around it.
- Dates in tools default to the site timezone (Settings → Localization). Say which range, timezone and filters you used.
