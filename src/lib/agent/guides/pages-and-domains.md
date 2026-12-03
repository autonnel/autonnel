---
title: Pages and domains
summary: How pages are created, edited, published and served on domains, and what each domain controls (brand, email, payment, storage, files).
---

## Pages

A page has a type (custom, checkout, upsell, thankyou, error; fixed at creation), an editor type (PUCK for components, HTML for raw HTML), a slug, a draft and a published version. Visitors only see the published version. There is no version history: publishing overwrites the live version.

- Create: `create_page`, from a template (`templateKey`) or explicit draftData. It starts as a draft. HTML content is set with a follow-up `update_page`.
- Components: never invent draftData. Read a template with `get_template`; its JSON is the reference for which components exist and their props. Read the page with `get_page` before editing and keep props you did not author.
- Media: `upload_media` re-hosts an image from a URL on the store's storage; use the returned URL in props.
- Publish: `update_page` with publish true. Prefer edit, check with `get_page`, then publish. Draft edits never reach visitors until published.
- Scripts: only in the page's headContent and bodyScripts custom code, which take effect immediately (not on publish). Scripts inside draftData are rejected.
- Templates: `list_templates` shows built-in and saved templates (key `custom:<id>`); `save_page_as_template` freezes a Puck page's current draft; `delete_template` removes a saved one.
- Not available as tools: deleting, unpublishing or duplicating a page. Point the person to the Pages list (`/pages`).
- A page in no funnel is not counted in funnel analytics.

## Page lock

A person with `pages.lock` can lock a finished page from the Pages list or the editor. A locked page (locked: true in `list_pages` and `get_page`) refuses every write with PAGE_LOCKED: content, settings, slug, publish, domains, and funnel steps that reference it. Unlocking needs that person's authenticator code in the admin. Never retry or look for a workaround; tell the user. Copying it into a template is still allowed.

## Domains

A page is served only on the domains it is attached to; an unknown host serves no pages. Exactly one domain is the fallback default (isPrimary): new pages attach to it by default and it is the brand for admin mail and unbound hosts.

- `add_domain` only records the host. DNS and TLS must already point at this deployment. The admin host cannot be added.
- Attach pages with domainIds on `create_page` or `update_page`. A slug is unique per domain, so attaching can fail on a clash.
- Each page with domains has one default domain; its uploads go to that domain's storage, and its own URL uses it.
- `remove_domain` deletes the domain's page attachments and custom code; pages stop being served there. Make another domain the fallback default before removing the current one.
- With no domain at all, pages and funnels cannot be created.

## Per-domain settings

Admin: `/pages?tab=domains`, then `/pages/domains/<id>` with tabs Pages, Branding, Email, Payment, Storage, Custom code, Files, Maintenance.

| Area | Tool | Notes |
|---|---|---|
| Brand: store name, logo, favicon, timezone, noindex | `update_domain` | Empty store name uses the host. Logo and favicon must be https (upload first). |
| Sender and email provider | `update_domain`, `set_domain_email_provider`, `send_domain_test_email` | The From address must be verified with the provider or every email fails. No own provider falls back to the shared email config. |
| Payment accounts | `set_domain_payment_account` | Binds only; accounts are created in the admin. See `guide:checkout-and-payments`. |
| Storage | `set_domain_storage` | Verified with a real upload before saving. |
| Files at fixed paths (robots.txt, ads.txt, verification files) | `list_domain_files`, `put_domain_file`, `delete_domain_file` | Served only on storefront domains. |
| Maintenance | none | Admin tab only, needs `settings.maintenance`. |

`get_domain_settings` reads all of these at once (secrets masked). Brand rules: a storefront page uses the domain it is visited on; order and recall emails use the domain the checkout was submitted on. Logos are never borrowed from another domain.

Search indexing: a site-wide switch in the domains list hides every domain; a domain's own noindex value (true or false) overrides it, null follows it.
