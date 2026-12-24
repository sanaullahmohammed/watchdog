---
title: 'Tests for the promises no test guards'
type: 'chore'
created: '2026-12-24'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The Epic 6 retrospective broke the notification code in 14 places, and every suite stayed green (VG-1, breaks B1 to B14). Nothing checks either that Compose gives api and worker the same `NOTIFICATION_LINK_SECRET` (VG-2), and one test gives the real api only 15 seconds to start, which is too short on a busy PC (VG-3).

**Approach:** One test for each promise, which fails under its break. Tests only: no production code changes. The api gets 60 seconds to start.

</frozen-after-approval>

## Implementation Notes

**Plan.** The exact breaks are in the retrospective's table (`epic-6-retro-2026-12-24.md`, VG-1). Each test goes into the suite that already covers its code, and uses that suite's helpers.

| # | Promise | Suite (under `src/modules/notification/` unless given) | How the test sees it |
|---|---|---|---|
| B1 | The second attempt leases the row for 120 s, not 60 | `send-queued-email.integration.test.ts` | With `attempts` at 1, the stubbed send reads the row's `wait` |
| B2 | No transaction is open while an email is sent | the same | The stubbed send asks the shared helper whether a transaction is open |
| B3, B5 | Every notification and subscribe setting reaches its own field, `PUBLIC_BASE_URL` too | `src/config/notification-env-mapping.integration.test.ts` | Loads the config with a different value for each variable |
| B4 | Feed changes of one moment are settled by id | `atom-feed.integration.test.ts` | Five timeline entries and five windows share one timestamp |
| B6 | `subscriber.created` is announced after the commit | `create-subscriber.integration.test.ts` | A listener asks the shared helper |
| B7 | No second confirmation email a minute before the window ends | the same | Seeds the last email 60 s short of the window |
| B8 | Unsubscribing does not reset that window | `confirm-and-unsubscribe.integration.test.ts` | Unsubscribes by the real link, then subscribes again at once |
| B9 | `subscriber.confirmed` is announced after the commit | the same | A listener asks the shared helper |
| B10 | A pass without `orgIds` visits every organization | `send-queued-email.integration.test.ts` | Runs the pass with a command bus that only records, so nothing real is queued, sent or pruned |
| B11 | A quiet pass keeps how far maintenance was read | `queue-email-notifications.integration.test.ts` | Ages the window past the overlap, runs a quiet pass, deletes the ledger row, runs again: nothing is owed twice |
| B12 | A dropped, refused or abandoned email does not end its organization's turn | `send-queued-email.integration.test.ts` | One pass meets one delivery of each kind, then a good one |
| B13 | The claim takes no lock on the subscriber | the same | Another transaction holds the subscriber's row; the claim does not wait |
| B14 | Unsubscribing removes a delivery that waits for a retry | `queue-email-notifications.integration.test.ts` | The row has one attempt and is due later |
| VG-2 | Compose gives api and worker the same link secret, and the same public address | new `src/config/compose-shared-settings.spec.ts` | Reads each service's block in `docker-compose.yml` |
| VG-3 | The real api gets 60 s to start | `src/shared/realtime/notify-listener.integration.test.ts` | Only the two waits for a started process; they stop at once if it exits. The other waits keep 15 s |
| Found in review | A pass that cannot list the organizations rejects, so it does not count as finished | `src/worker-lifecycle.integration.test.ts` | The monitor pass's test now runs the notification pass too |

**Shared helper.** `watchTransactions` in `src/shared/testing/transactions.ts` counts the transactions this process has open on the application's pool, each from its `begin` until its commit is answered. It first proves on a transaction of its own that it sees one, so a test cannot pass because nothing was watched. An `AsyncLocalStorage` came first, but dependency-cruiser warns about `async_hooks`, and `pnpm run check` is free of its warnings. A counter is enough, because the tests of one file run one after the other.

**Details.**
- B4 inserts its ten tied changes with ids that alternate window and entry, so no order by kind can match the order by id.
- B13 holds the subscriber `for no key update`, the lock an unsubscribe takes, and gives the claim 5 s.
- B12 reads the pass's own counts, so each of the four outcomes is known to have happened.

**Breaks.** 21, each in its own copy of the finished code, and the test meant for it failed every time: B1 to B14, B12 for each outcome alone, VG-2 in three ways, and the failed lookup. For VG-3 the api was made to start 20 s late: the suite passed with 60 s allowed and failed with 15 s.

**Runs**, on the finished code: unit 534 of 534 without `.env`, integration 962 of 962, end to end 12 of 12, `pnpm run check` and `pnpm run auth:schema:check`, all on the first try. Earlier, one new test (B14) failed once, because it compared a postgres.js result with `[]`; it now compares the length.

## Review Triage Log

One reviewer (Opus 5.6, high effort) read the change and reported 13 findings.

1. **No break had been run.** false. The plan's author runs them, not the worker who wrote the tests; see Breaks.
2. **The helper stopped counting before the commit.** medium, fixed: it counts until the commit is answered.
3. **Each caller had to prove that the helper sees anything.** low, fixed: the helper proves it itself.
4. **Two empty secrets counted as the same.** low, fixed, with a break of its own.
5. **`PUBLIC_BASE_URL` must be the same too.** low, fixed: the same promise, and one more line.
6. **The override file is not read.** low, rejected. It belongs to one test stack, where no one opens an emailed link.
7. **The dropped email was not proven to be dropped.** medium, fixed: the test reads the pass's counts.
8. **A failed organization lookup in the notification pass has no test.** medium, fixed: the monitor pass's test covers both now.
9. **The quiet-pass test assumed an overlap under an hour.** low, fixed: it reads the setting.
10. **Another suite gives the api 30 s to start.** low, rejected. That is twice the slowest start seen, and it never failed.
11. **A longer wait would hide an early crash.** medium, fixed: the wait ends when the process exits, and shows its output.
12. **Three suite headers do not list their breaks.** low. The settings suite's header is updated. The other two keep no such list, and each new test's name says its promise.
13. **The record of runs is incomplete.** low, fixed above.
