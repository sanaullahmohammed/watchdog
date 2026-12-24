---
title: "Send a subscriber's emails in the order the changes happened"
type: 'bugfix'
created: '2026-12-24'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
context: []
baseline_commit: 'ae915335ea2c1f2a294f007a25a288aefac28899'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Emails queued by one pass reach a subscriber in random order (Epic 6 retrospective, DR-1). Six quick updates arrived as 2, 1, 3, 6, 4, 5. All rows of a pass are due at the same moment, and the claim breaks that tie by `id`, a random uuid.

**Approach:** Number the deliveries as they are queued, as `incident_updates.sequence` does, and break the tie by that number.

## Boundaries & Constraints

**Always:**
- Rows are numbered by when their changes were recorded. Two changes of one incident or window are never swapped, even when the clock stepped back between them: entries follow `incident_updates.sequence`, and a window's changes go scheduled, started, completed.
- An earlier due time still goes first.
- `DOMAIN.md` and `ARCHITECTURE.md` change first, with exactly these words:
  - DOMAIN, NotificationDelivery table, after `next_attempt_at`: "| `sequence` | `bigint` | Generated always as identity, in the order the changes were recorded. Of deliveries due at the same moment, the lowest goes first |". The diagram gets `bigint sequence` in the same place.
  - ARCHITECTURE 5.6, a new bullet after "A pass claims one due row at a time, the oldest, …": "The oldest is the one due first, and of rows due at the same moment the one with the lowest `sequence` (DOMAIN, NotificationDelivery). One pass queues all its rows as due at the same moment, so a subscriber gets those changes in the order they were recorded. An email that had to be retried can still arrive after a later one (decided 2026-12-24, owner)."

**Never:**
- No waiting for an earlier email that is being retried.
- No change to who is owed what, to when a row is due, to the lease, or to any event.
- No edit to an applied migration, and no new setting.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Quick updates | Six updates of one incident before one pass | They arrive 1 to 6 | N/A |
| Clock steps back | A later entry has an earlier `created_at` | Entry order kept | N/A |
| Window caught up | Scheduled, started and completed before one pass, the times equal or reversed | Scheduled, started, completed | N/A |
| Several subjects | Entries of two incidents and a window, interleaved | By time recorded | N/A |
| Earlier due time | A row with a higher number is due earlier | It goes first | N/A |
| Existing rows | Pending rows from before the migration | Numbered in stored order, still sent | N/A |

</frozen-after-approval>

## Code Map

- `src/modules/notification/database/delivery.repository.ts` -- `insertPending` sorts by `recorded_at, source_id, s.id`; `claimDue` orders by `next_attempt_at, id`. `OwedSource` is the input type.
- `src/modules/notification/commands/queue-email-notifications/queue-email-notifications.handler.ts` -- builds `sources`: entries first, then window changes. `publishable` keeps the order.
- `src/modules/notification/database/public-history.repository.ts` -- `scanIncidentEntries` is in `sequence` order already. `scanMaintenanceChanges` settles ties by the type's name, so "completed" comes before "scheduled". `latestChanges` has the ranks to copy: 1, 2, 3.
- `db/migrations/20261017130000_incident_updates_sequence.sql` -- the precedent, with the revoke on the sequence. `db/migrations/20261022120000_create_notification_deliveries.sql` -- the table and `notification_deliveries_due_idx`.
- `src/modules/notification/send-queued-email.integration.test.ts` -- "skips a row another pass holds" locks the oldest row by the old order.
- `src/modules/incident/incident-updates.integration.test.ts:238` -- the test for the precedent's revoke.

## Tasks & Acceptance

**Execution:**
- [x] `docs/genesis/DOMAIN.md`, `docs/genesis/ARCHITECTURE.md` -- the words above -- a decision changes in its document first.
- [x] `db/migrations/20261224120000_number_notification_deliveries.sql` -- add `sequence bigint generated always as identity`, end the due index in `sequence`, revoke `usage, select` on the new sequence from `watchdog_app`; `down` restores the old index and drops the column -- a pass's rows share one due time, so a claim would sort them all without the index.
- [x] `public-history.repository.ts` -- order window changes by window, then rank.
- [x] `delivery.repository.ts` -- insert in the order of the running maximum of `recorded_at` within a group, then the given order; claim by `next_attempt_at, sequence`. All incident entries are one group, and each window is one.
- [x] `send-queued-email.integration.test.ts`, `queue-email-notifications.integration.test.ts` -- one test per matrix row that can fail, the revoke, and the old-order lock changed to `sequence`.

**Acceptance Criteria:**
- Given the migration is applied, when it is rolled back and applied again, then both succeed and the table is as before in between.
- Given 10,000 due rows of one organization, when one is claimed, then the plan reads the index and sorts nothing.

## Implementation Notes

**Decisions**
- The ARCHITECTURE bullet is a sub-bullet, at the same level as the one it follows.
- The `down` migration does not re-grant on the sequence: dropping the column drops it.
- "Existing rows" has no test, because a suite cannot roll a migration back. It was checked by hand, see below.
- "Quick updates" is the declaration plus five posted updates. Under a claim by `id` it could pass by luck once in 720 runs.
- The several-subjects test confirms its subscribers 5 minutes ahead, so the two declarations (stamped `now()`, too close to compare) are not owed. The times it does compare are 5 minutes or more apart.
- "Sends a row due earlier" sets every due time in one statement. Three passes may stamp their rows out of order when the clock steps back.

**Surprise**
- `foreign-table-allowlist.spec.ts` reads each `from <name>` in a module's SQL as a table, so `from unnest(…)` failed the unit suite. `unnest` is now on its list of names that are no table. Another function in that place is still reported.

**By hand, on throwaway databases**
- 10,050 rows written before the migration, by two organizations, were numbered in the order they were written.
- The claim's plan, as `watchdog_app`: an index scan on `notification_deliveries_due_idx` that reads one row, and no sort.
- Rolled back, the schema dump is the same as before. Applied again, all rows have a number.

**Live**, on the separate Compose stack, removed afterwards. The order was read from the mail server's log, because the inbox's timestamps follow the clock.
- Three rounds of six quick updates reached both subscribers as 1 to 6 each time. Before the fix: 2, 1, 3, 6, 4, 5.
- Two incidents and a maintenance window ran while the worker was stopped. Both subscribers got all nine changes in order.
- The check's script waited for a tenth email, "started", and was wrong to. The window had passed in full while the worker was stopped, so it went straight to completed (DOMAIN, maintenance lifecycle), and its email says "ended without starting".
- Compose's `migrate` service applied the migration.

**Sabotage.** 22 breaks in throwaway copies, one at a time, each caught by the test meant for it: 3 in the claim, 8 in the insert's order, 5 in its groups, 3 in the order of a window's changes, and 3 in the migration (the revoke, the identity, the index). They include the breaks of findings #1, #7, #13, #14 and #15.

**Runs.** unit 532 of 532 without `.env`, integration 955 of 955, end to end 12 of 12, `pnpm run check` and `pnpm run auth:schema:check`, on a database of its own. One failure on the way: the unit suite, once, for the reason under Surprise.

## Spec Change Log

- 2026-12-24, review finding #1: incident entries form one group, in the order of `incident_updates.sequence`. The plan grouped them by incident, through an `ownerId` that the handler passed on. The task and the design note below say what was built. No frozen line changes.

## Review Triage Log

Three reviewers (Opus 5.6): blind hunter, edge cases, verification gaps.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | blind | Updates of two different incidents can still swap when the clock steps back | low | Real, run on the database. `incident_updates.sequence` is one counter for all incidents, so their true order is known. | patch: all entries form one group and follow it. `ownerId` is no longer needed, and the handler does not change |
| 2 | blind | Of two overlapping passes, the one that began first but waited for the lock stamps its newer change as due earlier | low | Real, run on the database. It takes two workers at once, and ARCHITECTURE 6.0.1 allows one per database. | reject: "No change to when a row is due" is in the frozen block |
| 3 | blind | ARCHITECTURE promises more than two overlapping dispatches keep | low | True with two workers only. See #2. | reject |
| 4 | blind | DOMAIN says "in the order the changes were recorded", which holds within one pass only | low | True: a change that commits late is queued by the next pass and gets a higher number. | the words are approved as they are. The owner gets a more exact sentence with action item 6 |
| 5 | blind | The migration's reason for the revoke is not true: the role can still choose or use up numbers | low | Real: `overriding system value` and `set sequence = default` both work. No code does either. | patch: the comment only says that numbering needs no privilege |
| 6 | blind | The privilege test's name promises more than it checks | low | Real. | patch: renamed |
| 7 | blind | No test notices when the given order is left out as the tie-break: with one subscriber the sort is right by luck | medium | Real: with two subscribers a window came out completed, started, scheduled. | patch: every order test has two subscribers and compares the whole list |
| 8 | blind | Emails waiting when the migration runs are numbered by their place on disk | low | True, and decided: "Numbered in stored order" is in the frozen matrix. | reject |
| 9 | edge | Same as #2 | low | See #2. | reject |
| 10 | edge | Same as #3 | low | See #3. | reject |
| 11 | edge | Same as #4 | low | See #4. | with #4 |
| 12 | edge | Same as #5, and there is no unique index on `sequence` | low | A duplicate needs `overriding system value`, which no code uses, and would only make that one tie arbitrary. | with #5 |
| 13 | gap | No test compares two windows of one pass | medium | Pre-verified: with one group for all windows, every test passed. | patch: two windows, the one with the lower id recorded later |
| 14 | gap | No test notices when rows are numbered subscriber by subscriber | medium | Pre-verified: every test passed. Some subscribers would get everything while others wait. | patch: with #7 |
| 15 | gap | No test notices when the index no longer ends in `sequence` | medium | Pre-verified: a claim among 20,000 due rows then takes 5 ms instead of 0.06 ms. | patch: the index definition is asserted |

## Design Notes

The running maximum is what survives a clock step. With times 10, 9 for two entries, both sort at 10, and the given order keeps them apart:

```sql
select u.*,
       max(u.recorded_at) over (
         partition by case when u.source_type <> 'incident_update' then u.source_id end
         order by u.ord
       ) as place
from unnest(…) with ordinality as u (source_type, source_id, recorded_at, ord)
-- outer query: order by place, ord, s.id
```

Tried with the finished `insertPending`: five rounds of 60 random changes for 400 subscribers, with a clock up to 1.4 s behind. Every row had the number of its place, and no two entries and no two changes of one window were swapped. Sorting by time alone swapped entries in four of the five rounds. An entry and a window's change can still trade places when the clock steps back between them, here by 1.2 s at most, because they share nothing but the clock.

## Verification

**Commands:**
- `pnpm run check`, `pnpm run test:unit` without `.env`, `pnpm run test:integration`, `pnpm run test:e2e`, `pnpm run auth:schema:check` -- expected: all pass.
- Sabotage, one at a time: the claim by `id`; the insert by time alone; the insert without an order; window changes by name; the running maximum over other groups; the migration without the revoke, the identity or the index -- expected: each fails the test meant for it.
