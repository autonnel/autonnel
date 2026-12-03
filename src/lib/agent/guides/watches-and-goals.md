---
title: Watches and goals
summary: Which kind of watch to build, the A/B/C tiers, notification channels including "me", goals and their reviews, and when a change needs Run.
---

A watch reads data with its owner's permissions and notifies when a rule becomes true. It never changes the store. The full spec format is in the `draft_watch` description; this guide is about choosing and operating watches. Watches need `agent.watches`; the Watches page is Analytics → Watches (`/agent/watches`).

## Three kinds

- **Scheduled**: a 5-field cron in a timezone; observe steps call read tools (date macros like $today-1). Use for numbers over time: "paid orders yesterday below 5".
- **Event**: trigger.events instead of a schedule; runs on audit log changes such as page.published, page.deleted or role changes. Use for "tell me when someone deletes or re-slugs a page with traffic". Changes made before saving or while paused never alert. Draft saves cannot trigger; use page.published.
- **Collection (forEach)**: a scheduled watch that checks every item of a list tool, keeping alert state per item. Use for "every live page loads" (`list_live_pages` with `probe_url`), "every link on live pages works" (`list_live_links`), "ads landing on missing pages" (`list_not_found_hits`). New items join automatically. No backtest.

## Tiers

| Tier | Judge | Shortest gap | AI cost |
|---|---|---|---|
| A | fixed rule over observed values | 5 minutes | none, can be backtested on 30 days |
| B | AI answers a yes/no question about the observed data | 1 hour | one call per run |
| C | AI investigates a task with read tools | 6 hours | several calls per run |

Pick the lowest tier that expresses the request. B and C use the model from Settings → Agent and the store's daily AI allowance; they are skipped when it is used up. Rules on `query_metric` need a minimum sample. Prefer complete days or rates over today's partial counts. A missing value or an undecided AI skips the run instead of alerting.

## Workflow

1. `draft_watch` always first; fix every error it returns. Read the backtest: alerting every day means noise, mostly skipped means little evidence.
2. `save_watch` shows a card; it runs only on Run.
3. Later: `list_watches`, `get_watch`, `list_watch_runs` to explain alerts; `update_watch` (spec replaced whole, so start from `get_watch`), `pause_watch`, `delete_watch`.

Whoever changes a watch becomes its owner and it reads data with their permissions from then on. A watch pauses when its owner loses `agent.watches` or access to its data.

## Notification channels

Up to 5 per watch:

- `{ type: 'me' }`: the owner's own notification method, set by each person at `/account/notifications` (email, Feishu bot or Slack). It is never the sign-in email. If the person has not set one, `draft_watch` refuses: ask them to set it there and tell you, then continue.
- A pairing from Settings → Notifications, by id.
- Literal email, Feishu, Slack or webhook destinations need `settings.notifications`.

Alerts, reminders after cooldownMinutes, recoveries, and one notice after 3 errors in a row are sent. notify.explain adds a short AI explanation.

## Goals

A goal is an ongoing responsibility ("look after my live pages") carried out by 1 to 6 watches. `create_goal` proposes the goal and all its watches on one Start goal card; every spec must pass `draft_watch` first. `list_goals` shows goals, their watches and the last review note. A store has at most 20 active goals, and goal watches count toward the watch limit.

Reviews: each goal is reviewed once a day, and earlier when a watch fails 3 runs in a row, is paused by the system, or the goal's watches send more than 10 alerts in a day (at least 1 hour apart, at most 4 extra a day). A review tunes watches under the rules below and ends with a short note in the goal's conversation.

## What needs a Run click

| Change | Card needed |
|---|---|
| New watch, new goal, adding a watch to a goal | yes |
| Deleting a watch | yes |
| Adding or removing a destination, changing a webhook secret | yes |
| Threshold, rule, schedule, observed data, cooldown, pause or resume of a watch you manage for your own active goal | no: applied at once, then tell the user what changed |
| Any change to a watch a person created, or to another user's goal | yes |

Changing another user's goal watch takes it out of that goal.
