---
title: 'Story 7.14: Delete old drafts and counts'
type: 'feature'
created: '2026-12-30'
status: 'done'
baseline_commit: '2060df2aff7174023d88e713b413251ee78efb4a'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
  - '{project-root}/docs/bmad/implementation-artifacts/spec-7-13-write-the-weekly-digest-on-mondays.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** WatchDog keeps every AI draft and every daily count of AI calls for ever, also the drafts that nobody used.

**Approach:** The worker's AI pass deletes, for each organization it visits, the drafts older than `AI_DRAFT_RETENTION_DAYS` (90 by default) that no incident update and no postmortem names, and with every pass the counts of days that are older than that. Nothing new appears for a member.

## Boundaries & Constraints

**Always:**

*Drafts*
- **What goes:** a draft written more than `AI_DRAFT_RETENTION_DAYS` times 24 hours ago that no `incident_updates` entry and no `postmortems` version names. So every old digest goes, because nothing can name one.
- **What stays:** a draft that an entry or a version names, however old it is and also when a newer version has replaced that postmortem; and every draft that is not old enough, whatever its kind.
- One visit deletes at most 1,000 drafts, the oldest first. The next visit goes on.
- **Accepted at the same moment.** The foreign key then refuses the whole deletion of that visit (23503). This one refusal is no failure: nothing is logged for it, the visit counts 0 drafts and goes on, and a later pass deletes the organization's other old drafts. Any other error is a failure.

*Counts*
- A count goes once its UTC day ended `AI_DRAFT_RETENTION_DAYS` days ago or earlier, that is when `day` is before today's UTC date minus that number. With 1 the counts of today and of yesterday stay.
- One statement for each pass, for all four scopes (person, worker, organization, server), before the first visit. A pass that was given only some organizations does it too.

*The pass*
- **Age goes by the database's clock**, for both, never by the application's `clock`. No time zone changes a bound, neither the process's nor the session's.
- A visit first deletes the drafts and then looks at the digest, each with a `try` of its own. So the call that ends a pass cannot keep the deletion from that organization, a failed deletion does not cost the digest, and a failed digest does not cost the deletion.
- The deletions count into the pass's 5 seconds, which stay as they are: looked at between two visits. The turn of the organizations, the end after one call and the stop signal between two visits stay too.
- **Failures.** A failed deletion is logged at `error` with the organization's id. That organization then counts as failed, once, also if its digest fails too. The pass fails as before: only if it sent no call and every organization it visited failed. A failed deletion of the counts is logged and changes nothing else.
- One `info` line for a pass that deleted something, with both numbers. None for a pass that deleted nothing.
- All of it also happens on a server without an AI endpoint and key.
- **The finished week stays** in `ai_digest_progress` when its digest is deleted, so that digest is not written again.

*The setting*
- `AI_DRAFT_RETENTION_DAYS`: a whole number of days, 90 by default, 1 to 36500. Any other value stops the boot and names the variable. Compose gives it to the api and the worker, with the same default.

**The words.** None of them is shown to a member.

| Where | Was | Is now |
|---|---|---|
| `.env.example`, below `AI_PASS_INTERVAL_MS` | (new) | How long the worker keeps AI drafts that nobody used, weekly digests and the daily counts of calls, in days: a whole number, 1 to 36500. Older ones are deleted for good, also without an endpoint and a key, so a lower value deletes more with the next passes. A draft that became an incident update or a postmortem stays. |
| `.env.example`, the line after it | (new) | `# AI_DRAFT_RETENTION_DAYS=90` |
| Log, `error`, with `orgId` and the error | (new) | AI draft prune failed for organization |
| Log, `error`, with the error | (new) | AI call count prune failed |
| Log, `info`, with `drafts` and `counts` | (new) | old AI drafts and call counts pruned |
| `AGENTS.md`, the sentence on `runAiPass` without `orgIds` | `runAiPass` without `orgIds` takes up and finishes the weeks of other files' organizations, and can write a digest for one. | `runAiPass` without `orgIds` takes up and finishes the weeks of other files' organizations, can write a digest for one, and deletes their old drafts. With `orgIds` too it deletes every count of calls older than `AI_DRAFT_RETENTION_DAYS`, so a test keeps its counts on the far days of `testClock`, and only `prune-ai-drafts.integration.test.ts` lowers that setting. |

**Known, and accepted:**
- A draft can stay a little longer than the setting says: until the pass next reaches its organization. That is about a minute on most servers. On a Monday it can be longer, because each call ends its pass.
- After a refusal by the foreign key, the organization's other old drafts wait for a later pass.
- `ai_usage` has no index on its day, so each pass reads all of it. With the default limits at most 100 calls a day are counted, each in the rows of at most one person and one organization, so there are at most 202 rows a day, or about 18,400 in the 91 days it holds. That takes 2 ms, and a million rows would take 100.
- On a server without AI the pass now reads each organization's drafts, which takes about 1 ms for each. Until now it did nothing there.
- Two workers side by side both delete. The second one finds nothing left.
- On a server with one organization, a deletion that always fails makes the worker unhealthy, as a notification prune that always fails does already.
- If an organization is deleted in the milliseconds in which its old drafts are, Postgres can end one of the two with a deadlock. Trying again works.
- A visit that has begun when the worker is told to stop ends normally, also with its deletion.

**Never:** no migration, and no change in `docs/genesis/`. No new operation in REST or GraphQL, and no page or text that says what will be deleted. No deletion on request, no time of its own for an organization or a kind of draft, and no deletion in `ai_digest_progress`. Nothing about the content of a draft.

## I/O & Edge-Case Matrix

The setting is 90 unless a row says otherwise. "Old" means a minute more than the setting, "young" a minute less.

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| FOUR_DRAFTS | Old: an unused draft of an update, an unused one of a postmortem, a digest, one that an entry names, one that an older version of a postmortem names | The first three are deleted; the last two stay, with their entry and version | N/A |
| YOUNG | The same kinds, unused and young | All stay | N/A |
| SETTING | 30: a draft of 30 days and a minute; one a minute younger than 30 days | Deleted; stays | N/A |
| CLOCK_CHANGE | A session in a time zone whose clocks changed within the setting's days; an old and a young draft | Deleted; stays | N/A |
| APP_CLOCK | The application's clock is far in the future; a young draft; a count on a far day before that clock | Both stay | N/A |
| COUNTS | 30: counts 31 and 30 days back, in each of the four scopes; the pass is given one organization | The four of 31 days are deleted, the four of 30 stay | N/A |
| ONE_DAY | 1: counts of today, of yesterday and of the day before | Only the last is deleted | N/A |
| ACCEPTED_MEANWHILE | An entry, or a version, that names one of two old drafts is written and commits while the deletion waits for it | This pass completes and deletes neither; the next one deletes the other. The accepted draft stays | No `error` line |
| DELETED_FIRST | The other way round | Accepting answers 404 (stories 7.6 and 7.8) | N/A |
| ONE_FAILS | The deletion fails for an organization whose digest is due. The next one has an old draft and a due digest | First pass: the first digest is written. Second pass: the second one's draft is deleted and its digest written | "AI draft prune failed for organization" with the first one's id |
| DIGEST_FAILS | The digest's part of the visit fails without a call; an old draft | The draft is deleted | "AI pass failed for organization", as before |
| COUNTS_FAIL | The deletion of the counts fails; two organizations with an old draft each | Both drafts are deleted, the pass completes | "AI call count prune failed", once |
| ALL_FAIL | Every deletion fails, and no call is sent; the same, and a call is sent; one organization fails twice beside one that works | The pass fails; completes; completes | Logged for each |
| MANY | 1,001 old drafts in one organization | The first pass leaves the youngest of them, the second none | N/A |
| TURN | Three organizations with an old draft each, no time left (budget 0) | Each pass handles one, in turn; after three passes none is left | N/A |
| TWO_PASSES | Two passes for one organization at the same moment | Each draft is deleted once, both passes complete | No `error` line |
| STOP | Told to stop during the first of two visits | The first one's draft is deleted, the second one's stays | N/A |
| SAME_VISIT | An old draft and a due digest in one organization | One pass deletes the one and writes the other | N/A |
| NOT_AGAIN | The digest of the latest week is stored as old, and its week is finished | Deleted, not written again, no call | N/A |
| LOG | 30, after a pass that has cleared the table of counts: 3 old drafts in two organizations and 4 counts of 31 days back; then nothing old | One `info` line with `drafts: 3, counts: 4`; none | N/A |
| OTHERS | Old drafts of an organization that the pass was not given | Untouched | N/A |
| NO_AI | No endpoint and key | Every row above that names no digest due holds | N/A |
| BOOT | Unset, 1, 36500; 0, 36501, 1.5, a word, empty | 90, 1, 36500; refused | The message names `AI_DRAFT_RETENTION_DAYS` |

</frozen-after-approval>

## Code Map

- `src/worker.ts` -- `runAiPass` (571) and its comment, the comment of `startWorker` (four loops). `runNotificationPass` (412) with `pruneNotificationsCommand` is the pattern: a `try` of its own, a `Set` of the failed organizations, one line for the pass.
- `src/modules/ai/commands/write-due-weekly-digest/write-due-weekly-digest.handler.ts` -- returns at once on a server without AI, so the deletion is a command of its own. No change.
- `src/modules/notification/commands/prune-notifications/prune-notifications.handler.ts` -- the pattern of the command. `src/modules/monitoring/commands/maintain-check-result-partitions/` and its repository -- the pattern of a command that belongs to no organization: the payload brings `retentionDays`, the repository uses the global connection.
- `src/modules/ai/database/ai-draft.repository.ts`, `ai-usage.repository.ts` -- one new method each. Both already know the tables they need, so `foreign-table-allowlist.spec.ts` does not change.
- `src/modules/incident/database/postmortem.repository.ts` (68), `incident.repository.ts` (250) -- how the project recognizes the refusal of one foreign key: by its name.
- `src/config/ai-env.ts` -- `aiEnvProperties`. `src/config/notification-env.ts` (93) -- the pattern of the setting. `src/config/env.ts` (130, 176) -- `resolveAiSettings` applies rules that a schema cannot; this setting needs none, so `env.ts` adds it to `ai` as `draftRetentionDays`.
- `src/config/compose-shared-settings.spec.ts` -- reads `aiEnvProperties`, so it fails until both services have the setting.
- `db/migrations/20261227120000`, `20261228120000`, `20261229120000` -- `watchdog_app` may delete a draft, and neither update nor lock it. Both columns that name a draft have a unique index, and drafts one on organization and time.
- `src/shared/testing/` -- `ai.ts` (`insertAiDraft`, `deleteAiCounts`), `clock.ts`, `fixtures.ts` (`insertIncidents`), `locks.ts` (`holdTransaction`, `waitUntilBlockedBy`, `waitUntilWaiting`), `logs.ts`, `tenant.ts` (`rowsOf`).
- Tests that change on purpose:
  - `src/config/ai-env.spec.ts`: the four tests that compare the whole `env.ai` ("loads the four settings, each into its own field", "loads without the settings, and with empty ones", "loads the three daily limits, each into its own field", "loads the defaults of the three daily limits where none is set");
  - `src/worker-ai-pass.integration.test.ts`: "does nothing on a server without AI" gets the title "writes no digest on a server without AI", because the pass now deletes there. What it asserts stays.
- "write nothing: ... of a draft deleted meanwhile" in `src/modules/incident/post-drafted-update.integration.test.ts` and its twin in `postmortem.integration.test.ts` already show DELETED_FIRST. No change.

## Tasks & Acceptance

**Execution:**
- [x] `src/config/ai-env.ts`, `env.ts`, `.env.example`, `docker-compose.yml` (both services, below `AI_PASS_INTERVAL_MS`) -- the setting.
- [x] `src/modules/ai/database/ai-draft.repository.ts`, `ai-usage.repository.ts` -- one deletion each, in the forms of the Design Notes. Each returns how many rows went.
- [x] `src/modules/ai/commands/prune-ai-drafts/prune-ai-drafts.handler.ts` (new) -- one organization's drafts; the refusal of the foreign key counts as 0.
- [x] `src/modules/ai/commands/prune-ai-usage/prune-ai-usage.handler.ts` (new) -- the counts. A command of its own, because the worker reaches a module only through the command bus.
- [x] `src/worker.ts` -- both deletions in `runAiPass`, the failed organizations, the `info` line, the comments.
- [x] `src/config/ai-env.spec.ts` -- BOOT and the four tests above.
- [x] `src/modules/ai/prune-ai-drafts.integration.test.ts` (new) -- every row but those with a digest that is due, on an app without a provider, so that all of them hold on a server without AI. See "The test's surroundings".
- [x] `src/worker-ai-pass.integration.test.ts` -- ONE_FAILS, DIGEST_FAILS, ALL_FAIL with a call, SAME_VISIT, NOT_AGAIN, and the title above. `beforeEach` sets `draftRetentionDays` to 90 beside the limits.
- [x] `AGENTS.md` -- the words above.

**Acceptance Criteria:**
- Given each row of the matrix, when it is tried, then it behaves as written.
- Given a real worker's setting, when `AI_DRAFT_RETENTION_DAYS` is set to a number of its own, then `env.ai.draftRetentionDays` holds that number.
- Given an organization with 50,000 used and 2,500 unused old drafts beside 100,000 timeline entries, when it is visited, then its deletion takes less than a second, whether or not Postgres has counted the tables. Measured on the finished code and recorded in the Implementation Notes; it is no test.
- Given 2,000 organizations with nothing to delete, when a pass runs on a server without AI, then it ends within the 5 seconds and one visit. Measured in the same way.
- Given requests that accept old drafts while passes delete them, at random moments, when all have finished, then each accepted text names a draft that exists, each other request answered 404, and no line is logged at `error`. Tried once with a script and recorded in the same place.
- Given what stays as it is (when a digest is due, its tries and limits, the reads of drafts, accepting them), when its tests run, then they pass unchanged but for those named in the Code Map.
- Given each promise above, when it is broken on purpose, then its test fails, and the Implementation Notes record it.

## Implementation Notes

The owner approved the plan with all its words on 2026-12-31. Claude Sonnet 5.6 built it at high effort. The production code was then read line by line.

Where the plan was silent, or did not fit:
- On an app without a provider the digest reads nothing, so there an organization with an invalid id fails once and not twice. That part of ALL_FAIL uses a second app with a made-up provider.
- The limit of 1,000 stands in the statement itself, because nothing else needs it.
- LOG also has a pass that deletes only a count: it writes its line too.

Measured on the finished code on 2026-12-31, while other tests ran on the same computer. One organization has 40,000 drafts that entries name, 10,000 that postmortems name and 2,500 unused old ones, beside 100,000 timeline entries. 2,000 others have nothing to delete, on a server without AI:

| Postgres has counted the tables | 1,000 deleted | nothing left to delete | a pass over the 2,000 |
|---|---|---|---|
| never | 131 to 132 ms | 61 ms | 2.3 to 2.6 s |
| with these rows in them | 145 to 152 ms | 68 ms | 3.0 to 3.1 s |
| while they were empty | 130 to 138 ms | 50 ms | 1.9 to 2.0 s |

Requests to accept an old draft over REST, while one or two passes deleted it, 6,031 of them at random moments and 2,097 of these after the repair of row 3 below: 1,175 were accepted, and each accepted text names a draft that exists. The other 4,856 requests answered 404. The foreign key refused the deletion 265 times, and each time the next pass deleted the other drafts. No line was logged at `warn` or `error`.

Breaks tried on 2026-12-31, one at a time, in copies without `.env`: 74 of this story, and 79 of stories 7.9, 7.12 and 7.13 that change a file it changes. Each makes its test fail. 132 of the 153 need the database, and for each of these a named control test still passes. One of this story was not noticed at first: a pass that looks at the stop signal after the deletion instead of before it. The code was right. The test now also has a pass that was told to stop before it began. Six older ones no longer apply, because they hide digests from the reads, and story 7.12 shows them. Its adapted ones ran in their place.

Checks on the finished code, 2026-12-31, on the branch's own database: `check`; 1,212 unit tests, with and without `.env`; 1,561 integration tests in 90 files; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. One test failed once, in the unit run without `.env` while the other unit run was going on beside it: "takes a text four times as long under eight times as long" of story 7.3, which measures by the clock (`deferred-work.md`, story 7.7). Alone it passed three times out of three, and the whole run without `.env` passed when it was repeated on the quiet computer.

## Spec Change Log

- 2026-12-30, before the approval: a plan check by Claude Sonnet 5.6 (high). Eight findings, seven worked in: two tests that could disturb each other's counts, CLOCK_CHANGE that could not be built as described, breaks that no test could notice, two known points, and clearer words for two log lines.
- 2026-12-31: nothing in the frozen part changed. The second reviewer found two sentences under "Known, and accepted" that are not exact. Of two workers side by side, the second deletes nothing in that visit, but with more than 1,000 old drafts some are left for the next one. And a pass that ends with a call happens on other days than Monday too, when digests are left over or tried again.

## Review Triage Log

The plan check, 2026-12-30, by Claude Sonnet 5.6 at high effort: eight findings. Seven are worked in (Spec Change Log).

Pass 1, 2026-12-31: blind hunter, edge cases and verification gaps, each by Claude Sonnet 5.6 at high effort. They were not shown `docs/bmad`, but for the plan, which the edge-case reviewer reads last. Each claim was tried, or read in the code.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | plan check, blind | The table of modules in ARCHITECTURE does not name `PruneAiUsageCommand` | low | True. That column is headed "Key commands / queries" and leaves out others too, such as `TransitionDueMaintenanceCommand`. Section 5.7 decides what this command does. | reject |
| 2 | blind, edge, gaps | The new suite deletes the counts of everybody on real days, today's too | medium | True. The cleanup went by day, and ONE_DAY stores a count of today. In a database that a server uses, that server's limits of the day would have started again. | patch: the cleanup deletes only the rows that the suite stored, one by one. The passes under test still delete the older counts of everybody, which no limit reads any more |
| 3 | blind, edge | The refusal of any foreign key counts as 0 drafts and is not logged | low | True for a key that a later table could bring: that organization's old drafts would stay, and nobody would hear of it. Today only two keys name a draft. | patch: only these two, by their names, as where a draft is accepted. A test has the refusal of another key |
| 4 | blind | A worker that is told to stop during a deletion still looks at that organization's digest, and can make its call | low | True, and in the plan under "Known, and accepted". The worker waits for that call and stores its digest. The deletion took 0.15 seconds at most when it was measured, and longer only where it waits for a member who is just accepting a draft. | reject |
| 5 | blind | The counts are deleted also where the worker was told to stop before the pass | low | True: one statement of 2 ms. | reject |
| 6 | blind | A failed deletion alone can fail the pass | low | True, and in the plan: "That organization then counts as failed". ARCHITECTURE 5.7 has the rule for every pass: it fails when every organization fails. The comment of `runAiPass` did not say that both commands count. | reject; the comment says it now |
| 7 | blind | One command reads the setting itself, the other gets it in its payload, and nothing refuses a payload below 1 | low | True. The payload follows `MaintainCheckResultPartitionsCommand`, the other command that belongs to no organization. Its one caller passes the setting, which boot holds to 1 to 36500. | reject |
| 8 | blind, edge | A test of the counts can fail if UTC midnight falls between its insert and its check | low | True for some 50 ms of a day. The test would pass when it is run again. Reading the date once would not help, because the statement under test reads it too. | reject |

The review of the verification gaps found none.

Pass 2, 2026-12-31: a fourth reviewer, also Claude Sonnet 5.6 at high effort, read the repairs, each reason above, the notes and the last entry of `deferred-work.md`. It found no fault in the repairs. The reasons of rows 1, 2 and 4, three statements in `deferred-work.md` and one sentence of the notes were not exact, and are corrected. The Spec Change Log names two more in the frozen part.

## Design Notes

**The two statements**, tried on 2026-12-30:

```sql
delete from ai_drafts where id = any(array(
  select d.id from ai_drafts d
  where d.created_at < now() - ${days} * interval '24 hours'
    and not exists (select 1 from incident_updates u where u.ai_draft_id = d.id)
    and not exists (select 1 from postmortems p where p.ai_draft_id = d.id)
  order by d.created_at limit ${limit}
))
delete from ai_usage where day < (now() at time zone 'UTC')::date - ${days}::int
```

- **`= any(array(...))` and not `in (...)`.** Postgres can turn `in` into a join that compares every row with every row: 4.7 seconds for 2,500 drafts in a small table, where this form took 8 ms.
- **`interval '24 hours'` and not `make_interval(days => ...)`.** Postgres counts days by the session's time zone. In Berlin and New York 90 days back is one hour off today, because the clocks changed in between.
- **Measured** beside 40,000 drafts named by entries, 10,000 by postmortems and 2,500 unused ones in one organization: 83 to 113 ms for 1,000 deletions, with tables that Postgres had never counted, had counted while they were empty, and had counted full. In 300 small organizations beside it 1.2 to 1.6 ms each. Three other forms (`count(*) = 0`, the same without a limit, `except`) took up to 62 ms for each small one.

**No second try after the refusal.** It needs a member who accepts a draft in the milliseconds in which it is deleted, and drafts of that age exist only until the next pass. The next pass deletes the rest anyway.

**The drafts before the digest**, as the emails' retention stands before their dispatch: a pass ends with its first call.

**The test's surroundings** (`prune-ai-drafts.integration.test.ts`):
- The whole file runs with the process and every session of the database in a time zone whose date is not UTC's at that hour: `Pacific/Pago_Pago` before 11:00 UTC and `Pacific/Kiritimati` after it. `sql.options.connection.timezone` sets it before the first query. So a bound that takes the session's date is noticed at any hour.
- The app's clock is a `testClock`, far in the future.
- Drafts and counts are aged in SQL, from the database's `now()`, never from a JavaScript date.
- The rows of the worker's and the server's counts belong to nobody, and other suites' passes delete what is older than 90 days. So COUNTS, ONE_DAY and LOG use a smaller setting and days that are younger than that. No other suite lowers the setting, because its passes would then delete these rows.
- CLOCK_CHANGE needs another zone than the file's, and a connection keeps the zone it opened with. So it puts a function in front of the draft repository's deletion that first sets `America/New_York` for that transaction (`set_config('timezone', ..., true)`). It asks Postgres for the first number of days whose way back crosses a change of New York's clocks, and takes it as the setting. So it holds on every day of the year.
- TWO_PASSES holds a deletion of one of the drafts open until both passes wait. ACCEPTED_MEANWHILE holds the entry's transaction open until the pass waits.
- Organizations are stored directly, as three other suites do, because nothing here signs in.

## Verification

**Commands:**
- `pnpm run check` and `pnpm run test`, the second also with `.env` moved aside -- expected: pass
- `pnpm run test:integration` and `pnpm run auth:schema:check` on the branch's own database -- expected: pass
- `pnpm run test:e2e` and `pnpm run test:compose` -- expected: pass

**Deliberate breaks** (story rule 11), each in a copy of the project:
- the bound of the drafts: a day more, a day less, days in place of 24 hours, the application's clock, a fixed 90;
- what stays: a draft that an entry names, one that a version names, only the latest version looked at; what goes: digests kept, unused drafts of one kind kept;
- the limit: none, another one, the newest first;
- the refusal: logged as an error, not caught, every error taken for it;
- the counts: `<=` for `<`, the session's date, the application's clock, a fixed 90, each of the four scopes left out, only in a pass without `orgIds`, once for each organization instead of once for the pass;
- the pass: the deletion after the end that a sent call makes, only where AI is set up, only where no call was sent, for all organizations before the first visit, after the stop signal; the time not looked at;
- failures: a failed deletion that ends the pass, that keeps the digest from being written, that nobody logs, that is logged without the id, that does not count as failed, that counts twice; a failed deletion of the counts that ends the pass or that nobody logs; a failed digest that keeps the deletion from running;
- the `info` line: missing, for every pass, for every organization, with the two numbers swapped;
- a deleted digest written again, because its week is deleted with it;
- the setting: each bound moved, another default, a part of a day accepted, not mapped to its field, missing in one of the two Compose services;
- the three log lines: each one's text, level or fields changed. No test reads `.env.example` or `AGENTS.md`; the reviewers compare those with the table.
