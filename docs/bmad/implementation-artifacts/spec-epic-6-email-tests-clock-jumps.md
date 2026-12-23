---
title: 'Email tests that a clock jump cannot fail'
type: 'bugfix'
created: '2026-12-23'
status: 'done'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** On the owner's PC the clock steps back about 340 ms every 29 seconds. A delivery is due from the moment it is queued, so a claim that follows such a step finds it not due yet, and the test finds one email missing. On 2026-12-23, three of four full integration runs there lost one test of `send-queued-email.integration.test.ts` this way, each time a different one, though the code was right. A run that fails at random hides a real failure.

**Approach:** Change the tests only (owner, 2026-12-23). Whatever these suites queue becomes due a minute earlier, so a small step back no longer matters. The code keeps its meaning of "due", and one test still pins it.

</frozen-after-approval>

## Implementation Notes

- `send-queued-email.integration.test.ts`: one helper, `queueDueEarlier`, wraps the repository's `insertPending`, in the transaction that queues. It covers a queue command and a pass alike, so no test had to change what it does, and those that prove "one pass queues and then sends" still do.
- The rows a test makes due by hand were moved back one second. A step can be longer (up to 1.4 s, AGENTS.md), so it is now a minute. In "keeps an organization in the rounds after a stale record" it is two, because that row must stay the oldest.
- `queue-email-notifications.integration.test.ts`: the one test that queues and then sends does the same with one statement.
- What the change could have hidden, and what now shows it:
  - A delivery that is not due at once. The queue suite only checked that the time is a date. It now checks that it equals `created_at`, which comes from the same transaction, so no clock step can part them.
  - A claim that comes late, because every other row is a minute overdue. One new test claims a row that is three seconds overdue, which is more than any step seen here.
  - The helper itself failing to work. `oneOwed` checks that its row is due a minute earlier, and the two budget tests check the same of the rows a pass leaves behind.
- `worker-lifecycle.integration.test.ts`: the shutdown test, in which a spawned worker queues and then sends, could fail the same way. The helper cannot reach another process, so the test now waits long enough for the worker's second pass, 30 seconds after the first.
- Left alone: the end-to-end steps, which rerun the pass and wait out the clock already (story 6.10), and the prune suite, which sends nothing it has just queued.

## Review Triage Log

One blind reviewer on Opus 5.6 (2026-12-23), on the first version of this change. It found nothing wrong in what the tests now do; what follows is what they missed.

| # | Finding | Verdict | Evidence | Route |
|---|---------|---------|----------|-------|
| 1 | The worker shutdown test has the same flake, and the plan does not mention it | medium | With every claim's clock 2 seconds behind, it times out waiting for the email | patch |
| 2 | A claim that runs late now goes unnoticed | medium | With the claim made 30 seconds late, nothing in the two files failed | patch: a new test |
| 3 | Nothing checks that the helper works | low | It replaces a method on a shared object. If that stopped working, the random failures would return with no hint why | patch |
| 4 | "Still due, not leased" is looser than it needs to be | low | It allowed any row due within two seconds. An untouched row is now a minute overdue | patch |
| 5 | "Due at once" is checked for incident updates only | false | One insert writes both kinds, `insertPending` in `delivery.repository.ts`, so a mistake there shows in either | reject |
| 6 | The suites' headers do not name the helper or the new breaks | low | True | patch |
| 7 | AGENTS.md does not warn that a row stamped `now()` may not be due yet in the next transaction | low | True, and the next test that queues and then claims would bring the problem back. This change is tests only (owner), so the owner is asked whether to add a sentence | ask |
| 8 | The Approach says "whatever these suites queue", and in the queue suite one test does it | false | The notes above say exactly which. Nothing is hidden: the queue suite's other tests claim nothing | reject |
| 9 | The plan gives expected results, not actual ones | low | True until the work was done. See below | patch |

## Verification

- `pnpm run check` passes. `pnpm run test` without `.env`: 501 of 501. `pnpm run test:e2e`: 12 of 12 scenarios.
- The whole integration suite, three times on the PC whose clock jumps: 900 of 900 each time. A recorder ran for five minutes of the last two, and the clock jumped back 11 times, by up to 193 ms.
- In throwaway copies where every claim's clock runs 2 seconds behind: 30 of the 53 tests in the two files fail as they were, and none of the 54 as they are now. The worker shutdown test fails as it was, and passes now.
- 25 breaks of the application's code, each in a copy, and each failed the test meant for it: the ones named at the top of `send-queued-email.integration.test.ts`; the helper left out; a claim that ignores the due time, and one that comes 30 seconds late; no lease; no wait before a retry; no budget; a pass that does not queue; and a delivery due an hour late, which "owes each confirmed subscriber a posted update, and announces each row by ids" catches.
