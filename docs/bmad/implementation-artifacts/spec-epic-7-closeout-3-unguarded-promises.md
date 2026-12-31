---
title: 'Epic 7 close-out 3: tests for six unguarded promises'
type: 'chore'
created: '2026-12-31'
status: 'done'
baseline_commit: 'c3587ce53eaf17feb0348d99375607913e1a8e46'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Before the retrospective of an epic, every criterion of every story has a test that would fail without it (owner, Epic 9). A reader went through the 132 criteria of Epic 7. Six of them have a part that no test guards: the code was broken there on purpose, and the tests that could notice it still passed. The code itself is right today.

**Approach:** One test, or a few more assertions, for each of the six (owner, 2026-12-31). No code of the product changes.

| Criterion | What nobody would have noticed | The test |
|---|---|---|
| 7.1-8 | `ai:check` no longer sends the incident that is made up in its code | `src/ai-check.spec.ts`: the message with the incident, word for word |
| 7.3-12 | the tests' clock begins on the same day in every run, or on a day that is not in the future | `src/shared/testing/clock.spec.ts`, new |
| 7.11-4 | the name rules of 7.10 hold for uptime only ("the API service" finds "API", and `%`, `_` and `\` are characters like others) | `answer-question-records.integration.test.ts`: both searches, and maintenance too where white space and accents are tried |
| 7.13-5 | a newer organization gets its digest before one that has existed longer | `due-maintenance.integration.test.ts`: the order of `listOrganizationIds`; `prune-ai-drafts.integration.test.ts`: the worker's own pass follows it |
| 7.13-7 | after a failure without a call the next try comes at once, instead of an hour and then a day later | `worker-ai-pass.integration.test.ts`: the time of the next try, and a pass one millisecond before it |
| 7.14-2 | the worker's own pass, which is for everybody, no longer deletes old counts | `prune-ai-drafts.integration.test.ts`: a pass without `orgIds`, on a bus that only notes what it is told |

Two more things come with it, both approved on the same day:

- **README**, first paragraph: "Human-gated AI assistance is planned." becomes "Human-gated AI assistance is built in and uses your own Azure AI Foundry key."
- **`deferred-work.md`**: the entries on the mail server's error codes and on the slow public page wait for Epic 8.

**Never:** a change of the product's code, of a migration or of `docs/genesis/`.

</frozen-after-approval>

## Review Triage Log

First round, 2026-12-31: a blind review, one for edge cases and one for gaps in the tests, each by Claude Sonnet 5.6.

| # | Finding | Verdict | Route |
|---|---|---|---|
| 1 | The test of `ai:check` does not look at what stands after the incident's line (all three) | Right | patch: the whole message is compared |
| 2 | It does not compare the message with the instructions either (blind, edge) | True | reject: that one is a constant without data, and a test of its shape exists |
| 3 | The clock may take its days from one year (gaps), or from the next hundred years (blind), and nine of ten runs pass | Right | patch: at least 18 different years, none before 2100 |
| 4 | A start that is the same in every run passes, because the test sees one process only (edge) | Right | patch: half of the clocks come from a file that is loaded anew each time |
| 5 | Nothing checks that `days` gains a day that `on`, `at` or `nextDay` shows (blind) | True | reject: not one of the six promises. Counts that a suite left behind would lie on far days that nobody else takes |
| 6 | The head of `prune-ai-drafts.integration.test.ts` still says that every pass is for the test's own organizations (blind) | Right | patch |
| 7 | AGENTS.md forbids a new test an unscoped pass (blind) | The rule protects other suites' rows. This pass gets nothing but a bus that does nothing, so using anything else of the app would fail | reject: `send-queued-email.integration.test.ts` runs an unscoped pass on a bus that only notes, too |
| 8 | The README does not say how to give the key, nor that AI is optional (blind) | It does say, under "Current status", that an organization switches AI on and which settings it needs. How to set them stands in `.env.example` | reject: the owner approved these words |

Second round, the same day: another Claude Sonnet 5.6 read the repaired change.

| # | Finding | Verdict | Route |
|---|---|---|---|
| 9 | The test of 7.14-2 fixes the order of all commands, so a harmless change would fail it, and it gives no stop signal, which the worker does | Right | patch: it looks at the deletion of counts alone, in a pass with a signal |
| 10 | Only the list of organizations is tested for 7.13-5, not that the worker's pass follows it | Right | patch: a test of the pass for everybody |
| 11 | The reason of number 7 named a test that visits nobody | Right | patch: another example |
| 12 | The chance in the test of 7.3-12 was measured too low | Right: 1 in 673,832, computed | patch |
| 13 | The new head of `prune-ai-drafts.integration.test.ts` is wrong: every pass deletes everybody's old counts | Right | patch |
| 14 | A comment in the test of names says "or" where the last try leaves both words out | Right | patch |

## Implementation Notes

- **A seventh gap was reported and is none.** 7.6-3 promises that a post with `aiDraftId` and a message of `null` is refused. Where GraphQL lets `null` through, "writes nothing: 1: a post without a message" fails. Over REST `null` becomes an empty text, and that one is tested.
- **7.1-8** repeats the incident in the test instead of importing it. Whoever changes what is sent to a paid model then changes the test too.
- **7.3-12** takes 20 clocks. Ten of them come from a file that is loaded anew each time, as another run would load it, so a fixed start or one that a run computes once is noticed too. They fall into at least 18 different years. By chance that fails about once in 670,000 runs.
- **7.13-5** gives the organizations ids and an order of storing that both contradict their age. Two of them are equally old, so the second sort key is seen as well.
- **7.14-2** never touches another suite's rows: the pass gets the real list of organizations and a bus that does nothing. No visit reports a sent call, so the pass goes on to all of them, and the test for 7.13-5 sees in which order.

**Deliberate breaks.** 28, each in a copy of the project, and each made the right test fail. Six of them are the ones that nothing noticed before:

- `ai:check` sends "Say hello" and no incident; another title; a second message; something after the incident.
- A clock that begins today, on one fixed day, in the past, in one year, within 71 years from now, on a day that a process chooses once, or on the same days in every run.
- The tries of a name are left out in both searches, for incidents only, or for maintenance only; other white space is taken as it is for maintenance.
- The newest organization first; by id; without the second sort key; in no order. The pass takes the list from its end, or visits nobody.
- The next try at once; after an hour both times; after a day both times; one millisecond early.
- Old counts are deleted only in a pass for named organizations, or in one without a stop signal; with other days than the setting.

**Checks.** Everything that story rule 8 lists passed three times: on the first version, after the first reviews, and on the final code. The last time it was 1,321 unit tests with and without `.env`, 1,566 integration tests, 12 end-to-end scenarios, `auth:schema:check` and `test:compose`.
