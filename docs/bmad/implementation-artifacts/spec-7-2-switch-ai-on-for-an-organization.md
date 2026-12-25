---
title: 'Story 7.2: Switch AI on for an organization'
type: 'feature'
created: '2026-12-25'
status: 'done'
baseline_commit: '92610d49c280d592593bba4fa81178f4915df1cd'
route: 'dispatch'
review_loop_iteration: 1
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** From the first AI feature on, an organization's texts go to Microsoft. That may happen only because one of its members chose it (decision D5), and today there is nowhere to make or see that choice.

**Approach:** One row of settings per organization, off until a member switches it on: AI assistance, and the weekly digest, which needs AI assistance. One operation reads the settings and one changes them, over REST and GraphQL. The one that changes them says in its own description what is sent, and to whom.

## Boundaries & Constraints

**Always:**
- The table is DOMAIN's `AiSettings` as written: five columns, one `CHECK` (the digest is on only while AI is on), row-level security enabled and forced with the standard policy. No row means both are off.
- The result decides, not the request alone: the change is applied to the stored settings, and the digest may be on only if AI is on in the result. Switching AI off switches both off and forgets who switched it on.
- The row is locked before it is read, also when there is none yet, and stays locked until the change is stored. In a probe without the lock on 2026-12-25, AI was back on in 31 of 60 tries after a member had switched it off, and of two people switching it on for the first time one always got a database error.
- A request that changes nothing leaves a stored row exactly as it is, `updated_at` included.
- The organization and the person come from the session, never from the request.
- Reading and changing answer with the same fields, over REST and GraphQL: `available`, `enabled`, `enabledAt`, `enabledByUserId`, `weeklyDigestEnabled`, `weeklyDigestEnabledAt`. Any member may do both.
- `available` says whether this app holds a real AI provider. The switches work without one.
- The description of the changing operation is one text in the code, used by Swagger and by the GraphQL schema:
  > Switches AI assistance and the weekly digest on or off for the active organization. While AI assistance is on, WatchDog sends texts of this organization to Microsoft Azure whenever a member uses AI, and every Monday while the weekly digest is on: incident titles, statuses, impacts, times, numbers of updates and timeline texts, the internal notes among them for a postmortem; service names, states, uptime and whether the public page shows them; maintenance windows; monitor types and states, check counts and error codes; and what members type as a note or a question. The weekly digest needs AI assistance, so switching AI assistance off switches both off.

**Never:**
- No AI call, gate, limit or digest: those are stories 7.3 and later. No event, because DOMAIN's catalog has none for this. No history of earlier switches.
- No change to how REST reads `null`. Fastify turns it into `false` on every route, which `deferred-work.md` keeps for Epic 8. Here it can only switch something off.
- No change to `docs/genesis/`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Never touched | Read | Both off, the times and the person `null`. Reading stores no row | N/A |
| Switch AI on | Off, `enabled: true` | On, with this person and this time. The digest stays off | N/A |
| The same again | On, `enabled: true` from another member; or `{}` | The current settings. The row is exactly as it was | N/A |
| Both at once | Off, both `true` | Both on, with the same time | N/A |
| Digest on or off | AI on | Only the digest changes. AI keeps its person and time | N/A |
| Digest without AI | AI off, `weeklyDigestEnabled: true`; or `enabled: false` with it, in any state | Nothing changes, and no row is left behind | 409, saying that the digest needs AI |
| AI off, then on | Both on | Both off at once, the person gone. Later AI is on with the new person and time, and the digest stays off | N/A |
| Off against digest on | Both requests at the same moment, in either order | Both are off in the end | The digest request gets 200 if it was first, or 409. Never a 500 |
| Two first switch-ons | No row yet, two members at the same moment | Both get 200. The first one's person and time stay | N/A |
| `null` over GraphQL | `enabled` or `weeklyDigestEnabled` | Nothing changes | 400, naming the field |
| No session | Read or change | Nothing changes | REST 401; GraphQL `UNAUTHENTICATED` |
| Another organization | A member of B reads and changes; a REST body that names A's `orgId` | Only B's settings are read and changed | GraphQL refuses the unknown field |
| The person is deleted | AI on | AI stays on, `enabledByUserId` is `null` | N/A |
| A server without AI | No provider; a fake provider | `available` is `false`; `true` | Switching on works in both |
| Raw SQL | The digest set without AI | The row is refused | `CHECK` violation, 23514 |

</frozen-after-approval>

## Code Map

**Contracts to read:** DOMAIN `AiSettings`, AI.md 4.4 and the Inputs of section 3, ARCHITECTURE 7.1.

**Patterns to reuse:**
- `src/modules/monitoring/commands/update-monitor/` -- the slice to copy: handler (`assertMatchesSchema` before any SQL, lock, domain, write only if `changed`), route, resolver, SDL, schema. The spread of the body comes first and the ids from the session last.
- `src/modules/service/queries/list-service-groups/` -- a query without arguments, so without a `.schema.ts`.
- `src/modules/service/dtos/service-group.*` -- presenter, response DTO and SDL type; `src/modules/monitoring/dtos/monitor.*` for a nullable time. In SDL a time is `String` and a user's id `ID`.
- `src/modules/notification/database/notification-cursor.repository.ts` `lockForPass` -- insert if missing, then lock and read. Ours locks `for no key update`.
- `src/modules/monitoring/domain/monitor.domain.ts` `applyUpdate` -- returns the new state and `changed`. Times are `new Date()`, one reading per change.
- `src/modules/maintenance/domain/maintenance.errors.ts` -- `ConflictException` subclasses.
- `src/modules/monitoring/index.ts` -- `Dependencies` and the action creator. Files named `*.repository.ts`, `*.domain.ts` and `*.handler.ts` register themselves.
- `db/migrations/20261022120000_create_notification_deliveries.sql` -- style, policy, and `org_id text primary key references "organization" ("id") on delete cascade`. Other tables refer to a person with `references "user" ("id") on delete set null`.
- `src/shared/testing/`: `tenant.ts` (`signUpWithOrg`, `addMember`), `graphql.ts` (`gql`), `locks.ts` (`holdTransaction`, `waitUntilBlockedBy`), `llm.ts` (`FakeLlmProvider`). `src/modules/maintenance/maintenance-edit-concurrency.integration.test.ts` `against` shows the order: hold, start, prove the wait, commit.

**Tests that list things, and fail until this story is in them:**
- `src/shared/db/foreign-table-allowlist.spec.ts` -- `OWNED` and `FOREIGN`.
- `src/shared/api/graphql-mutations.integration.test.ts` -- one entry per mutation. `returns` knows `true`, the same id and a new id, but no object.

**Proven by probe on 2026-12-25:**
- A fake registered with `app.diContainer.register({ llmProvider: asValue(fake) })` between `buildApp()` and `app.ready()` is the one the handlers get.
- An SDL file may import a constant into a `"""` description. It reaches the schema under `tsx` and in the built image, and dependency-cruiser allows it. It also allows a handler to import `infrastructure/`.
- REST lets unknown keys through to the handler's payload, so an `orgId` in the body is a real attempt.
- A GraphQL request that ends in one `ExceptionBase` answers with that error's HTTP status, so 409 here.

**Not to change:** other modules, `docs/genesis/`, `db/better-auth-schema.sql`, applied migrations, `src/server/di/index.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/20261225120000_create_ai_settings.sql` -- the table, with a comment on what no row means, and a working `migrate:down`. Defaults: `updated_at` only.
- [x] `src/modules/ai/domain/ai-settings.types.ts`, `ai-settings.domain.ts` (+ `.spec.ts`), `ai.errors.ts` -- `applyUpdate(current, patch, userId)` gives `{ settings, changed }` or throws `WeeklyDigestNeedsAiError` (409). The spec runs every valid state (off; AI on; both on) against every patch (each field `true`, `false` or absent) and compares the whole result.
- [x] `src/modules/ai/domain/ai-data-notice.ts` -- the description above, word for word.
- [x] `src/modules/ai/infrastructure/unavailable-provider.ts` (+ `.spec.ts`) -- `isAiAvailable(provider)`: anything but the unavailable one. Story 7.3 can use it too.
- [x] `src/modules/ai/database/ai-settings.repository.ts` -- `find(tx)`, `lockForUpdate(tx)`, `update(tx, settings)`.
- [x] `src/modules/ai/queries/get-ai-settings/`, `src/modules/ai/commands/update-ai-settings/` -- handler, route, resolver and SDL each, and the `.schema.ts` of the change (two optional booleans). `GET` and `PATCH /v1/ai/settings`, tag `ai`; `aiSettings: AiSettings!`; `updateAiSettings(input: UpdateAiSettingsPayload!): AiSettings!`.
- [x] `src/modules/ai/dtos/` -- the response DTO, the SDL type `AiSettings` and one presenter for all four operations.
- [x] `src/modules/ai/index.ts` -- the new dependencies and `aiActionCreator`.
- [x] `src/modules/ai/ai-settings.integration.test.ts` -- every row of the matrix, over REST and GraphQL where both can ask it. It compares whole rows and whole answers. Each race runs with a held transaction in both orders, and the first of them also as real pairs of requests.
- [x] `src/shared/db/foreign-table-allowlist.spec.ts`, `src/shared/api/graphql-mutations.integration.test.ts` -- `ai` owns `ai_settings` and reads nothing foreign; an entry for `updateAiSettings`, with a kind for an operation that returns an object.

**Acceptance Criteria:**
- Given a database at master's schema, when the migration runs up, down and up again, then the table matches DOMAIN, and `tenant-rls-coverage.integration.test.ts` passes.
- Given the running app, when Swagger and the GraphQL schema are read, then both descriptions of the change are the text above, and a test names each thing that is sent, so that none can be dropped from it unseen.
- Given the shared database, when this story is tested, then it stays at master's schema: the branch uses a database of its own.
- Given each promise of this spec, when it is broken on purpose, then its test fails, and Implementation Notes say which break was caught (Constraint 11).

## Implementation Notes

Decisions the spec left open:

- A request that changes nothing in an organization without a row may leave the empty row, which means the same as no row. Removing it again would be a delete that nothing needs.
- The refusal says "The weekly digest needs AI assistance."
- `available` carries a description in both schemas: the switches work without a provider.
- No test of its own proved that a table's policy keeps organizations apart: the coverage test only counts policies, and every query of the repository names the organization. The integration test therefore also tries it with raw SQL.

Surprise: `insert … on conflict do nothing` also waits for an update in progress on the row it conflicts with. So a race test that updates the row, and then starts the request, passes without the lock. The tests take only the lock first, prove that the request waits, and then make the change.

Breaks tried on 2026-12-25, in copies without `.env`. Those that need a database used the branch's own, and a broken migration one of its own. Each made its test fail.

- Rule: a repeat renewing the time or the person, or counting as a change; AI off leaving the digest on, or keeping the person; a digest without AI; `updated_at` not moving.
- Race: no lock; no row created before the lock.
- Table: no `CHECK`; an open policy; row-level security not forced, or not enabled; a deleted person deleting the row.
- Operations: the ids of the body taken before those of the session; `null` let through over GraphQL, or a text over REST; switching off refused where AI was never on; reading storing a row; each of the four without its session check; `available` wrong in reading, in changing, in the helper, and with the real provider; the person missing from the row or from the answer.
- Text: missing in Swagger or in the GraphQL schema; without Microsoft Azure, the numbers of updates, the internal notes, what the public page shows, monitor states, or what members type.
- Lists: the table missing from the allowlist; the mutation missing from its registry; a field named differently in GraphQL.

Checks on the finished code, 2026-12-25, on the branch's own database: `check`; 723 unit tests, with and without `.env`; 997 integration tests; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. No failure. The migration went up, down and up again, and gave the same table.

## Spec Change Log

- 2026-12-25, review pass 1, finding 2 (intent gap). The approved text left out three things that AI.md section 3 sends: an incident's number of updates, whether the public page shows a service, and a monitor's state. This text is how an organization agrees to what is sent, so it has to name them. **The owner approved the new words the same day.** Changed: the text in the frozen block, the constant, and the list in the integration test. Known-bad state avoided: trusting that list to notice an omission. It holds what the text says, so an input that the text never named passes it. Whoever adds an input to AI.md section 3 has to compare by hand, as the comment above the constant says. KEEP: all the rest. Nothing was taken back.

## Review Triage Log

Pass 1, three reviewers through OpenCode, all at high effort: blind hunter (Qwen4 Max), edge cases (Kimi K3.1 Pro), verification gaps (GLM-5.4). The second found nothing. Before them, three free models had started; one of these (Hy4 Flash, verification gaps) finished, found no gap, and made the remark in #15.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | blind | A request that changes nothing leaves an empty row in an organization that had none, and no test covers it | low | Real. The row means the same as no row, but the migration did not say so, and nothing tried a member switching AI off where it was never on | patch: the comment, and a test that sends `enabled: false` and `{}` there |
| 2 | blind | The text leaves out a monitor's state and its failures in a row, whether the public page shows a service, and an incident's number of updates | medium | Real for three of them. "Check counts" names the failures in a row | intent gap: see the change log |
| 3 | blind | No plan and no record of the breaks for this story | false | The plan was kept from this reviewer on purpose. The record is under Implementation Notes | reject |
| 4 | blind | `sprint-status.yaml` still says `in-progress` | false | It becomes `review` when the review is over, in the same commit | reject |
| 5 | blind | The patch is cut off at its end | false | `git apply --check` accepts the whole patch on the baseline | reject |
| 6 | blind | No test of a value that REST refuses | low | Real. Only `null` over GraphQL was tried | patch: a test with a text for each field |
| 7 | blind | `isAiAvailable` asks for the class, so a wrapper around the placeholder would count as a provider | false | Nothing wraps it. Since #13 a test compares the class and the answer of the provider that each app holds, so a wrapper would fail there | reject |
| 8 | blind | The list of mutations only checks that the answer is an object | low | True. That list proves that each mutation runs. `ai-settings.integration.test.ts` compares the whole answer, and caught the break that leaves the person out | reject: covered |
| 9 | blind | Nothing records who switched AI off, or earlier periods | low | True, and decided: the approved plan has no event and no history of earlier switches | reject: the intent excludes it |
| 10 | blind | The presenter has no unit test | low | True, as of every presenter here. The integration tests compare whole answers | reject: covered |
| 11 | blind | Only `available` is described in the two schemas | low | Real for `enabledByUserId`, which is `null` for two reasons. Swagger marks the times as `date-time`, and the other names speak for themselves | patch: a description of that field |
| 12 | blind | `update` would not notice a missing row | false | `lockForUpdate` throws when there is none, and its lock lasts until the commit, so nobody can delete the row in between | reject |
| 13 | gap | Nothing proves that `available` is true with the real provider | medium | Real. A check that only the fake passes would have gone unnoticed, on just the servers that have a provider | patch: `real-ai-provider.spec.ts` asks it of both apps |
| 14 | gap | No record of the breaks | false | As #3 | reject |
| 15 | free | Two cases of `real-ai-provider.spec.ts` failed once, because their processes ended without an exit code | low | Real. The helper stops a process after 60 seconds, and the integration suite and the other reviewers' tests were running at that moment. Both passed when repeated, and in every run since | reject: only on a machine this busy |

Pass 2, after the new words were in: one reader compared the text with AI.md value by value and checked the last edits (Kimi K3.1 Pro), the other looked for forgotten cases in the whole change (GLM-5.4), both at high effort. No code changed.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 16 | text | The text still leaves out single values: the impact on each service in a postmortem; a maintenance window's title, state and times; the number of services without a failed check; today's date; our fixed instructions | false | Each of the organization's values belongs to something the text names: "impacts", "maintenance windows" (the story's own words) and "uptime". The date and the instructions are not the organization's | reject |
| 17 | text | "Every Monday" says too much: after a week in which nothing happened, nothing is sent | low | True, and the safe way round. The words are those of the story's condition | reject: the intent says it |
| 18 | text | The list in the test leaves out what #16 names | false | As #16 | reject |
| 19 | edge | No `CHECK` that the person is `null` while AI is off | low | Only `update` writes the row, with what `applyUpdate` gives, and the tests compare whole rows | reject: DOMAIN and the approved plan have one `CHECK` |
| 20 | edge | `isAiAvailable` would call `undefined`, or a second copy of the class, available | false | `src/server/di/index.ts` always registers one of two objects, and uses the same class | reject |
| 21 | edge | The times come from the application's clock, which may step back | low | True, and decided: see Design Notes. Nothing orders by them | reject |
| 22 | edge | When the request of a race test fails at once, the test waits 10 seconds and does not show that failure | low | True. The message still names the request and says that it never waited. Every race test here works this way | reject: the fix adds a branch for a failure nobody has met |

## Design Notes

**Why the first switch-on creates the row before it locks.** `select … for no key update` locks nothing when there is no row, so two first requests would both insert. `insert … on conflict (org_id) do nothing` makes the second wait for the first. It then reads what the first stored. A 409 rolls the empty row back with everything else.

**Why `available` asks the provider and not the settings.** A test app holds the unavailable provider even on a machine whose `.env` has a key. The answer must be about the provider that a call would reach.

**Why times come from the application.** They are stored in milliseconds, so a row that is read and written back keeps the exact time. No test may compare two times by order, because the clock of the owner's machine steps back.

## Verification

**Commands**, with the AI variables unset, and with both database URLs pointing at the branch's own database:
- `pnpm run check`, `pnpm run test`, and `pnpm run test` with `.env` moved aside -- expected: no failure.
- `pnpm run test:integration`, `pnpm run test:e2e`, `pnpm run auth:schema:check` -- expected: no failure, after `dbmate up`.
- `pnpm run test:compose` on its own stack -- expected: the image starts with the new migration.
