---
title: 'Story 7.13: Write the weekly digest on Mondays'
type: 'feature'
created: '2026-12-30'
status: 'done'
baseline_commit: 'a3d3dd4f587915dffa1ad20a0a33fda703f39544'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
  - '{project-root}/docs/bmad/implementation-artifacts/spec-7-12-draft-a-weekly-digest-on-request.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** An organization can switch the weekly digest on since story 7.2, but nothing writes it. Somebody has to ask for each one.

**Approach:** A fourth loop of the worker writes last week's digest for each organization that switched it on, with the facts, the instructions and the shape of story 7.12. It is stored as a draft without a person, sent to nobody and published nowhere. A new table remembers how far the worker is with each organization.

## Boundaries & Constraints

**Always:**

*When a digest is due*
- **The week** is the latest one, Monday to Sunday in UTC, that has ended. Only that one counts. One reading of the application's `clock` for each visit decides everything about dates, and neither the time zone of the process nor that of the database session changes anything.
- **Due** means all of this: the digest is switched on, and was before the week ended (switched on at Monday 00:00:00.000 is too late); the week's uptime is `complete` (`weekUptime` of 7.12: 01:00 UTC on Monday at the earliest); and the organization's row is missing, or belongs to an earlier week, or belongs to this week, is not finished, and its next try may start. A row of a later week means not due.
- The switch is read at each visit, and the time at which it was last switched on decides. AI switched off means the digest is off (DOMAIN).

*One visit to an organization*, in this order:
1. On a server without AI, nothing is read and nothing happens.
2. In one read-only transaction: is a digest due? If not, the visit ends.
3. If the row is missing or belongs to an earlier week, the week is **taken up**: the row gets this week, 0 tries and a next try that may start now. Of two passes only one does this.
4. If the row already has 3 tries, the week is finished, with an `error` line and without a call. That happens when a worker died during the third call.
5. The week is read in one snapshot. If nothing happened in it (7.12's rule), it is finished without a call.
6. The prompt is built, the gate counts, records the try and sends, and the answer is made into a digest as in 7.12.
7. In one transaction the digest is stored and then its week is finished. If finishing changed no row, neither is stored. The event `ai.weekly_digest_drafted` follows once, after the commit.

*Tries*
- **At most three for a week.** The second may start 1 hour after the first, the third 24 hours after the second.
- **The try is recorded in the transaction that counts the call**, before the call is sent. So a worker that dies during a call has used that try, and of two passes at the same moment one makes the call, and the other changes no count.
- **Every failure from step 5 on is one try**, also one before the call, such as a prompt that cannot be built. A try is never recorded twice. Three things are none: a call that a limit refused, a try that another pass has just made, and AI switched off meanwhile.
- After the third failure the week is finished and logged at `error`. Each of the two lines about giving up is written only by the visit that finished the week.
- A failed call before the third writes no line of the visit's own: the gate's "AI call" line at `warn` names it. "AI pass failed for organization" is for a failure without a call.
- **The content filter** of the provider, on the prompt or on the answer, finishes the week at once, whichever try it is, with an `error` line of its own.
- A finished week is never tried again.

*The calls*
- **The worker has a count of its own**, in place of a person's. The organization's and the server's go up too. Its limit is half of `AI_DAILY_CALLS_TOTAL`, rounded up (ARCHITECTURE 5.7).
- **The gate stays the only way to the provider.** A call without a person must hand the gate the function that records the try, so none can skip it. The counts are always taken in one order: person or worker, organization, server, and then the try.
- What a member is told when a call fails does not change, also when the content filter was the reason.

*The pass*
- It runs every `AI_PASS_INTERVAL_MS`, never twice at once in one process. It visits the organizations in turn, the oldest first, and ends when **one call was sent**, when **5 seconds** have passed, when every organization was visited once, or when the worker is told to stop.
- The 5 seconds are measured with `performance.now()` and looked at between two visits, so each pass makes at least one visit. The next pass goes on after the organization that was visited last. If that one is gone, and after a restart, it begins with the oldest.
- **A limit never ends the pass.** An organization at its own limit does not hold up the next one. When the worker's or the server's limit is reached, the pass still goes on: it takes up weeks and finishes the quiet ones, but sends nothing.
- One organization's failure is logged with its id, and the pass goes on. **The pass fails** only if the organizations cannot be listed, or if it sent no call and every organization it visited failed. A provider that is down never makes it fail.
- An error after the call was sent, such as a digest that cannot be stored, is logged and still ends the pass, because its call was sent. If the organization was deleted meanwhile, nothing is logged.
- **Two workers** side by side are held apart by the table and the counts, not by a lock of their own.

*A week without a digest*
- When a week is taken up and the row shows that the week before it was not finished, that is logged once at `warn`, if the digest was on before that earlier week ended. It is not repeated with the next pass.
- An organization without a row gets no such line, so there is none on the first Monday after the update.

*Settings and the worker*
- `AI_PASS_INTERVAL_MS`: a whole number, 60000 by default, 1000 to 2147483647. Compose gives it to the api and the worker.
- **Boot refuses** (api, worker and health check, which read the same settings) an `AI_PASS_INTERVAL_MS` that is not below `WORKER_PASS_OVERDUE_MS`. With an AI endpoint and key it also refuses an interval and an `AI_CALL_TIMEOUT_MS` that together leave less than 10000 below it. Exactly 10000 is allowed.
- The loop is called `ai` in the worker's health record.
- **Shutdown:** the pass begins no other visit. The worker waits for the pass before it closes the app, so the call in flight ends, and its digest is stored.
- The worker always asks for the real provider. Only the test process can put a fake one in its place, through an argument in code and never through a setting.

*Secrets in a prompt* (deferred-work.md; for every AI feature)
- Every blank within a line counts as a space or a tab does now: the no-break space of a web page, other widths of space, and the zero-width space (U+200B).
- A label of two words, such as `api key`, may have several blanks between them.
- A secret on the line below its label still goes through, as it does today (Known).

**The words.** None of them is shown to a member but the first.

| Where | Was | Is now |
|---|---|---|
| `requestedByUserId`, in Swagger and in the SDL | Who asked for the draft. Null once their account is deleted. | Who asked for the draft. Null for a weekly digest that WatchDog wrote by itself, and once their account is deleted. |
| Refusal at boot | (new) | With an AI endpoint and key, WORKER_PASS_OVERDUE_MS (120000) must be at least 10000 more than AI_PASS_INTERVAL_MS (60000) and AI_CALL_TIMEOUT_MS (55000) together |
| Refusal at boot, the sentence of the other loops | (new for this interval) | WORKER_PASS_OVERDUE_MS (60000) must be greater than AI_PASS_INTERVAL_MS (60000) |
| Log, `error`, with `orgId` and `weekStart` | (new) | weekly digest given up after its third try |
| Log, `error`, with `orgId` and `weekStart` | (new) | weekly digest given up: the content filter refused it |
| Log, `error`, with `orgId`, `weekStart` and the error | (new) | weekly digest could not be stored |
| Log, `error`, with `orgId` and the error | (new) | AI pass failed for organization |
| Log, `warn`, with `orgId` and the `weekStart` of the week that has none | (new) | a week ended without its weekly digest |
| `.env.example`, below `AI_CALL_TIMEOUT_MS` | (new) | How often the worker looks for weekly digests to write, in milliseconds: a whole number, 1000 to 2147483647, and below WORKER_PASS_OVERDUE_MS. With the endpoint and the key set, this and AI_CALL_TIMEOUT_MS together must also leave at least 10000 below it, or WatchDog does not start. So with the defaults AI_CALL_TIMEOUT_MS can be at most 50000. |
| `.env.example`, after "... or not whole." of the limits | (new) | The worker's weekly digests take at most half of AI_DAILY_CALLS_TOTAL, rounded up. |
| `README.md` (68), what the worker runs | ... uptime rollups, retention and notification emails. | ... uptime rollups, retention, notification emails and the weekly AI digests. |
| `README.md` (167), the module `ai` | ..., weekly digests, reads of all three, ... | ..., weekly digests on request and on Mondays, reads of all three, ... |
| `AGENTS.md`, after the sentence on `runNotificationPass` without `orgIds` | (new) | `runAiPass` without `orgIds` takes up and finishes the weeks of other files' organizations, and can write a digest for one. |

**Known, and accepted:**
- On the day of the update, an organization that switched the digest on before last Monday gets last week's digest within minutes, on any weekday.
- With AI set up and `AI_CALL_TIMEOUT_MS` above 50000, api and worker refuse to start after the update, until that value or the new interval is lowered. Compose does not pass `WORKER_PASS_OVERDUE_MS`.
- A server that sets `WORKER_PASS_OVERDUE_MS` to 60000 or less must set a lower `AI_PASS_INTERVAL_MS` too, with or without AI, or it does not start. The message names both.
- Compose gives the worker 90 seconds to stop. With an `AI_CALL_TIMEOUT_MS` above about 80000 a call can be cut off, which costs a try.
- A visit that has begun when the worker is told to stop ends normally, also with its call. The part before the call takes milliseconds.
- One person with many organizations can use up the worker's share (decision D11), and people can use up the server's calls early on a Monday. Digests that are left over follow on the next days, or are logged at `warn`.
- While the worker's or the server's limit is reached, each pass still reads the weeks that are due and is refused, until midnight UTC. That is at most 5 seconds of one connection in each minute.
- If the worker dies between the filter's answer and the finishing of the week, that try counts like any other failure, and the prompt is sent once more.
- If a call for the old week still runs when a second worker takes up the new week, its digest is not stored.
- With `ROLLUP_RETENTION_DAYS` of 6 or less no week is ever complete, so there is no Monday digest and no line about it. With 7 there is one only on the Monday itself.
- A worker that is started again on a Monday begins with the oldest organization. Finished weeks cost it one short visit each.
- A digest that a member asked for stays beside the worker's. Each is a call of its own.
- A secret on the line below its label, as in `Password:` with `hunter2` under it, still reaches the AI, as it does today. The plan's checker showed that a rule which simply reads on takes the next label for the value (`secrets:` with `token: abc123DEF` below it), and so lets through what is taken out today. It gets a job of its own (deferred-work.md).

**Never:** no email, approval step or publication. No deletion of drafts, digests or counts, and nothing prepared for it (story 7.14). No digest of an older week that was missed. No other instructions to the AI and no other content than 7.12's. No AI call because a monitor failed (decision D4). No change in `docs/genesis/`, and none to an applied migration. No new operation in REST or GraphQL.

## I/O & Edge-Case Matrix

The example week runs from Monday 2026-12-21 to Sunday 2026-12-27. Unless a row says otherwise, the digest has been on for a month, the week has an incident, and its uptime is counted.

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| MONDAY | Pass on Monday 2026-12-28 at 01:00, and again | One draft, `weekStart` 2026-12-21, no person; one call; worker, organization and server count 1, no person's; one event; no email. The second pass changes nothing | N/A |
| MEMBER_ASKED_FIRST | A member's digest of the same week exists | As MONDAY; two drafts, the member's unchanged | N/A |
| THE_CLOCK | Sunday 23:59:59.999; Monday 00:59:59.999; 01:00:00.000; Wednesday | The week before (finished: nothing); nothing; the digest; the digest | N/A |
| SWITCHED_ON_LATE | On since Sunday 23:59:59.999, since Monday 00:00:00.000 | The digest; nothing until the next week | N/A |
| SWITCHED | Off; AI off; off and on again on Tuesday, before the digest was written | Nothing; nothing; nothing for this week | No `warn` for it next Monday |
| UPTIME | No progress of the uptime; progress on Saturday; the week partly deleted (`ROLLUP_RETENTION_DAYS`) | Nothing, and no row | N/A |
| QUIET_WEEK | Nothing happened | Row finished, 0 tries, no call | N/A |
| LATER_ROW | The row belongs to the week after (the clock was set back) | Nothing, row unchanged | N/A |
| TWO_DUE | An older and a newer organization | First pass: the older one's. Second pass: the newer one's | N/A |
| TURN | Three organizations, no time left (budget 0) | Each pass visits one, in turn; after three passes all were visited | N/A |
| LAST_ONE_GONE | The organization visited last was deleted | The next pass begins with the oldest | N/A |
| PROVIDER_DOWN | Fails, takes too long, answers nonsense or without a `summary` | One try, nothing stored; again after 60 minutes, not after 59:59.999; then after 24 hours, not before; then finished | One `error` "given up after its third try", and no fourth call |
| WORKER_DIES | Killed during the first call; during the third | One try, the next an hour later; the week is finished by a visit an hour later, without a call | As above |
| NO_PROMPT | The prompt cannot be built, or the week cannot be read | One try, no call, no count; the pass goes on to the next organization | "AI pass failed for organization" |
| CONTENT_FILTER | HTTP 400 with the code `content_filter`; that finish reason; on the first and on the second try | Finished at once, never sent again | One `error` "the content filter refused it", and not the other line |
| NOT_STORED | The digest cannot be stored; finishing the week fails | Neither is stored, one try, no event; written an hour later | "weekly digest could not be stored" |
| OVERTAKEN | The week was finished, or tried again, by another worker while this one's call ran | This one's digest is not stored, and no event is sent | "weekly digest could not be stored" |
| ORGANIZATION_GONE | Deleted during the call | Nothing stored, the pass completes | No `error` line |
| LIMITS | The organization's, the worker's or the server's is reached | No call, no try, no count changed, however often; the row stays open; the pass goes on; the digest follows on the next UTC day | N/A |
| SHARE | Total 100, 5 and 1 | The worker makes at most 50, 3 and 1 calls. With 100, a person's request goes through at the worker's limit, and 50 calls of people do not stop the digests | N/A |
| WEEK_LOST | Monday 2027-01-04. The row is of 2026-12-21 and not finished; it is still of 2026-12-14, finished or not; a second pass; a limit that refuses the new week's call; the row of 2026-12-21 is finished; there is no row | One `warn` with `weekStart` 2026-12-21; the same; no other; still only one; none; none | N/A |
| TWO_PASSES | Two passes, and two worker processes, at the same moment | One call, one try, one draft; each count is 1 | N/A |
| ONE_FAILS | One organization always fails; all visited ones fail without a call; the list cannot be read | The others get theirs, and the pass completes; it fails; it fails | Logged with the id |
| STOP_BETWEEN | Told to stop while an organization without a due digest is visited, a due one behind it | No call | N/A |
| STOP_DURING_CALL | SIGTERM during a call, a second due organization behind it | The worker waits, stores the digest, leaves the second one, and ends by itself with code 0 | N/A |
| MONITOR_FAILS | A monitor opens a draft incident, AI and the digest on | No AI call | N/A |
| NO_AI_ON_SERVER | No endpoint and key, digests due | No row, nothing read, the pass completes | N/A |
| BOOT | Overdue 60000 and interval 60000; with AI: 120000, 60000 and 50000; and 50001; without AI: 50001 | Refused; starts; refused; starts | The sentences above |
| TWO_ORGANIZATIONS | Rows and drafts of both | Neither sees the other's | N/A |
| SECRETS | `password:` and `Bearer` with U+00A0, U+202F, U+2003, U+3000, U+200B; `api` + tab, no-break space or two spaces + `key: abc123DEF`; each as plain text and inside JSON | Not in the prompt | N/A |
| NO_SECRETS | `token:` + U+00A0 + `expired`; `api key` in a sentence without a value; `Password:` with a harmless sentence on the next line | Unchanged | N/A |

</frozen-after-approval>

## Code Map

- `src/worker.ts` -- `startLoop` (579), the loops' names (52), `createWorkerHealth({ loops })` (660), `stopClaiming` (687), the shutdown's `inFlight` (731), `runNotificationPass` as the pattern of a pass with `orgIds`, a budget and a signal. `dispatchTurn` (383) counts passes; the new pass keeps the id of the organization visited last instead. The comment above `startWorker` says "Three loops".
- `src/modules/ai/commands/draft-weekly-digest/draft-weekly-digest.handler.ts` -- the pattern: read, judge, build, call, store, emit. Its `.prompt.ts` and `.answer.ts` read no database and import only `domain/` and `shared/`.
- `src/modules/ai/domain/digest-week.ts` -- `latestEndedWeek`, `weekUptime`. `src/modules/ai/database/week-history.repository.ts` -- `refreshedThrough(tx)`, `find(tx, week)`.
- `src/modules/ai/application/ai-call-gate.service.ts` -- `call`, `count`. The gate turns each `LlmProviderError` into `AiUnavailableError`; the content filter has `error.code === 'content_filter'` both ways (failure `http-status` and `finish-reason`). `stop()` runs in a `preClose` hook (`src/server/index.ts`, about 335), so `app.close()` ends a running call.
- `src/modules/ai/database/ai-usage.repository.ts` -- `count` knows the scope `worker` (scope id empty).
- `src/modules/ai/domain/ai.errors.ts` -- `LIMIT_OF` needs an entry for `worker`, which nobody reads. The error handlers send only `message`, `error` and `statusCode` of an `ExceptionBase`, so a subclass of `AiUnavailableError` changes nothing for a caller.
- `src/modules/ai/application/ai-draft-store.service.ts` -- opens its own transaction; it needs a way to do one thing more in it. `NewAiDraft` has `requestedByUserId: string` (`src/modules/ai/domain/ai-draft.types.ts`, 131).
- `src/modules/ai/infrastructure/unavailable-provider.ts` -- `isAiAvailable(llmProvider)`.
- `src/shared/db/tenants.ts` -- `listOrganizationIds()`, the oldest first.
- `src/config/ai-env.ts`, `src/config/worker-intervals.ts`, `src/config/env.ts` -- `assertWorkerIntervals(env)` runs before `resolveAiSettings(env)`. The 10-second rule needs `ai.foundry`, so it comes after it.
- `db/migrations/20261225120000_create_ai_settings.sql` -- the pattern. The latest migration is `20261229120000`.
- `src/shared/testing/` -- `worker-process.ts`, `clock.ts`, `llm.ts`, `ai.ts` (its counts do not know `worker`), `ai-drafts.ts`, `fixtures.ts`, `events.ts`, `logs.ts`, `tenant.ts`, `transactions.ts`, `child-env.ts`. An incident in the test data needs an update, or nobody confirmed it and the week counts as quiet.
- Tests that state today's behaviour and change on purpose:
  - `src/config/compose-shared-settings.spec.ts` passes again once Compose has the setting; `src/config/worker-intervals.spec.ts` (one value more);
  - `src/server/graphql-ai-call-limit.spec.ts`: names this one handler, which has no mutation; `src/server/real-ai-provider.spec.ts`: this handler may ask whether there is a provider;
  - `src/shared/db/foreign-table-allowlist.spec.ts`: `ai` owns `ai_digest_progress`;
  - `src/modules/ai/read-ai-drafts.integration.test.ts` (52): the words of `requestedByUserId`;
  - `src/worker-health.integration.test.ts`, `src/worker-lifecycle.integration.test.ts`, and "does not listen in the worker" in `src/shared/realtime/notify-listener.integration.test.ts`: a short `AI_PASS_INTERVAL_MS` beside each short `NOTIFICATION_PASS_INTERVAL_MS`.

## Tasks & Acceptance

**Execution:**
- [x] `src/modules/ai/domain/clean-prompt-text.ts` and its spec -- the blanks. By a second worker, because nothing else touches these files.
- [x] `db/migrations/20261230120000_create_ai_digest_progress.sql` -- as in DOMAIN, RLS enabled and forced, the standard policy; down drops it.
- [x] `src/modules/ai/commands/draft-weekly-digest/draft-weekly-digest.{prompt,answer}.ts` and specs -- move to `src/modules/ai/domain/weekly-digest-{prompt,answer}.ts`, with no other change.
- [x] `src/modules/ai/domain/` -- a pure rule with a spec: is a digest due, must its week be taken up, and is a week lost; from the settings, the row, `refreshedThrough`, the retention and `now`. The error for the content filter. `requestedByUserId` may be null.
- [x] `src/modules/ai/database/ai-digest-progress.repository.ts` (new) and `src/modules/ai/index.ts` -- find, take up, record a try, finish. Each write names the state it expects in its `where` and says whether it changed a row (Design Notes).
- [x] `src/modules/ai/application/ai-call-gate.service.ts`, `ai-draft-store.service.ts` -- a call without a person, with the function that runs in the counting transaction; the store's function that runs in its transaction.
- [x] `src/modules/ai/commands/write-due-weekly-digest/write-due-weekly-digest.handler.ts` (new) -- one visit; says whether a call was sent. No route, resolver or schema.
- [x] `src/config/ai-env.ts`, `worker-intervals.ts`, `env.ts` with specs, `.env.example`, `docker-compose.yml` (both services), `docker-compose.backplane.yml` (`'5000'` for the worker, and its comment names three loops).
- [x] `src/worker.ts` -- `runAiPass(app, logger, { orgIds, budgetMs, signal })`, the loop, the health record, the shutdown, `startWorker({ orgIds, prepare })`.
- [x] Tests that need more than their row says: one uses a clock that moves past an edge at each reading; TWO_PASSES holds the worker's `ai_usage` row locked until both wait for it.
- [x] `src/shared/testing/worker-process.ts` -- the fake provider and a fixed far `clock` for a spawned worker; `src/shared/testing/ai.ts` -- the worker's count.
- [x] `src/worker-ai-pass.integration.test.ts` (new) -- the matrix, with passes for the test's own organizations. `src/worker-lifecycle.integration.test.ts` -- STOP_DURING_CALL, WORKER_DIES with a real process, TWO_PASSES with two processes, and `runAiPass` in the test of the failed discovery. `src/modules/ai/ai-call-gate.integration.test.ts` -- the worker's count. The tests named in the Code Map.
- [x] `src/modules/ai/dtos/ai-draft.response.dto.ts`, `README.md`, `AGENTS.md` -- the words above.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- the first two entries for this story get `RESOLVED by story 7.13: ...`. The third (connections, and suites that never end) gets "a job of its own" as target, with what was tried: `--test-force-exit` ends such a run but reports success, and `--test-timeout` does not end it. New, with a job of its own as target: a secret on the line below its label goes through, with what a rule for it must respect: the next line can itself begin with a label, or with a list mark (`- hunter2`), and an ordinary word there must stay.

**Acceptance Criteria:**
- Given the migration, when it runs up, down and up again, then the table is DOMAIN's, and two organizations never see or change each other's row.
- Given the same week, when a member asks for a digest and the worker writes one, then the prompts are equal, and so are the contents for equal answers.
- Given a session of the database and a process ahead of UTC and behind it, when a pass runs on each edge of THE_CLOCK, then every edge stays where it was.
- Given a provider that is down for four days, when passes run, then each completes, and no more than three calls were made for the week.
- Given an endpoint and a key in the environment, when the worker suites run, then they pass as without them, and no process they start holds the key.
- Given a pass, when a call waits for its answer, then no transaction is open.
- Given a pass, when it ends, then no log line holds a title, a name or a sentence of the digest.
- Given 2,000 organizations with nothing due, when one pass runs, then it ends within the 5 seconds and one visit. This is measured once and recorded in the Implementation Notes; it is no test.
- Given the full integration run with the new suite, when its connections to Postgres are counted, then the figure is recorded in the Implementation Notes. Above 90 of the 100, fewer files run side by side.
- Given what stays as it is (a digest on request, the other drafts, people's counts and what they are told at a limit), when its tests run, then they pass unchanged but for the words above.
- Given each promise above, when it is broken on purpose, then its test fails, and the Implementation Notes record it.

## Implementation Notes

The owner approved the plan with all its words on 2026-12-30. Claude Sonnet 5.6 built the story at high effort, and a second worker the blanks. The production code was then read line by line.

Where the plan was silent, or did not fit:
- **Finishing a week also names the number of tries.** The first table of the Design Notes named only the week, so a week that another worker had tried again would still have taken this worker's digest, against the row OVERTAKEN. The table is corrected.
- **A visit ends the week after the third try only if its own try was recorded.** Otherwise a visit that fails before its call could end the week while another worker makes the third call (triage log, #1).
- The gate reads the clock itself for the day on which it counts, as for every call. The visit's one reading decides the week, whether it is due, and the next try.
- The gate's line "AI call" has `userId: null` for a call of the worker.

A second reading of the rules, written before the code was read, was compared with real passes: 7,351 passes over four organizations, on random weeks, clocks, limits, answers and failures. One difference came up while three of these runs shared the database, in the count of a day. The same run alone had none. The 13 texts of the table were compared with Swagger, the GraphQL schema, the refusals, the log lines, the README, `AGENTS.md` and `.env.example`. All are as in the plan.

Measured on the finished code, alone on the computer, with 2,000 organizations, three passes each:

| State | One pass, with one visit to each |
|---|---|
| the digest is off everywhere | 2.3 to 2.5 s |
| switched on, and the week is finished everywhere | 3.1 s |
| all are due, and the worker's limit is reached | 10.8 to 11.2 s without the 5 seconds; with them, 934 visits in each pass |

Breaks tried on 2026-12-30, one at a time, in copies without `.env`: 164 of this story, and 99 of stories 7.7, 7.9 and 7.12 that touch a file it changes. Each makes its test fail. 201 of the 263 need the database, and for each of these a named control test still passes. What the failing tests of these said was read. They follow the list at the end of this plan. One new test held nothing at first: it took a health record that was not there yet for a finished pass.

The last full run but one found that the new filter was slow for one text: 200,000 zero-width spaces after `Cookie:` took 0.3 s alone, and 2.7 s on a busy computer, where the test allows 2. The filter had tried each of them as the first character of a name. Now it tries one only after a quote or before the `=`, and the same text takes 0.01 s. 4.8 million random texts gave the same answers before and after, and of 660 long texts the slowest takes 0.1 s.

The full integration run, with 14 files side by side, held 72 of the 100 connections at its highest moment. The new suite holds at most 5, and the worker processes of all suites together 8.

Checks on the finished code, 2026-12-30, on the branch's own database: `check`; 1,204 unit tests, with and without `.env`; 1,539 integration tests in 89 files; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. Nothing failed. The three worker suites also pass with a made-up endpoint and key in the environment, and each of the 30 processes that two of them started held an empty key.

## Spec Change Log

Nothing in the frozen part changed.

## Review Triage Log

Pass 1, 2026-12-30: blind hunter, edge cases and verification gaps, each by Claude Sonnet 5.6 at high effort. They were not shown `docs/bmad`, but for the plan, which the edge-case reviewer reads last. Each claim was tried, or read in the code.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | edge, gaps, own audit | A visit that fails before its call on the third try ends the week, although another worker is making the third call. That worker's digest is then not stored | low | True. The handler ignored whether its own try had been recorded. It needs two workers and a failure within the seconds of a call. | patch: it ends the week only after a try of its own, with a test |
| 2 | gaps | No test shows that a failed call ends the pass | medium | True: with two due organizations and a provider that is down, a pass that went on would have been noticed by no test. The code was right. | patch: a test |
| 3 | gaps | No test shows that the worker hands its stop signal to the pass | medium | True. The test with SIGTERM during a call ends the pass by the call. The code was right. | patch: a test with a real process, told to stop during a visit without a call |
| 4 | gaps | No test shows that the loop runs at `AI_PASS_INTERVAL_MS` | medium | True: every suite gave all loops the same interval. The code was right. | patch: a test with a real process |
| 5 | gaps | A week that is quiet only after a failed try is not tested | low | True. The code was right. | patch: a test |
| 6 | blind, edge | The digest, but not AI, is switched off between the look at the switch and the call: the call is still made | low | True for a few milliseconds, the time of reading the week. The plan reads the switch once at each visit. A member who switches off a moment later gets the digest too. | reject |
| 7 | blind | A worker that is told to stop can still make the call of the visit it has begun | low | True, and in the plan under "Known, and accepted". | reject |
| 8 | blind | If the week cannot be finished after the content filter's refusal, the prompt is sent once more, and the second error is not logged | low | True, and against "finishes the week at once". It takes a database that fails in the moment after the refusal. The try is counted before the call, so the prompt goes out three times at the most, and the week ends with a line then. The next try is 1 or 24 hours later. The gate's line names the refusal, but nothing names the second error. | reject: too rare for a rule of its own |
| 9 | blind, edge | Compose does not pass `WORKER_PASS_OVERDUE_MS`, so an `AI_CALL_TIMEOUT_MS` above 50000 stops the boot there | low | True, and in the plan under "Known, and accepted". `.env.example` and the pull request name the limit. | reject |
| 10 | blind | A server without AI, with an overdue window of 60000 or less, no longer starts | low | True, and in the plan under "Known, and accepted". The pull request says it. | reject |
| 11 | blind | While a limit is reached, each pass reads the due weeks again | low | True, and in the plan under "Known, and accepted". Measured: 934 visits in 5 seconds of each minute, on one connection. | reject |
| 12 | blind | No line says that a limit holds digests back | low | True. The plan names the lines, and has one at `warn` for a week that ended without its digest. | reject |
| 13 | blind, edge | U+200C, U+200D and U+2060 hide a secret as U+200B did | low | True, tried with the old and the new filter, and older than this story. The plan names U+200B only. Two of the three are ordinary characters in some scripts and in emoji, so they need care. | defer: `deferred-work.md` |
| 14 | blind | A private key's line with two blanks before `KEY` is not found | low | True. No program writes one, and its first line has a fixed form. | reject |
| 15 | blind | With `ROLLUP_RETENTION_DAYS` of 1 to 6 there is never a digest, and nothing says so | low | True, and in the plan under "Known, and accepted". | reject |
| 16 | blind | `AGENTS.md` does not say how a worker calls the gate | low | True, but nothing it says is wrong. The type asks for `recordTry` where there is no person, and the spec of the call limit fails for another handler without a mutation. | reject |
| 17 | blind, edge | A long call can outlast the 90 seconds that Compose gives the worker to stop | low | True above about 80000, and in the plan under "Known, and accepted". | reject |
| 18 | edge | An organization that is deleted between the first look and the take-up is logged as a failure | low | True for a few milliseconds. One line with its id, and the pass goes on. If no other organization was visited, the pass counts as failed once. | reject |

The deliberate breaks found six more places where the code was right and a test too weak: the next try by the visit's first reading of the clock, the lock on the old row, "given up" said by a visit that did not finish the week, a pass that goes on in the same moment as a limit refuses, WatchDog's own notes in the worker's digest, and an interval above the highest one, which another rule refused. The tests now hold them.

## Design Notes

**The writes to the row.** `W` is the week and `seen` the number of tries that the visit read.

| Write | Condition | Sets |
|---|---|---|
| take up | the old row `for update`; then insert, `on conflict (org_id) do update ... where p.week_start < W` | week `W`, tries 0, next `now` |
| record a try | `week_start = W and attempts = seen and next_attempt_at is not null` | tries `seen + 1`; next `now` + 1 h after the first, + 24 h after the second, + 1 h after the third |
| finish | `week_start = W and attempts = (the tries this visit knows of) and next_attempt_at is not null` | next null |

- Each says whether it changed a row. In the gate's transaction no changed row means that another pass was faster: it throws, which rolls the counts back.
- **The next try stays set after the third**, until the week is finished. If it became null with the third count, a worker that died in that call would leave a week that looks finished, and nobody would log it.
- **After a failure the handler records the try with the same `seen`.** If the gate had recorded it, the row says `seen + 1` and nothing changes, so no try counts twice, and nobody has to know how far the call came. If recording fails as well, the first error is the one that is logged. With `seen` = 2 the handler then finishes the week, if this visit's own try was recorded, by the gate or by the handler, and writes the line only if that changed the row: a digest whose commit went through although the connection broke is not reported as given up.
- **The draft is inserted before the week is finished.** The insert waits for a deletion of the organization and then fails on the foreign key, which is ORGANIZATION_GONE. The other way round the deletion has already removed the row, which would look like OVERTAKEN, and the two could deadlock.
- **Taking up reads the old row with a lock, in its own transaction,** and the `warn` line is judged from that row, because another worker may have finished the old week since the visit's first look.
- The visit that takes a week up goes on with 0 tries. The one whose take-up changed no row ends.

**Why a limit does not end the pass.** ARCHITECTURE ends it with one call or after 5 seconds, and names no third reason. A week that no pass takes up could not be logged as lost a week later, and decision D11 rests on that line.

**Only a row can say that a week was lost.** Without this the first Monday after the update would warn about every organization. The line belongs to the moment in which the next week is taken up, because a refused call changes nothing in the row, and the line would come back every minute.

**Two transactions to read.** The first asks only whether something is due, which on most visits it is not. The second reads the week, in one snapshot.

**Tried on 2026-12-30** with a rough version on the merged code of 7.12, with a fake provider:
- MONDAY, THE_CLOCK, SWITCHED_ON_LATE, QUIET_WEEK, TWO_DUE, TURN, PROVIDER_DOWN, CONTENT_FILTER, NOT_STORED and two passes at the same moment behaved as above. That version ended the pass at the worker's limit, and set the next try to null with the third count. Both are decided differently here and were not tried.
- A real worker process that was told to stop 5 seconds before its answer waited, stored the digest and ended by itself. Without the pass in the shutdown's list the call was ended, nothing was stored, and a try was used up.
- A visit takes 0.9 ms with one read and 1.3 ms with three, so 3,900 to 5,500 organizations fit into 5 seconds.
- 39 tests of the three worker suites pass again with a short `AI_PASS_INTERVAL_MS`.
- The blanks within a line needed two changed lines, all 168 tests of that spec passed, and the time grew evenly with the text (800,000 characters in 15 to 41 ms). The zero-width space and several blanks were not tried.

**The test process.** `prepare(app)` replaces the provider and the `clock`. With the real clock its test would fail on a Monday between 00:00 and 01:00 UTC, and it would share the day's worker count with other suites.

**Another model checked this plan** on 2026-12-30 and found 14 points, all worked in. The largest: the worker's half was rounded down, against ARCHITECTURE, and the rule for secrets on the next line would have let others through.

**What the tests cannot show:** how well the real AI writes. The prompt is 7.12's, and only the owner starts a real call.

## Verification

**Commands:**
- `pnpm run check` and `pnpm run test`, the second also with `.env` moved aside -- expected: pass
- `pnpm run test:integration` and `pnpm run auth:schema:check` on the branch's own database -- expected: pass
- `pnpm run test:e2e` and `pnpm run test:compose` -- expected: pass

**Deliberate breaks** (story rule 11), each in a copy of the project:
- due: each condition missing; each edge a moment off; the week before or the running week; complete at 00:00; the date of the process or of the session; two readings of the clock; a finished week taken again; a later row overwritten; each condition of the three writes missing, one by one;
- the turn: the newest first; always from the oldest; one organization skipped; two calls in one pass; no end after 5 seconds; no visit without time; a missing organization ending the turn;
- tries: recorded after the call, in a transaction of its own, twice or not at all; a refused limit counted as one; a failure before the call not counted; AI switched off counted as one; the second after 59 minutes, the third after 23 hours, a fourth call; the next try null with the third count; the third failure not finished, not logged or logged twice; the week finished before the draft is inserted;
- the content filter: treated like another failure, each of its two ways; every failure treated like it; both lines logged;
- one transaction: the digest without its finished week, and the other way round; stored although the week was finished by another; the event inside the transaction, twice, missing, or for a digest that was not stored; the draft with a person;
- the counts: the worker counted as a person or not at all; the organization or the server not counted; half rounded down; another order; a limit ending the pass; a limit's refusal changing a count;
- the `warn` line: with every pass, never, for a finished week, without a row, for a week in which the digest was off, with the wrong week;
- failures: a provider that is down failing the pass; one failed organization ending it; all failed and yet completed; a failed list completing; a deleted organization logged; an error after the call letting the pass send a second one;
- the settings: each refused interval accepted and each last allowed one refused; the 10-second rule without AI; the setting missing in one Compose service; the loop missing in the health record;
- the shutdown: not waiting; another visit begun;
- a quiet week sent to the AI; a member's digest taken for the worker's; an AI call for a monitor's draft incident;
- row security off, or not forced;
- a transaction open during the call; a title, a name or a sentence in a log line; an email or a public entry for a digest;
- what 7.12 promises about the content of a digest, for the worker's way: another prompt, another answer check, `sources` missing, a caveat lost;
- the blanks: each kind put back; one blank only in `api key`; a line break counted as a blank; an ordinary word behind a new blank taken out;
- the words: each text above missing or changed.
