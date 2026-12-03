---
title: A/B tests
summary: How funnel experiments split traffic, what the goals and results mean, and what the assistant can and cannot do with them.
---

An A/B test is an experiment attached to one funnel, managed on the funnel's Experiment tab (`/funnel/<id>/experiment`, needs `funnels`). There are no tools to create, start, change or conclude experiments: explain the steps and send the person to that tab. Changes to experiments appear in the audit log (entity type experiment), so `list_audit_log` can tell who changed one.

## Model

- One experiment per funnel at a time. Status goes draft, then running, then concluded; a concluded experiment cannot be restarted.
- Two or more arms. Each arm has a name, a weight and a target: a whole funnel or a single page, never both. One arm is the control. An arm's target cannot be changed after it is created; remove the arm and add a new one.
- Goal: Order placed (the visitor has a paid order) or Step reached (the visitor had an event on a page of a given type, written in upper case: CHECKOUT, UPSELL, THANKYOU, CUSTOM).

## How the split works

- It runs only on the funnel's entry page. Other steps are never redirected, so upsells and checkout cannot be tested on their own; use a funnel arm that points at a copy of the funnel instead.
- A new visitor is assigned by a stable hash of the experiment and their visitor id, using relative weights (1 and 3 means 25% and 75%). The assignment is stored and sticky for the life of the experiment; weight changes only affect visitors not yet assigned. Weight 0 gets no new visitors.
- The control (or an arm pointing at the same funnel) renders the entry page normally. A page arm redirects (302) to that page on the same domain; a funnel arm redirects to the target funnel's first stored step. Query parameters are kept, so click ids survive.
- A variant page must be attached to every domain of the entry page; otherwise the arm is skipped on that domain and adding it is rejected.
- After concluding, everyone gets the winning arm.
- Requests from `probe_url` and `render_page` are never assigned to an arm.

## Setting up (in the admin)

1. Experiment tab: name and goal, Create experiment. It starts as a draft with Control and Variant B both pointing at this funnel.
2. Remove Variant B and Add arm with the real target, or Duplicate current funnel as arm (copies the funnel and its pages as drafts; edit and publish the copies first).
3. Set weights, then Start.

You can help by preparing the variant: duplicate content with `save_page_as_template` and `create_page`, edit it, attach it to the same domains as the entry page and publish it.

## Reading results

- The Experiment tab shows per arm: Visitors (assigned since start), Conversions, Conv. rate and Lift against the control. No significance test is computed; say so and do not declare a winner from small samples.
- Goals match by visitor id only, so an order from another funnel, or before assignment, by the same visitor also counts.
- The funnel's Analytics tab has a separate date-filtered Experiment arms panel computed differently; the two do not always match.

## Traps

- A funnel arm can land on the copied thank-you page, because funnels store thank-you and error steps first. Have the person test each arm in a private window before starting.
- A page arm's funnel CTA links resolve from a funnel that contains that page; a page in no funnel has no next step.
- Removing an arm mid-test re-draws its visitors among the remaining arms.
