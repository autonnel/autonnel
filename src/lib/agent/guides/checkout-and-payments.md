---
title: Checkout and payments
summary: How a checkout session becomes a payment and an order, how payment accounts bind to domains, and how to diagnose failing payments.
---

## From checkout to order

1. A visitor opens a checkout page. A checkout session starts, priced in the page currency (root.props.currency; empty means the store default). Upsell pages reuse the paid session.
2. Products come from the connected backend (Settings → Headless Ecommerce: Shopify, WooCommerce or Picocart). Use `list_products` to find variants for checkout and upsell components. A link into checkout can preselect products with `?variant=<id>,<id>` (at most 10, quantity 1 each); a visible product selector on the page wins.
3. The buyer fills contact and address and clicks a payment button. Submitting creates a payment intent for the provider. This is the "Order" stage in analytics, paid or not.
4. The provider confirms capture (from the browser return, a webhook or a background status query). A captured intent creates the order (status PAID) and queues postbacks, emails and the push to the backend.
5. The buyer goes to the next step: upsells if any, else the thank-you page. A failed payment shows the error page.

Prices are always reloaded from the backend and the cart is priced again when the payment is created, so URL parameters cannot change prices. A variant with no price in the page currency is unavailable on that page.

## Payment accounts

- An account holds one provider's credentials. Create accounts and manage secrets in the Payment menu (`/payment`, `/payment/accounts/<id>`). A payment plugin may expose tools for specific non-secret fields. Check its guide and tool descriptions for availability and replacement rules.
- Core providers are Stripe and PayPal; plugins can add more. Each provider has its own description in the account form and its own checkout button.
- Each domain binds at most one account per provider on its Payment tab, on the account's page (`/payment/accounts/<id>`), or with `set_domain_payment_account`. Checkout offers only the providers bound to the visited domain. A domain with nothing bound cannot check out (409), and there is no fallback to another domain's account.
- A payment remembers the account it was created with; returns, webhooks, upsells and refunds keep using it even after rebinding. Deactivating an account stops new charges.
- Changing bindings needs `settings.payment`; with only `settings.domains` the Payment tab is read-only.

## Diagnosing payment problems

- `get_payment_health`: intents per provider with created, captured, failed, canceled, processing, success rate, and stuck intents (processing over 10 minutes). Error messages are not stored on intents.
- `get_domain_settings`: is an account bound on the domain the buyer used, and is it active?
- `get_system_health`: failed background jobs and overdue cron jobs (reconcile and capture jobs run there).
- `list_orders` with the domain filter: did paid orders arrive on that domain?
- Payment → Transactions (`/transactions`) lists every charge and refund; the order page shows the transactions of one order.

Common causes: no account bound on a new domain; an inactive account; a page currency the backend does not sell; the gateway rejecting the currency (payment methods are not filtered by currency); webhooks not configured at the provider.

## Related settings

- Coupons: Settings → Coupons (`settings.coupon`), percentage or fixed amount, applied at checkout.
- Recall: Settings → Recall sends recovery emails to buyers who submitted checkout but did not pay. It needs a sending provider on the checkout's domain and is off until enabled.
- Refunds are made in the admin on the order page (`orders.refund`) and always go through the original provider. There is no refund tool.
- Checkout page analytics: see `guide:analytics-metrics` (Checkout, Uclick, Order, Paid, Pay success).
