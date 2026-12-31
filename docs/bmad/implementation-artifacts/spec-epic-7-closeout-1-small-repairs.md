---
title: 'Epic 7 close-out 1: small repairs and faster tests'
type: 'chore'
created: '2026-12-31'
status: 'done'
baseline_commit: '2e3fb6f5ca00d11cb202f6027f5c76be19a981e1'
route: 'oneshot'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Epic 7 left 16 entries in `deferred-work.md`. Five of them are small and worth doing before Epic 8: one test file holds up every full run, one test fails now and then on a busy computer, no test notices a route that lets a caller name another organization, a mail server's long error codes never reach the log, and an AI draft takes seconds for an incident with thousands of notes. The README still says that AI is not built.

**Approach:** Seven repairs in one pull request, kept together by the owner's word (2026-12-31). The secrets filter follows as a second one, and the other nine entries wait for Epic 8 (owner, 2026-12-31).

1. **The slowest test file in three.** The blocks "Story 7.13: the AI loop of a spawned worker" and "Story 6.7: shutdown and the dispatch budget in a spawned worker" move out of `src/worker-lifecycle.integration.test.ts` into `src/worker-lifecycle-ai.integration.test.ts` and `src/worker-lifecycle-dispatch.integration.test.ts`.
   - Titles and tests stay word for word: 23 tests before in one file, 23 after in three.
   - What more than one of the three needs moves to `src/shared/testing/worker-lifecycle.ts` and is not copied: the organizations, the child's environment, the heartbeat file, the waits, starting and ending a child. What only one needs stays with it.
   - The cleanup closes the app and the pool in a `finally`, so a deletion that fails cannot leave a suite hanging (entry 588 asks for that wherever a suite is touched anyway).
2. **The test that measures time** (`clean-prompt-text.spec.ts`, "takes a text four times as long under eight times as long") measures the process's own time with `process.cpuUsage()` and no longer the clock. The bound stays. It still fails for a rule whose time grows with the square of the text.
3. **The guard for the organization**, in `authenticated-surface.spec.ts`. REST keeps unknown fields and the later of two properties wins, so with `{ orgId: context.orgId, ...req.query }` a caller would choose the organization with `?orgId=`. In every operation that is not public by design:
   - what goes to the command or query bus is one object literal in the call, `execute(creator({ ... }))`;
   - it holds `orgId: context.orgId`, and `userId` only as `userId: context.userId`;
   - nothing is spread after these two or after any other value that is read from `context`. Every spread counts as the caller's, whatever its name.
   - Any other shape fails, because the spec cannot read it. So does an operation that hands nothing to a bus. One does so today and is named: the subscription `organizationEvents`, which takes no argument.
4. **The mail server's error codes.** `smtp-email-sender.ts` passes a code of up to 64 characters on, as the AI adapter does, and not 32. So `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` (33) is named. 65 characters are still `EUNKNOWN`.
5. **The slow draft.** `latestPublicEntries` takes the incident's 20 latest entries that are not at `draft`, and asks `publicTimelineEntry` for those only. What is public is always the end of the timeline, so the result is the same for every incident, confirmed or not. The rule itself stays in `public-page-sql.ts` and is not changed.
6. **The README** says what is built, in the words that the owner approved on 2026-12-31.
7. **`deferred-work.md`:** RESOLVED for the five, the owner's decision with its date for each of the nine that wait, and entry 580 corrected: 26 settings and not 4, and two more of them delete data.

**Never:** a migration, a change in `docs/genesis/`, another test's title or assertion, a change of `publicTimelineEntry` or of what a prompt holds.

</frozen-after-approval>

## Review Triage Log

First round, 2026-12-31: a blind review, one for edge cases and one for gaps in the tests, each by Claude Sonnet 5.6. Before the build another one checked the plan.

| # | Finding | Verdict | Route |
|---|---|---|---|
| 1 | Item 4 changes nothing: nodemailer overwrites Node's code before the sender sees the error (blind) | Right, tried against real TLS servers: `ESOCKET` each time, with both limits | Item 4 is left out, see the notes |
| 2 | A value under another name than `context`, such as `role`, can be spread over; so can a quoted or computed key replace `orgId` (blind, edge) | Right | patch: whatever is spread stands before every named property, and only plain names can be read |
| 3 | `context` could be built from the request (plan check, edge) | True of any code | reject: nobody writes that by accident, and the guard is for accidents |
| 4 | Nothing checks why `Subscription.organizationEvents` may do without a bus (blind) | True | reject: the field declares no argument in the SDL, so GraphQL refuses one. Whoever adds one changes the schema in the same step |
| 5 | `stop()` skips the organizations when the step before fails, and the pool when the app does not close (all three) | Right, the hook before it caught each step | patch: every step is taken, the failures are reported at the end |
| 6 | No test fails if the slow query comes back (blind, gaps) | True | reject: the owner wanted the figures here and no test. One that counts the rows read would depend on the plan that Postgres chooses. The comment at the query says why it has this form |
| 7 | The public page, the feed and the email scan ask the same rule of every entry (blind) | Right for the page and the feed, and older than this change. With 5,000 entries at `draft` and 5,000 after them in one open incident the page takes 3 to 4.5 s. The email scan asks it of new entries only | defer, with the figures. It needs thousands of entries in one incident, which only members write |
| 8 | The other tests with a time limit still go by the clock (blind) | True | reject: they took at most 0.19 s of their 2 s during a full run |
| 9 | `process.threadCpuUsage()` counts the test's own thread only (plan check, blind) | Compared on a busy computer, 39 rounds each | reject: neither failed, and the thread's worst was higher (8.8 times against 7.3) |
| 10 | The first paragraph of the README still says "Human-gated AI assistance is planned." (blind, edge) | Right | The owner approved the words of four places, and this is a fifth: asked with the pull request |
| 11 | The README does not say how AI is switched on (blind) | True | reject: these words are the owner's too. `.env.example` explains the settings |

## Implementation Notes

- **Why not `confirmedIncident`** (item 5). `deferred-work.md` suggested to ask it once for the whole incident. Tried on 2026-12-31 with 5,000 notes: that makes a dismissed draft fast (4 ms), but a confirmed incident still takes 3.5 to 8 seconds while Postgres has no statistics or old ones, because it sorts all entries first and asks the rule for each. `is true` around the rule did not help either.
- **Time of the new form,** beside 200,000 other entries, in the worst of six incidents with 5,000 or 10,000 entries (three tries each): 150 ms where the tables were never counted, 134 ms where they were counted while empty, 24 ms where they were counted. Before: up to 8.2 s, 7.0 s and 1.6 s. In each state the rows were those that a plain JavaScript reading of the rule gives.
- **Item 4 is left out.** The Intent says that a code of up to 64 characters is passed on. That would change nothing. Tried on 2026-12-31 with servers whose certificate is unknown, expired or wrong, by STARTTLS and by TLS from the start: nodemailer 10.0.16 puts its own `ESOCKET` over Node's code, also over one of 31 characters. What would help has to read the error's message, which story 6.2 forbade because it can quote the recipient. So the entry in `deferred-work.md` says this now and stays open, and `smtp-email-sender.ts` and its spec are as they were.
- **Stricter than the Intent** (item 3). Nothing may be spread after any named property, not only after one that is read from `context`. All 86 objects of today keep to it, the rule is shorter, and an id from the path cannot be replaced by the body either.
- **One test more** (item 5): "gives only what is public, where more than 20 entries are not".
- **The time of the test in item 2.** On a busy computer (39 rounds) the clock failed once, with 15.5 times, the process's own time never, with 7.3 at most. A rule that is really slow (`/a[^]*?\u0000/g`) took 8.4, 14 and 16 times as long and failed it each time.
- **The three lifecycle files.** Tried in copies with nothing else running, a run of all integration tests took 227 s with one file and 165 s with three. The last run of this change took 193 s, with the other checks beside it. All 1,562 pass in 92 files, 23 of them in these three. The tests and their titles are the same word for word, and the hooks are new. `stop()` was tried with a first step that throws: the organization and its user were gone afterwards, and the failure was reported.
- **Connections to Postgres:** 79 of 100 at most, in a full run as `pnpm run test:integration` starts it, on a computer that runs 21 files at once.
- **Breaks tried on 2026-12-31:** 36, and each made the right test fail. 12 change a real route or resolver (another order for `orgId` and for `userId` on both surfaces, an object that cannot be read, a helper beside the operation), 8 the guard's own rule, 6 the query (the rule left out, entries at `draft` let in, another incident's entries, the oldest ones, 19 and 21 of them), 4 the worker's shutdown and its warning, and 1 is the slow rule. The other 5 are older breaks of story 7.13 whose tests moved.
