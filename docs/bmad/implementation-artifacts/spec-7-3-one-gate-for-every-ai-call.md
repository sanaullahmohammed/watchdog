---
title: 'Story 7.3: One gate for every AI call'
type: 'feature'
created: '2026-12-25'
status: 'done'
baseline_commit: 'ef95e4aebbdf0e6e1e9d023abe05eb7cbd744c93'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** From story 7.4 on, WatchDog asks a paid model for help. If each feature checked the switch, removed secrets, counted and logged by itself, one mistake could leak a password or run up the bill.

**Approach:** One gate in the `ai` module that every AI call goes through. It checks, cleans, limits, counts, sends and logs, in the order of ARCHITECTURE 5.7. No feature calls it yet; story 7.4 is the first.

## Boundaries & Constraints

**Always:**
- **The order.** The gate (1) refuses without an AI endpoint and key; (2) refuses when the organization has not switched AI on, read afresh for each call; (3) cleans the texts; (4) refuses what only a mistake of ours could ask for; (5) counts the call, or refuses it at a limit; (6) sends it, with no database transaction open; (7) writes one log line.
- **The table** is DOMAIN's `AiUsage` as written: four columns, a `CHECK` on the four scopes, the primary key of three. No `org_id`, no row-level security and no foreign key, and a comment in the migration says why.
- **Counting.** The person's, the organization's and the server's counts for the UTC day each go up by one, always in this order, each in one statement that only works below its limit. All three happen in one short transaction, committed before the call is sent. If one is at its limit, none goes up. A call stays counted whatever comes of it, and nothing repeats a failed one.
- **The day** and the seconds until midnight UTC come from a clock in the container, read once per call. No request can choose them.
- **What a caller is told.** At a limit, the message names the first one reached, in the order below.

  | Status | Text |
  |---|---|
  | 503 | AI assistance is not available |
  | 409 | AI assistance is not switched on for this organization. |
  | 429 | Your daily limit of AI calls (20) is reached. It ends at midnight UTC. |
  | 429 | This organization's daily limit of AI calls (40) is reached. It ends at midnight UTC. |
  | 429 | This server's daily limit of AI calls (100) is reached. It ends at midnight UTC. |
  | 500 | Internal Server Error |

- **Cleaning** is a best effort. In every message it replaces:

  | Found | Sent instead |
  |---|---|
  | An email address, also written with `%40` | `[email removed]` |
  | A login inside a URL, such as `user:password@` | `[login removed]@`; the rest of the URL stays |
  | The value of an `Authorization` or `Cookie` header, and what follows `Bearer` or `Basic` | `[secret removed]` |
  | The value after a label such as `password:`, `token=` or `api_key:`. An ordinary word or a short number after any label but a password stays | `[secret removed]`; the label stays |
  | A private key block, an AWS key id, and a run of 20 or more characters that looks random | `[secret removed]` |

  UUIDs, times, URLs without a login, error codes, names, versions and IP addresses stay. A full commit hash goes, because it looks like a key; a short secret without a label stays. Cleaning a cleaned text changes nothing, JSON stays valid JSON, and the time grows only with the length, whatever the text.
- **The log.** Each call that was sent has one line: purpose, organization id, user id, deployment, outcome, the provider's status, error code and request id, the time it took, the token counts, and the request's correlation id. `info` when it was answered, `warn` when it failed, and `error` when it failed in a way the adapter does not know, which is a bug of ours; then the line gives that error's name only. No line holds a prompt, a question, an answer, the key, or the text of the provider or of an unexpected error.
- **An expected 503 is no fault.** The request's own line for the 503 above is one `info` line without a stack. Every other 5xx stays at `error` with its stack. This settles the entry that story 7.1 deferred.
- **Stopping.** The api ends its waiting calls as soon as it closes, and sends no new one. An answer given while it closes also ends its connection: in a probe on 2026-12-25, one kept-open connection held the app open for 70 seconds, and Docker allows 10.
- **The settings** `AI_DAILY_CALLS_PER_PERSON` (20), `AI_DAILY_CALLS_PER_ORGANIZATION` (40) and `AI_DAILY_CALLS_TOTAL` (100) are whole numbers from 1 to 2,147,483,647, the most the column holds.
- **The only caller.** A unit test fails, and names the file, when anything in `src` but the gate, the wiring, `src/ai-check.ts` or a test uses the provider.
- **Tests** use the fake provider only, and count on a random day between the years 2100 and 9998, whose rows they delete.

**Never:**
- No route, GraphQL field or feature that calls the gate, no `Retry-After` header, and no rule for one AI call per GraphQL operation: story 7.4. No worker's count: 7.13. No deletion of old counts: 7.14.
- No change to `docs/genesis/`, the provider port or the Azure adapter.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Below all limits | AI on | Three counts up by one and committed, then one send. The caller gets the value, the usage and the request id | N/A |
| Server without AI | No provider | Nothing counted or sent | 503 |
| AI off | Never on; or switched off after a call | Nothing counted or sent | 409 |
| A limit reached | Each of the three | No count changes, nothing is sent. A call on the next UTC day goes through | 429, with the seconds until midnight UTC |
| One call left | Several at the same moment, for each limit | Exactly one is sent | 429 for the others |
| Prompt size | 40,000 bytes after cleaning; one more; the same in two-byte letters or spread over messages | The first is sent; for the others nothing is counted or sent | 500, logged at `error` |
| Answer size | `maxOutputTokens` 8,000; 8,001, 0, 1.5, `NaN` or missing | As above | 500, logged at `error` |
| Inside `withTenantTransaction` | Any call | Nothing counted or sent | 500, logged at `error` |
| The call fails | Any failure of the provider | It stays counted, and was sent once | 503 |
| Too slow | Longer than `AI_CALL_TIMEOUT_MS` | As above; the log says `timeout` | 503 |
| Closing | One call waits, one is about to be sent, one is new | The first ends at once, the others are never sent. The app is closed well within 10 seconds, with connections kept open too | 503 for all three |
| Secrets in a text | Each kind above, as plain text and inside JSON | The provider gets the placeholder | N/A |
| A day in the request | An extra field such as `day` | Ignored: the clock's day counts | N/A |
| Wrong limit | `0`, `-1`, `1.5`, a word, empty, 2,147,483,648 | Neither api nor worker starts. Compose puts the default in place of an empty one | The error names the variable |

</frozen-after-approval>

## Code Map

**Contracts to read:** ARCHITECTURE 5.7, DOMAIN `AiUsage`, AI.md 4.4, and story 7.3 in `docs/bmad/planning-artifacts/epics.md`.

**Patterns to reuse:**
- `src/modules/ai/domain/llm-provider.port.ts` -- `LlmStructuredRequest`, `LlmStructuredResponse` and `LlmProviderError` (`failure`, `status`, `code`, `requestId`, `usage`). The gate takes the same request without `signal`, plus `orgId` and `userId`.
- `src/modules/ai/infrastructure/unavailable-provider.ts` -- `isAiAvailable(provider)`; its 503 becomes the shared error class.
- `src/modules/ai/database/ai-settings.repository.ts` `find(tx)` -- `enabledAt`.
- `src/modules/ai/index.ts`, `src/modules/index.ts`, `src/server/di/index.ts` -- `Dependencies`, and what is registered by hand, as `llmProvider` is. `*.service.ts` and `*.repository.ts` register themselves.
- `src/server/error-logging.ts` `logFailure` -- used by REST and GraphQL alike.
- `src/server/index.ts` -- the sockets' `preClose` hook, which can wait 500 ms, so ours goes before it, right after `di(...)`.
- `src/config/ai-env.ts` and `.spec.ts`, `src/config/compose-shared-settings.spec.ts` (`given`, `fromEnv`, `times`).
- `src/server/real-ai-provider.spec.ts` -- `filesWhere`, `identifiers`, `strings`, `isTest`.
- `src/shared/testing/` -- `llm.ts`, `logs.ts` (`captureLogs`), `transactions.ts` (`watchTransactions`), `locks.ts` (`holdTransaction`), `tenant.ts` (`signUpWithOrg`, `addMember`), `child-env.ts`.
- `src/modules/ai/ai-settings.integration.test.ts` -- how an app gets a fake provider before `app.ready()`.

**Proven by probe on 2026-12-25:**
- With 40 calls at once and three left, exactly three passed, for each limit, and the three counts agreed. 2,000 mixed calls gave no deadlock.
- An `AsyncLocalStorage` holding `{ open: true }`, set to `false` when the transaction ends, tells whether one is open: also in nested calls, beside another open one, and for work started inside and asked after the commit.
- With a `preClose` hook that stops the gate and an `onSend` hook that adds `Connection: close` while closing, one REST and one GraphQL call that waited answered 503 after 22 ms, one held at the counting step was never sent, and the app was closed after 35 ms.
- `waitUntilBlockedBy` proves one waiter only. Of several calls that want one row, the first waits for the holder and the next for the first.
- A test app can get a REST route and a GraphQL field of its own before `app.ready()`: `app.post(...)`, `app.graphql.extendSchema(...)`, `app.graphql.defineResolvers(...)`.
- A module that imports `@/config` cannot run in a unit test, because CI's unit job has no `.env`.

**Not to change:** other modules, the settings slices of story 7.2, `docs/genesis/`, applied migrations.

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/20261225130000_create_ai_usage.sql` -- the table, the comment, a working `migrate:down`.
- [x] `src/config/ai-env.ts` (+ `.spec.ts`), `.env.example`, `docker-compose.yml`, `src/config/compose-shared-settings.spec.ts` -- the three limits as `env.ai.dailyCalls`, for api and worker. The Compose spec takes its defaults from `aiEnvProperties`, for `AI_CALL_TIMEOUT_MS` too.
- [x] `src/shared/db/tenant-transaction.ts` -- `insideTenantTransaction()`.
- [x] `src/shared/exceptions/exception-base.ts`, `src/server/error-logging.ts` (+ `.spec.ts`) -- an exception can say that it is expected; `logFailure` then writes the `info` line.
- [x] `src/modules/ai/domain/ai.errors.ts`, `src/modules/ai/infrastructure/unavailable-provider.ts` -- the 503, 409 and 429 above, the 429 with `retryAfterSeconds`; and a plain `Error` for our own mistakes, which quotes sizes and never a text.
- [x] `src/modules/ai/domain/clean-prompt-text.ts` (+ `.spec.ts`) -- the cleaning. The spec holds an example of every kind that goes and every kind that stays, random texts from a fixed seed for the two promises about repeating and JSON, and hostile texts of 200,000 characters with a time limit.
- [x] `src/modules/ai/domain/ai-call-size.ts` (+ `.spec.ts`), `src/ai-check.ts` -- the two size limits and their check; `ai-check.ts` takes its 8,000 from there.
- [x] `src/modules/ai/database/ai-usage.repository.ts` -- the counting, on a transaction it is given, so that story 7.13 can record its try in the same one.
- [x] `src/modules/ai/application/ai-call-gate.service.ts`, `src/modules/ai/index.ts` -- the gate: `call(request)` and `stop()`.
- [x] `src/server/di/index.ts`, `src/modules/index.ts`, `src/shared/testing/clock.ts` -- a `clock` that a test can replace, and the test's clock with a random day, a settable time and a next day.
- [x] `src/server/index.ts` -- the two closing hooks.
- [x] `src/server/real-ai-provider.spec.ts`, `src/shared/db/foreign-table-allowlist.spec.ts` -- the only-caller check; `ai` owns `ai_usage`. The two settings handlers of story 7.2 may name `llmProvider`, because they only ask whether there is one.
- [x] `src/modules/ai/ai-call-gate.integration.test.ts` -- every row of the matrix but the last, with the gate from the container, and the answers also over REST and GraphQL through operations that only the test's app has. Each race holds only the row of its limit, proves that every call waits, and then lets go. A closing test gives up after 5 seconds instead of hanging.
- [x] `AGENTS.md`, `README.md`, `docs/bmad/implementation-artifacts/deferred-work.md` -- the gate as the only caller and how a test counts; the `ai/` line; the entry of story 7.1 resolved.

**Acceptance Criteria:**
- Given a database at master's schema, when the migration runs up, down and up again, then the table matches DOMAIN.
- Given a call that succeeds, one that fails, one that times out and one that a limit refuses, when the log is read at `trace`, then each sent call has its one line, and no line holds what the log must not hold.
- Given the shared database, when this story is tested, then it stays at master's schema: the branch uses a database of its own.
- Given each promise of this spec, when it is broken on purpose, then its test fails, and Implementation Notes say which break was caught (Constraint 11).

## Implementation Notes

Built by GLM-5.4 (first half) and Claude Sonnet (the rest).

Decisions the spec left open:

- `clock` is registered in `src/modules/index.ts`, with the other values every module can use. `src/server/di/index.ts` did not change.
- The word before the value of an `Authorization` header goes as well, because it can be the first part of the secret.
- `insideTenantTransaction()` follows the outer transactions too, so work that a nested one left behind is refused while the outer one is open.
- A bare number or word of JSON after a quoted label, as in `{"password":1234567}`, becomes a quoted placeholder, because the JSON would break otherwise.
- The cleaning misses some odd forms: a password's own last `}`, a quoted value that starts with `:`, and what follows a quote or a backslash inside a secret.

Breaks tried on 2026-12-27, one at a time, in copies without `.env`: 91, and each made its test fail. Those that need a database used the branch's own, and a broken migration one of its own.

- Order and refusals: no check for a server without AI, for the switch, or for a transaction; the switch remembered; the size unchecked or checked before cleaning; no cleaning, or only of the user's message.
- Counting: read before write; one call too many; each count in a transaction of its own; limits swapped or named in another order; the server not counted; counted after the call; a failed call sent again or not counted.
- Day: taken from the computer or from the request; always a whole day to wait; a wrong real clock.
- Log: each field missing; the prompt, the answer, the key or an unknown error's text in it; the wrong level; timeout and shutdown mixed up; the 503 as a fault, or every 5xx as none.
- Stopping: each of the two checks; the signal; the hook; the connection kept open. No time limit.
- Table: any scope; row-level security; the day not in the key.
- Cleaning: each rule; an ordinary word or a UUID removed; one pass only; JSON broken in three ways; a slow rule.
- Sizes and settings: characters for bytes; one message only; each edge; each wrong limit; two limits mixed up; Compose and code apart; the worker without a limit.
- Lists: another file that calls the provider or takes it from the container, by name or by string; the table missing from the allowlist.

The breaks found five weak tests, which were fixed: `Basic` outside a header, a UUID after a prefix, an object after a label in JSON, and two tests that hung instead of failing.

Checks on the finished code, 2026-12-27, on the branch's own database: `check`; 888 unit tests, with and without `.env`; 1,041 integration tests; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. No failure. The migration went up, down and up again.

## Spec Change Log

## Review Triage Log

Pass 1, 2026-12-27, through OpenCode at high effort: blind hunter (Qwen4 Max), edge cases (Kimi K3.1 Pro), verification gaps (MiniMax M4).

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | blind, edge, gaps | REST does not send `Retry-After` at a limit | false | Story 7.4 adds the header (its file list and criteria in `epics.md`), and this spec leaves it out on purpose. The exception carries the seconds. | reject |
| 2 | blind | A private key block keeps its last line, and a cut-off one takes the words after it | low | Both reproduced. An encrypted key also kept its header lines. | patch: the rule, two tests and two hostile texts |
| 3 | blind | A secret that holds a JSON escape is removed only up to it | low | Real for a secret with a quote or a backslash in it. `JSON.stringify` writes no other escape for printable characters. The rule stops there so that the JSON stays valid, and the cleaning is a best effort. | reject; named in Implementation Notes |
| 4 | blind | An address with more than 64 characters before the `@` stays | low | No valid address has more than 64 there (RFC 5321). | reject |
| 5 | blind | Old counts are never deleted | false | Story 7.14, left out on purpose. | reject |
| 6 | blind | The gate cannot count for the worker | false | Story 7.13, left out on purpose. | reject |
| 7 | blind | The comment says that the rules run until nothing changes, but they stop after five passes | low | The comment was wrong. | patch: the comment |
| 8 | blind | An unexpected error leaves no stack in the log | low | The approved text allows its name only. The adapter turns every known failure into its own error, so this needs a bug in the adapter itself. | reject |
| 9 | blind | Cleaning can make a text longer than the limit | false | ARCHITECTURE 5.7: a capability cleans its texts before it trims them, so it never gets there. | reject |
| 10 | blind | The test leaves a made-up provider setting behind | low | Reproduced with a test. | patch: the test puts it back, and one checks that |
| 11 | blind | Outside a request there is no correlation id | false | The field is then left out of the line, as it should be. | reject |
| 12 | edge | A count that waits past midnight goes to the day before | low | It waits only for other counts, which take milliseconds. | reject |
| 13 | edge | A call that waits for a row while the app closes is not cut off | low | It waits only for other counts, which take milliseconds. Then it is refused and never sent, which a test proves. | reject |
| 14 | gaps | No verification gap | n/a | It ran the unit specs and named the test for each change. | none |
| 15 | gaps | Nothing reaches the 503 that the unavailable provider throws | low | True, because the gate refuses first. It stays, because the port needs an implementation, and it shares the text. | reject |

Each patch was undone once, and its test failed. The comment has none.

## Design Notes

One limit, in one statement. No row back means that the limit is reached, and throwing then rolls back the counts before it:

```sql
insert into ai_usage (scope, scope_id, day, calls) values ('person', :user, :day, 1)
on conflict (scope, scope_id, day) do update set calls = ai_usage.calls + 1
where ai_usage.calls < :limit
returning calls
```

The gate looks twice whether the app is stopping: before it counts, and again right before it sends, because counting can wait for a row. A failure is told apart by its cause: a call that the provider reports as `aborted` ended by `shutdown` if the app is stopping, and otherwise by `timeout`.

- The limits, the time limit and the deployment's name are read from `env.ai` at each call, as other settings are, so a test can change them and put them back.
- The gate's signal joins the stop and `AbortSignal.timeout(...)`, which starts when the call is sent. Time is measured with `performance.now()`, because the clock of the owner's machine steps back.
- The cleaning repeats its rules until nothing changes, five times at most: two secrets without a space between them can need a second pass. Its quantifiers must not make the time grow faster than the length. In JSON text, the letter of an escape such as `\n` is no part of the word after it, and no rule may take a quote, a backslash or a bracket of the JSON.
- For the races, `src/shared/testing/locks.ts` gets a helper that waits until a given number of backends wait for a holder, directly or behind one another (`pg_blocking_pids`, followed through).
- A test that needs a deployment's name in the log sets a made-up one in `env.ai.foundry`. That switches no real provider on.

## Verification

**Commands**, each with the AI variables unset, and those that need a database on the branch's own:
- `pnpm run check`, and `pnpm run test` with and without `.env` -- expected: no failure
- `pnpm run test:integration`, alone and never stopped halfway -- expected: no failure; one that comes back in two or three reruns is real
- `pnpm run test:e2e`, `pnpm run auth:schema:check`, `pnpm run test:compose` on its own stack -- expected: no failure
