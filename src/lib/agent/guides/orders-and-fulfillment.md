---
title: Orders and fulfillment
summary: Order states and who changes them, how orders reach the ecommerce backend, emails, tags, refunds, and which tool answers which order question.
---

## Lifecycle

An order is created when a payment is captured, so a new order starts as PAID. Autonnel's job ends there: shipping and delivery are owned by the headless ecommerce backend (Shopify, WooCommerce or Picocart, set in Settings → Headless Ecommerce).

| State | Set by |
|---|---|
| PENDING | Exists in the model for unpaid orders; checkouts that never paid normally stay as payment intents, not orders |
| PAID | Payment captured |
| SHIPPED | Fulfillment sync finds a tracking number on the backend order |
| DELIVERED | Backend reports delivery, or `deliver_order` |
| PARTIALLY_REFUNDED, REFUNDED | Refunds, by cumulative amount against the captured total |

Transitions only move forward. A refund state blocks further fulfillment changes. `deliver_order` marks a paid or shipped order DELIVERED and sends the delivery email; it fails for pending, already delivered or refunded orders. Use it only when the person's own logistics data is ahead of the backend.

## Handoff and fulfillment sync

After capture, the order is pushed to the backend by a background job (held until an upsell chain ends, so the backend gets one merged order). The backend's order number appears once the sync learns it. The fulfillment sync polls the backend every few minutes and moves orders to SHIPPED and DELIVERED, queuing the shipped and delivered emails. Without a connected backend, orders stay PAID. Failing handoff or sync jobs show in `get_system_health`.

## Emails

Order emails (receipt, shipped, delivered, refunded) are sent per brand: from the domain the checkout was submitted on, with that domain's sender and provider (see `guide:pages-and-domains`). `list_dispatches` lists outgoing emails and webhooks with status and last error (recipients masked); Orders → Emails (`/orders/emails`, `orders.emails`) shows the rendered content and can resend. A domain whose From address is not verified with its provider fails every send.

## Tools for order questions

- `list_orders`: search by status, order number or email, created date range, domain (the storefront host of the checkout) and tags. Amounts are converted from minor units assuming two decimals. It has no funnel filter; for per-funnel counts and revenue use `query_metric`.
- `set_order_tags`: replaces an order's tags under the default key (send the full list); values under other keys are kept and are edited on the order page. At most 20 tags, 32 characters each, no commas; a tag that matches an existing one ignoring case reuses its spelling. Tags are manual labels; nothing tags orders automatically.
- `get_payment_health`: payment intents per provider, including failed and stuck ones, for "are payments failing".
- `sync_orders`: an incremental export for external systems (it reports shipped and delivered orders as PAID); do not use it to answer questions.
- `get_postback_health`: whether purchase conversions reached the ad platforms.

## Admin

- Orders list `/orders` (filters: dates, number, status, domain, currency, payment method, traffic source, country, tags; Export CSV follows the filters). Bulk tagging works on the ticked rows of the current page.
- Order page `/orders/<id>`: customer and address, first visited URL (with click ids and UTM values; the source of truth for attribution), checkout URL, visited pages, transactions, refunds, tags, and plugin-provided metadata rows.
- Refunds: on the order page, needs `orders.refund`, full or partial, always through the provider that took the payment. There is no refund tool; explain the steps instead.
- Payment → Transactions (`/transactions`) lists every charge and refund across providers.
