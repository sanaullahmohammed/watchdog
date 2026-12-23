---
title: 'Epic 6 close-out PR 7 — an email is checked against the public page again before it is sent'
type: 'bugfix'
created: '2026-12-23'
status: 'done'
baseline_commit: '7ab52d60139ecbfedf8968f59b4b632afa25e891'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Whether a change is public is checked once, when its delivery is queued, but the email's text is read when it is sent. If an incident or window is edited in between so that it names only hidden services, the public page leaves it off, and subscribers are still emailed its new, internal text. The gap is seconds in a normal pass, minutes behind a backlog, and about 2 hours while the mail server is down.

The race the deferred entry suspected ("From GH #150") is real but harmless. A window deleted between the pass's two reads does get a wrong delivery, and that delivery is dropped before any email.

**Approach:** When a delivery is claimed for sending, the public rule runs again on its source as it is now. A delivery the public page would now leave off is dropped, as one about a deleted window already is.

## Boundaries & Constraints

**Always:**
- The rule stays `publishable`, and visibility stays `visibleService`. No copy of either.
- No lock is held across a send, and a claim takes no lock on the incident, the window or the subscriber.
- A delivery that is already `sent`, `failed` or `abandoned` is not touched.

**Never:**
- No change to who is owed a change, to the cursor, to the retry numbers, or to an email's wording.
- No REPEATABLE READ on the queueing pass. It writes, so it would need a retry for 40001, and the race it would close sends nothing.

**Decided (owner, 2026-12-23): check again, and drop.** DOMAIN applied the rule only "at the moment a delivery is created", and story 6.7's review (#19) rejected this same finding on those words, so they change. A subscriber who was told an incident began may not be told it ended, if it was hidden in between. That is already so for anything hidden before queueing.

**Approved wording (owner, 2026-12-23):**
- DOMAIN, NotificationDelivery, "Who is told". "The Public status page rule applies at the moment a delivery is created: a draft-era entry is never sent, and neither is anything about an incident or window the page would leave off." becomes:
  > The Public status page rule applies when a delivery is created, and again each time it is claimed for sending (decided 2026-12-23, owner): a draft-era entry is never sent, and neither is anything about an incident or window the page would leave off. A `pending` delivery the page would now leave off is dropped, not sent.
- ARCHITECTURE 5.6. "Before sending, a pass drops any `pending` delivery whose maintenance window has been deleted." becomes:
  > Before sending, a pass drops any `pending` delivery whose maintenance window has been deleted, or whose incident or window the public page would now leave off. It reads the text and the affected services in one statement, so an edit cannot fall between the two.

## I/O & Edge-Case Matrix

| Scenario | State when the delivery is claimed | Result |
|----------|------------------------------------|--------|
| Window, or incident, edited to name only hidden services | left off the page | dropped: no email, row deleted, no sent or failed event |
| Its only service hidden, or archived, since queueing | left off the page | dropped |
| Hidden after a failed first attempt | left off the page | dropped at the next claim |
| Names one visible and one hidden service, or none | listed | sent |
| Window deleted between the pass's scan and its services read | gone | one delivery queued, then dropped, no email |

</frozen-after-approval>

## Code Map

- `src/modules/notification/commands/send-queued-email/send-queued-email.handler.ts:83-107` -- the claim. It already drops a delivery whose subscriber, source or organization is gone. It never asks whether the source is still public.
- `src/modules/notification/database/public-history.repository.ts:71-126` -- `sourceContent`, called only by that handler. It reads the current title and text. Return the affected services from the same statement: under READ COMMITTED, a second statement could see an edit the first did not.
- The same file, `incidentServices` and `maintenanceServices` -- how `visible` is computed today, through `visibleService` (`src/shared/db/public-page-sql.ts`).
- `src/shared/domain/public-page.ts` -- `publishable`. An item naming no service is listed; one naming only hidden services is not.
- `publicTimelineEntry` needs no second check: `incident_updates` is append-only, so an entry that was public never stops being public.
- `src/modules/notification/commands/queue-email-notifications/queue-email-notifications.handler.ts:48,59,76` -- the race: the scan and the services read are two statements, and a missing window becomes "names no service". Leave it.
- `src/modules/notification/send-queued-email.integration.test.ts` -- `oneOwed`, `stubSend`, `makeDue`, `messagesTo` to reuse. `:504` pins the drop of a deleted window. The header lists the sabotages this suite must catch.
- Probed 2026-12-23 on 55213fe, one run each:
  - control, a hidden-only window: 0 queued;
  - the delete race: 1 queued, then `dropped`, no email;
  - a window, and an incident, edited to hidden-only and retitled after queueing: `sent` with the new title, while the page did not mention it;
  - the only service hidden after queueing: `sent`.

## Tasks & Acceptance

**Execution:**
- [x] `public-history.repository.ts` -- `sourceContent` also returns the affected services, from the one statement -- so text and visibility come from the same moment.
- [x] `send-queued-email.handler.ts` -- drop the claimed delivery when `publishable` would leave its source off -- the fix.
- [x] `send-queued-email.integration.test.ts` -- one test per matrix row but the last; add their sabotages to the header.
- [x] `queue-email-notifications.integration.test.ts` -- the last matrix row: delete the window between the two reads, then send.
- [x] `docs/genesis/DOMAIN.md`, `docs/genesis/ARCHITECTURE.md` 5.6 -- the approved sentences.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- mark the "From GH #150" entry RESOLVED with what the probe found.

**Acceptance Criteria:**
- Given a queued delivery and an edit that hides its source, when the pass runs, then no email carries text the public page does not show.
- Given an edit that lands while the email is being sent, then that one send is not recalled: the check is as fresh as the claim.
- Given the existing notification suites, when they run, then they pass unedited.

## Implementation Notes

- `sourceContent` now returns `{ source, affectedServices }`; the services are a `json_agg` subquery in the same statement, still through `visibleService`.
- The check sits with the other drop reasons, before the abandon-at-limit branch, so a `pending` delivery already at the limit and now hidden is dropped with no failed event.
- The last matrix row's test wraps `maintenanceServices` on the container's repository to delete the window between the two reads.
- A Sonnet 5.6 worker implemented this. The orchestrator read the whole diff and repeated every check below itself.
- After the review, the same worker added three tests and extended one, as the triage log says. The code did not change.
- Sabotages, each caught by a named test and then restored:
  - the second check removed: "drops a delivery about a window or incident edited to name only hidden services", and three more;
  - `publishable` replaced by "every service is visible": "sends a delivery naming one visible and one hidden service, or none";
  - `archived_at` left out of the window's read, then of the incident's, and a join that skips archived services, for each: "drops a delivery whose only service was hidden or archived since queueing";
  - every service an incident names counted as visible: "drops a delivery about a window or incident edited…";
  - `sourceContent` split into two statements, the text first and then the services first: both "…text and services in one statement" tests;
  - the check moved below the attempt limit: "drops, not abandons, a hidden delivery already at the attempt limit".
- `pnpm run check`: pass, with 11 Biome warnings that were there before. Unit tests with `.env` moved aside: 496/496. `pnpm run test:integration`: 891/891. `pnpm run test:e2e`: 12/12 scenarios. Nothing needed a rerun.

## Spec Change Log

## Review Triage Log

Three layers, one pass, all on Opus 5.6 (2026-12-23).

| # | Layer | Finding | Verdict | Evidence | Route |
|---|-------|---------|---------|----------|-------|
| 1 | blind | A dropped delivery is queued again if its source is shown again within the cursor's overlap, and lost for good after it | low | Both true. The first is right: that subscriber was never emailed. The second follows from the decision to drop, and is already so for anything hidden at queueing. It takes a hide and an unhide while an email waits. A grace period or a kept row adds a state | reject |
| 2 | blind | "The page would leave off" also covers resolved incidents and completed windows, so read literally every resolution email is dropped | low | "Leaves it off" is DOMAIN's phrase for one table row, "only services that are not visible", and the paragraph above lists the resolution and the completion as notifying. The phrase is older than this change, and the sentence is the owner's approved wording | reject |
| 3 | blind | DOMAIN does not say that a subscriber told of a beginning may not be told of the end | low | It follows from "dropped, not sent", and the frozen block records that the owner accepted it. The fix edits the approved wording | reject |
| 4 | blind | The documents do not say how fresh the check is | false | DOMAIN says the rule applies "each time it is claimed for sending" | reject |
| 5 | blind | No test holds text and services to one statement | medium | Same cause as #15 | patch |
| 6 | blind | Hidden at the attempt limit is untested | medium | Same cause as #16 | patch |
| 7 | blind | On the window side only `maintenance_scheduled` is tested | false | The three window sources share one statement and the check never sees which one it is. "words each incident entry…" and "words a window completed without starting…" send a resolution and a completion, so a rule that dropped finished items fails them | reject |
| 8 | blind | The hidden-or-archived test covers windows only, and an incident has its own statement | low | A hand-written copy of the rule fails `public-rule-copies.spec.ts`. A join that skipped archived services would not: the incident would then read as naming none, and be sent | patch |
| 9 | blind | A drop gives no reason | low | The pass's summary line counts `dropped`, and the operator is the one who hid the source. A reason adds a field to the result and the log | reject |
| 10 | blind | A queued event may have no matching end event | low | So since story 6.7, for a deleted window or an unsubscribe. The three events are admin-only and nothing in `src` listens to them | reject |
| 11 | blind | The affected-services SQL is written out twice more | low | One statement needs its own subquery. Visibility itself is shared, and a wrong key fails "sends a delivery naming one visible and one hidden service, or none" | reject |
| 12 | blind | The incident join does not match `org_id` | false | `incident_updates (incident_id, org_id)` is a foreign key to `incidents (id, org_id)`, so the joined row is always the same organization's. The line is older than this change | reject |
| 13 | edge | A brief hide loses the email for good | low | Same as #1 | reject |
| 14 | edge | Hidden after a send that may have arrived, then shown again: a possible duplicate | false | Without the drop, the retry sends the same possible duplicate. ARCHITECTURE 5.6 accepts it: delivery is at-least-once | reject |
| 15 | gaps | Nothing pins that text and services come from one statement | medium | Split in two, an edit between them could email internal text with every test green | patch (with #5) |
| 16 | gaps | Nothing pins that a hidden delivery at the attempt limit is dropped, not abandoned | medium | Move the check below the limit and every test still passes | patch (with #6) |

## Verification

**Commands:**
- `pnpm run check` -- expected: passes.
- `pnpm run test`, with `.env` moved aside -- expected: passes.
- `pnpm run test:integration`, then `pnpm run test:e2e` -- expected: both pass.

**Sabotage, by the orchestrator:** each must fail a named test: the second check removed; `publishable` replaced by "every service is visible"; `archived_at` left out of the visibility read.
