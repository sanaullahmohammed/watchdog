# Deferred work

Conventions, set by Epic 9 retro action item 8 (2026-10-09):
- **`target:`** Every entry ends with a `target:` line. It names the one epic or trigger that should pick the entry up. The delivery order of epics is owned by ROADMAP section 2 (see `epics.md` Epic List).
- **Places since 2026-12-31.** The plan of Epic 8 gave each open entry one place: a story, "After version 1" or "Accepted for version 1", the last two with the reason. `docs/bmad/planning-artifacts/epic-8-open-decisions.md` has the whole list. A new entry names a story of Epic 8 or "After version 1". Before that day, "Epic 8 (default)" meant that no source named an earlier point.
- **"AGENTS.md edit"** is housekeeping for the dev loop, done with the next change to AGENTS.md.
- **"Genesis edit (owner)"** changes a document in `docs/genesis/` first, as the project policy requires. An edit that belongs to a code change goes with that change.
- **Several source specs on one entry** means it merges duplicates of one defect.

## From Story 9.1 (2026-10-06)

- source_spec: `spec-9-1-graphql-service-validation.md`
  summary: `description` has no `maxLength` in the create or update request schemas, so an arbitrarily long description is stored on both surfaces.
  evidence: Review Triage Log #18; both schemas declare `description` as a bare `Type.String`. Fixing it edits the TypeBox schemas, which Story 9.1 may not.
  target: Story 8.2 (planned 2026-12-31).
- source_spec: `spec-9-1-graphql-service-validation.md`
  summary: `displayOrder` at or above 2^31 overflows the integer column and answers a masked 500 over REST only (GraphQL's signed 32-bit `Int` refuses it itself); the schemas set a minimum but no maximum.
  evidence: Review Triage Log #19; probe showed both validators accept 2147483648 and the column is `integer`.
  target: Story 8.2 (planned 2026-12-31).
- source_spec: `spec-9-1-graphql-service-validation.md`, `spec-9-4-graphql-maintenance-validation.md`, `spec-9-6-read-service-groups.md`, `spec-epic-9-retro-1a-service-read-ids.md`, `spec-5-2-list-a-services-monitors.md`
  summary: A uuid is not canonical when it reaches Postgres, and the caller gets a masked 500 instead of a 400. Two forms. `urn:uuid:<uuid>` passes the uuid format of both TypeBox and ajv, and Postgres refuses it. The same service UUID written in two letter cases passes `assertNoDuplicates` (an exact string compare) and hits the `maintenance_services` primary key, an unmapped 23505; incident `affectedServices` is likely the same. Every `format: 'uuid'` check is affected: the REST route params, the GraphQL mutation and read ids (`service(id)`, `incident(id)` over REST too, `incidentTimeline(id)`, `maintenanceWindow(id)`, `serviceGroup(id)`, `GET /api/v1/service-groups/:id`, and Story 5.2's `monitors(serviceId)` and `GET /api/v1/services/:serviceId/monitors`), and ids inside request bodies: `affectedServices[].serviceId` on incident create and update, `serviceGroupId` on service create and update, the service ids of maintenance schedule and update, and, since Epic 7, `incidentId` of a request for an AI draft and `aiDraftId` on a posted update and a move, and, since story 7.9, the reads of AI drafts (`aiDraft(id)`, `GET /api/v1/ai/drafts/:id` and the `incidentId` filter of `aiDrafts` and `GET /api/v1/ai/drafts`). A posted update also announces the incident's id as the request spelled it (`incident.update_posted`), so a listener that compares ids as text misses one written in capital letters. Decide whether `assertUuid` and the schemas should require the plain lowercase form, or normalize ids; one change could fix both.
  evidence: Story 9.1 Review Triage Log #20, Story 9.4 #15 and #16, Story 9.6 #6, retro 1a #13, and Story 5.2 E1/E5/B2. `typebox-guard.ts:78` checks `format: 'uuid'` only, and the `ajv-formats` uuid regex allows the `urn:uuid:` prefix. `maintenance.repository.ts` maps only 23503. The retro 1c review reproduced the `urn:uuid:` case for `incident(id)` and `incidentTimeline(id)` over both surfaces. Story 7.6 (2026-12-28) reproduced it for `POST /api/v1/ai/incident-update-drafts`, and the event's id in capital letters. Pre-existing on both surfaces.
  target: Story 8.2 (planned 2026-12-31).
- source_spec: `spec-9-1-graphql-service-validation.md`, `spec-9-3-graphql-incident-validation.md`
  summary: Whitespace-only text is stored on both surfaces: service names, and an incident `message` on create and transition, whose schemas have `minLength: 1` without post-update's `pattern: '\S'`. Whether to refuse it is a product rule.
  evidence: Story 9.1 Review Triage Log #21 and Story 9.3 #14. Pre-existing on REST and GraphQL. Fixing it edits the TypeBox schemas.
  target: Story 8.2 (planned 2026-12-31).
- source_spec: `spec-9-2-anonymous-graphql-rate-limit.md`
  summary: Authenticated callers are never rationed, and sign-up is open, so anyone can mint a session that exempts them from the GraphQL limit. Decide on an authenticated limit before production exposure.
  evidence: `isRationedGraphqlRequest` exempts any valid session; Better Auth sign-up needs no invitation.
  target: Story 8.7 (planned 2026-12-31). Earlier note: Before production exposure (Epic 8 at the latest).
- source_spec: `spec-9-1-graphql-service-validation.md`, `spec-9-4-graphql-maintenance-validation.md`, `spec-5-1-create-and-update-a-monitor.md`
  summary: REST bodies go through Fastify's default ajv options, which differ from GraphQL and from the handler's own schema check, and Postgres refuses what none of them stops. Every slice behaves this way, so it is one cross-cutting change, since the global options affect every REST route. (1) `null` is coerced (`coerceTypes`) to `0`, `false` or `""` before the handler, so REST accepts nulls GraphQL refuses and stores different values where GraphQL stores NULL: `displayOrder: null` gives 0, `enabled: null` becomes `false`, and a maintenance `description: null` on schedule or update is stored as `""` through the union's string branch. (2) Unknown keys are silently stripped (`removeAdditional`): a PATCH carrying `type`, a misspelled `config` key, and a misspelled `aiDraftId` on a posted update or a move, which publishes the text without the record of its approval (story 7.6). (3) A U+0000 character in a string field (a monitor's name or keyword, a service's name) reaches Postgres, which rejects it in `text` and `jsonb`; the unmapped error is masked as a 500 instead of a 400. Unverified for monitors; for an incident's message it was tried on 2026-12-28 (500 over REST for a posted update and a move, and over GraphQL for a posted update). The class is pre-existing for every slice. Settle which behaviour is intended.
  evidence: Story 9.1 Review Triage Log #22 and the Story 9.4 spec review probe (real Fastify with `updateMaintenanceRequestDtoSchema` answered `PATCH {"description":null}` with 200 and `{"description":""}`); Story 5.1 Review Triage Log loop-1 E1/E2/B11/E3 (`src/server/build-app.ts:36-40` sets only `keywords`, leaving `removeAdditional` and `coerceTypes` at Fastify's defaults) and loop-1 E11 and pass-2 E5 (settle (3) by sending `"name": "a\u0000b"` to `POST /api/v1/monitors` and reading the status). The retro 1a entry on REST-versus-GraphQL row comparison would catch a regression of (1).
  target: Story 8.1 (planned 2026-12-31).
- source_spec: `spec-9-2-anonymous-graphql-rate-limit.md`
  summary: The anonymous GraphQL limiter looks up the session before checking the bucket, so a caller replaying a validly signed but signed-out session token costs one session query per request even after its bucket is spent. Unsigned or forged cookies cost nothing, because Better Auth refuses them before querying.
  evidence: Story 9.2 Review Triage Log #4; `node_modules/better-auth/dist/api/routes/session.mjs` returns null on a failed signed-cookie check before any query. Revisit with the 9.2 authenticated-limit entry.
  target: Accepted for version 1 (owner, 2026-12-31): It costs 0.7 ms of processor time beside the 0.8 ms of the refusal itself (measured 2026-12-31), and nobody else waits for it. Earlier note: Before production exposure (Epic 8 at the latest).

## From Story 9.3 (2026-10-07)

- source_spec: `spec-9-3-graphql-incident-validation.md`, `spec-9-4-graphql-maintenance-validation.md`
  summary: A date that passes ajv's `date-time` on both surfaces can still be refused by Postgres as a masked 500. This covers an incident's `startedAt` and a maintenance window's `scheduledStartAt` and `scheduledEndAt`, and there are two causes. Year 0000, such as `0000-01-01T00:00:00Z`, is refused with "date/time field value out of range". An offset that pushes the instant past year 9999, such as `9999-12-31T23:59:59-23:59`, becomes a `Date` that postgres.js sends as `+010000-01-01T23:58:59.000Z`, and Postgres refuses that with "time zone displacement out of range". Postgres itself stores far later years, so the fix is to bound the accepted years, or to change how dates are serialized.
  evidence: Story 9.3 spec review probe and Review Triage Log #16, and Story 9.4 #14. ajv-formats accepts year 0000, and `new Date` parses it. Both Postgres errors were reproduced with a `::timestamptz` cast on 2026-10-09. postgres.js serializes a `Date` with `toISOString()` (`node_modules/postgres/src/types.js:31`). Pre-existing on REST and GraphQL.
  target: Story 8.2 (planned 2026-12-31).
- source_spec: `spec-9-3-graphql-incident-validation.md`
  summary: `affectedServices` has no `maxItems`, so a very long list is validated in full before refusal; the message is capped at ten fields but the work is not.
  evidence: Story 9.3 Review Triage Log #15; bounded by the body limit, pre-existing on both surfaces.
  target: Story 8.2 (planned 2026-12-31).

## From Story 9.5 (2026-10-07)

- source_spec: `spec-9-5-organization-slug-rule.md`
  summary: Better Auth's `POST /api/auth/organization/check-slug` still answers "available" for an untaken slug outside the rule, which create then refuses with `INVALID_ORGANIZATION_SLUG`. Apply the rule there too (a `hooks.before` on that path) or disable the endpoint, before any client relies on it.
  evidence: Story 9.5 Review Triage Log #3; `crud-org.mjs:151-159` checks only existence. No WatchDog code calls it today.
  target: Story 8.2 (planned 2026-12-31). Earlier note: Before any client calls `check-slug`; Epic 8 (default) otherwise.

## From Story 9.6 (2026-10-07)

- source_spec: `spec-9-6-read-service-groups.md`
  summary: The admin GraphQL `Service` type exposes `serviceGroupId` but no `group: ServiceGroup` field, so a client joins services to groups itself. Decide whether to add the field.
  evidence: Story 9.6 Review Triage Log #7; changing `Service` was outside Story 9.6.
  target: After version 1 (owner, 2026-12-31): A client can join the two lists itself. It comes when a client asks for it. Earlier note: When a client needs services with their groups; Epic 8 (default) otherwise.
- source_spec: `spec-9-6-read-service-groups.md`
  summary: REST route schemas declare only their success response, so the generated API description shows no 400, 401 or 404. Settle with API documentation (audit F-10, Epic 8).
  evidence: Story 9.6 Review Triage Log #8; pre-existing across every route.
  target: Story 8.18 (planned 2026-12-31). Earlier note: Epic 8 (API documentation, audit F-10).

## From Story 9.7 (2026-10-07)

- source_spec: `spec-9-7-read-one-incident.md`
  summary: Two clients editing one incident from separate reads still silently drop each other's affected services, because `PATCH`/`updateIncident` replaces the whole list with no precondition and the detail read carries no `updatedAt` or version. Decide on optimistic concurrency (a version or `updatedAt` precondition) before more than one operator edits at once.
  evidence: Story 9.7 Review Triage Log #6; `update-incident.handler.ts` replaces the list unconditionally. Pre-existing in the edit; the new read makes the single-client round trip safe, not the two-client one.
  target: Story 8.16 (planned 2026-12-31). Earlier note: Before two operators edit one incident at once.

## From Story 9.9 (2026-10-07)

- source_spec: `spec-9-9-close-auth-pool.md`
  summary: No test proves the api's shutdown finishes `fastify.close()` (drain, auth pool) before `closeDbConnection()`; removing `syncClose: true` would pass every suite.
  evidence: Story 9.9 Review Triage Log #7. A meaningful test spawns the api, starts a slow event handler, sends SIGTERM and checks the handler's database work completed.
  target: Story 8.12 (planned 2026-12-31). Earlier note: Epic 8 (boot and container checks, audit F-11).

## From Story 9.13 (2026-10-08)

- source_spec: `spec-9-13-sql-log-redaction.md`
  summary: Values inside a Postgres error still reach the logs. They appear in its `message` and `detail`, such as `invalid input syntax for type integer: "..."` or a unique-key violation's `Key (email)=(...)`, and in `where`, `hint` and `internal_query`. Story 9.13 redacts only the `parameters` and `args` properties. Redact or replace every field postgres.js copies onto the error before subscriber addresses are stored. Settle it with the 9.13 entry on nested errors: a recursive scrub in the serializers would likely hold both fixes.
  evidence: Story 9.13 Boundaries (Never) and Review Triage Log #7; `err.message` and `err.detail` are logged by `logFailure` and the worker.
  target: Epic 6 prerequisite. Story 6.1 (written 2026-10-21) carries it. RESOLVED by story 6.1 (2026-10-21): the `err` and `error` serializer of every application logger (`serializeError` in `src/shared/db/sql-debug.ts`) redacts a database error's `message`, `detail`, `where`, `hint`, `internal_query` and `internalQuery`, and the message inside its stack, and a line's `msg` is `Database error <code>` instead of its message. `logFailure` logs a Fastify request refusal by its `FST_ERR_` code.
- source_spec: `spec-9-13-sql-log-redaction.md`
  summary: Log redaction covers only top-level `err.parameters`, `err.args`, `error.parameters` and `error.args`. In debug mode, a database error wrapped in another error, inside an `AggregateError`, serialized through `ExceptionBase.toJSON` (which stringifies its `cause`), logged under another key, or printed with `console.error` (seed failures, the event bus's default reporter) still prints parameter values. Consider a recursive scrub in the `err`/`error` serializers before Epic 6, together with the 9.13 entry on values in Postgres error fields.
  evidence: Story 9.13 Review Triage Log #4 and #5. The Epic 9 retro (DR-5) confirmed the `cause` path: `ExceptionBase.toJSON` writes `cause: JSON.stringify(this.cause)` (`src/shared/exceptions/exception-base.ts:52`), and at debug level postgres.js makes `parameters` enumerable, so a database error passed as a cause would print its values. Unverified in practice: nothing in `src` passes a database error as a cause, and `DatabaseErrorException` exists but nothing constructs it today.
  target: Epic 6 prerequisite. Story 6.1 (written 2026-10-21) carries it. RESOLVED by story 6.1 (2026-10-21): the scrub recurses into a `cause`, `AggregateError` members and properties, to depth 8, and redacts `parameters` and `args` on any error at any depth. A `logMethod` hook scrubs an error passed bare or under any other top-level key. `ExceptionBase.toJSON`, the event bus's default reporter and the seed go through it; nothing in WatchDog's code prints an error with `console.error`. Better Auth's own logger is out of scope (story 6.1 Never).

## From Story 9.14 (2026-10-08)

- source_spec: `spec-9-14-revoke-service-delete.md`
  summary: Because the runtime role can insert and delete rows in dbmate's `schema_migrations`, a migration can be recorded as applied when it never ran (or hidden), so a revoke like this story's could appear applied while absent; a bare `dbmate up` or `down` as that role does exactly this. The fix is a migration revoking `watchdog_app`'s privileges on `schema_migrations`.
  evidence: Story 9.14 Code Map.
  target: Story 8.14 (planned 2026-12-31).

## From Epic 9 retro item 1a (2026-10-08)

- source_spec: `spec-epic-9-retro-1a-service-read-ids.md`
  summary: The REST-versus-GraphQL row comparison covers service create only; service update and service-group create and update are not compared, though REST's null coercion can store different values there.
  evidence: Review Triage Log #8; `service-input-validation.integration.test.ts` "stores the same columns over REST and GraphQL" creates only. Settle it with the REST request options entry.
  target: Story 8.1 (planned 2026-12-31).

## From Epic 9 retro item 2 (2026-10-08)

- source_spec: `spec-epic-9-retro-2-worker-health-idle-passes.md`
  summary: The api lists `closeDbConnection` unguarded in graceful-server's `closePromises` with `syncClose: true`, so a rejection there skips the remaining steps and the exit, the gap the worker's `closeWorker` now closes.
  evidence: Review Triage Log #12; `src/api.ts:34` lists `closeDbConnection` bare, `:25` sets `syncClose: true`, and the comment at `:19-24` describes the skip. Pre-existing.
  target: Story 8.12 (planned 2026-12-31). Earlier note: The next change to `src/api.ts`; Epic 8 (default) otherwise.

## From Epic 9 retro item 4 (2026-10-09)

- source_spec: `spec-epic-9-retro-4-shared-test-helpers.md`
  summary: Maintenance suites still define their own window fixture, which duplicates the shared `scheduleMaintenance`: `schedule` in `end-maintenance` and `read-maintenance`, and `createWindow` in `maintenance-input-validation`. Item 4 named only `createService`, `createGroup`, `declare`, `capturing` and `gql`, so these stayed. (`schedule-maintenance`'s and `maintenance-input-validation`'s `schedule` return the raw response for the test to assert on, so those are not fixtures.)
  evidence: Review Triage Log #3; `grep -rnE "(function|const) (schedule|createWindow)\b" src --include='*.test.ts'`.
  target: After version 1 (owner, 2026-12-31): Tests only, no effect on users. The next change of those suites takes it along. Earlier note: The next story that touches a maintenance suite.
- source_spec: `spec-epic-9-retro-4-shared-test-helpers.md`
  summary: 22 test files still declare `const ORIGIN = 'http://localhost:3000'`, a copy of `TEST_ORIGIN` from `src/shared/testing/tenant.ts`. Migrated files now send both: the fixtures send `TEST_ORIGIN`, the file's own requests send `ORIGIN`.
  evidence: Review Triage Log #4; `grep -rln "const ORIGIN = 'http://localhost:3000'" src`.
  target: After version 1 (owner, 2026-12-31): Tests only. The next change of each file takes it along. Earlier note: The next story that touches one of those suites.

## From Story 5.6 (2026-10-16)

- source_spec: `spec-5-6-record-a-check-result-and-count-consecutive-failures.md`
  summary: Recording a check result can deadlock with an organization delete. The record takes the monitor's row lock, then the foreign key's `for key share` on `"organization"`; the delete takes the organization row, then cascades into `monitors`. Postgres aborts one after 1 s, so either the org delete fails once or one result for a dying organization is lost. The fix reverses 5.6's frozen lock-first order or locks a Better Auth row from monitoring. The 5.6 Code Map's "no deadlock path" is wrong for this case.
  evidence: Review Triage Log B3; the migration's own note at `db/migrations/20261009130000_create_check_results.sql:84`. Deferred by the owner at the start of Story 5.7 (2026-10-16). Settle with a concurrency test racing an org delete against `recordCheckResultCommand`.
  target: Accepted for version 1 (owner, 2026-12-31): Postgres ends it after a second. At most one result of an organization that is being deleted is lost, or the deletion is repeated.

## From Story 5.9 (2026-10-16)

- source_spec: `spec-5-9-run-checks-on-the-worker-s-own-loop.md`
  summary: The real worker's SIGTERM path is now tested, but shutdown's use of `closeWorker` (the pool still ends when `app.close()` fails, DR-4) is proven only by the `closeWorker` unit-level test. Shutdown calling `app.close()` and `closeDbConnection()` directly would pass every happy-path test. Settling it needs a fault-injection seam in `startWorker`.
  evidence: Review of Story 5.9; the retro item 2 shutdown entry, removed with this story, had this half still open.
  target: Accepted for version 1 (owner, 2026-12-31): The rule itself has a test. What is left is one call, and it would need a seam built only for a test.

## From Story 5.12 (2026-10-17)

- source_spec: `spec-5-12-fill-the-90-day-uptime-in-the-public-payload.md`
  summary: `ROLLUP_RETENTION_DAYS` accepts values below 90. Pruning would then empty the older part of every public 90-day bar, and those days would read as "no checks ran". The minimum could be the window length.
  evidence: Review Triage Log E1; `src/config/check-results-env.ts` (minimum 1, from 5.11's frozen rule); DOMAIN, Public status page.
  target: Story 8.14 (planned 2026-12-31).

## From Story 5.13 (2026-10-17)

- source_spec: `spec-5-13-order-the-admin-timeline-by-sequence-not-the-clock.md`
  summary: `sequence` is insert order, not commit order. Two posted updates hold only `for share` and can commit in either order, so a reader can see N+1 before N exists. A notification cursor moved from the stamp to `sequence` would still need its overlap.
  evidence: Review pass 1, E3/B3. The same holds for `created_at` today; ARCHITECTURE's cursor "reads with an overlap".
  target: Epic 6, the notification pass's cursor (ARCHITECTURE 5.6). Retargeted 2026-10-18 while writing Epic 4's stories: Epic 4 keeps no cursor, since a public stream starts from the current page and an admin subscription carries signals only (ARCHITECTURE 5.4). Story 6.6 (written 2026-10-21) carries it: its cursor re-reads `NOTIFICATION_CURSOR_OVERLAP_SECONDS` behind itself. RESOLVED by story 6.6, recorded 2026-12-23: "owes an entry that commits after a later one was read, on the next pass" in `queue-email-notifications.integration.test.ts` holds it.
- source_spec: `spec-5-13-order-the-admin-timeline-by-sequence-not-the-clock.md`
  summary: The `incident_updates_sequence` backfill and its `setval` run only against an empty table in CI, and no test starts from pre-migration data. They were checked by hand on 119 local rows.
  evidence: Review pass 1, B9/V1. The repo has no pattern for testing a migration against existing rows. Settle it with one if a later migration also backfills.
  target: Accepted for version 1 (owner, 2026-12-31): It has run. A new installation has no such rows.

## From the Epic 5 retrospective (2026-10-17)


- source_spec: `spec-5-6-record-a-check-result-and-count-consecutive-failures.md`, `spec-5-15-open-a-draft-when-a-monitor-breaches-its-threshold.md`, `spec-5-16-reconcile-missed-drafts-each-pass.md`
  summary: The two draft paths disagree about archived services. A check in flight when its service is archived can still open a critical draft through the event path, while the 5.16 reconciler never would. The window is one check timeout. Make the event path refuse an archived service and a disabled monitor, as the reconciler does, and test it by archiving mid-flight.
  evidence: Epic 5 retro DR-2. 5.6 rejected E2 ("A service archived while its check is in flight still gets state events") on the premise that "5.10 and 5.15 consumers read the service themselves". 5.10 does (`recompute-service-status.integration.test.ts:680`); 5.15 does not (`create-draft-from-monitor.handler.ts` never reads the service, and `insertDraftIfAbsent` in `incident.repository.ts` checks only other incidents); `listAtThreshold` in `monitor.repository.ts` filters `m.enabled and s.archived_at is null`. No case in `monitor-draft.integration.test.ts` or `record-check-result.integration.test.ts` archives a service.
  target: Story 8.13 (planned 2026-12-31). Earlier note: Epic 8 (default); Epic 5 retro item 2.
- source_spec: `spec-5-3-keep-check-results-in-monthly-partitions.md`, `spec-5-11-refresh-daily-uptime-rollups.md`
  summary: Partition retention does not wait for a failed rollup. `runWorkerPass` runs partition maintenance whatever `orgFailed` says, so an organization whose refresh fails on every pass for `CHECK_RESULTS_RETENTION_DAYS` (30) loses those days; they are logged as "lost to retention". Decide whether maintenance should skip, or keep, the months an unrefreshed organization still needs.
  evidence: Epic 5 retro DR-3; `src/worker.ts` runs maintenance after the organization loop whatever `failed` is, and `check-result-partitions.integration.test.ts:559` and `:583` pin that it still runs. ARCHITECTURE 6.1 now records the exception.
  target: Story 8.14 (planned 2026-12-31).
- source_spec: `spec-5-3-keep-check-results-in-monthly-partitions.md`
  summary: The `SECURITY DEFINER` drop function takes any retention of at least 1 day from `watchdog_app`, so the append-only revoke on `check_results` does not stop the application role dropping every month but the current one. A floor on the argument (or on `CHECK_RESULTS_RETENTION_DAYS`) is a genesis decision, since ARCHITECTURE 6.1 decided the argument is passed in.
  evidence: Epic 5 retro DR-3; `db/migrations/20261009130000_create_check_results.sql` (`p_retention_days < 1` is the only check) and `src/config/check-results-env.ts` (minimum 1).
  target: Story 8.14 (planned 2026-12-31). Earlier note: Epic 8 (default), changing ARCHITECTURE 6.1 first (owner).
- source_spec: `spec-5-1-create-and-update-a-monitor.md`
  summary: The target guard leaves NAT64 and CGNAT open. A hostname whose AAAA record is `64:ff9b::a9fe:a9fe` reaches `169.254.169.254` on a host with a NAT64 gateway. Classify `64:ff9b::/96` and `64:ff9b:1::/48` by the IPv4 address they embed, as IPv4-mapped addresses already are, and decide CGNAT (`100.64.0.0/10`). Change ARCHITECTURE 6.5 first.
  evidence: Epic 5 retro DR-5 and decision 3. ARCHITECTURE 6.5 lists the ranges the rule does not classify; the omission is a recorded decision (spec-5-1 B4/B5/E6/E7) with no reason given.
  target: Story 8.13 (planned 2026-12-31). Earlier note: Before production exposure; Epic 5 retro item 4 (owner decides the rule, then the dev loop).
- source_spec: `spec-5-1-create-and-update-a-monitor.md`, `spec-5-4-http-and-keyword-checks-behind-the-target-guard.md`
  summary: The check-time guard uses the same one-try resolver as configure time, so one dropped DNS packet is a failed check, and a hostname known only to `/etc/hosts` never resolves at check time. Decide whether the connect-time guard should retry, and how it should treat `/etc/hosts`.
  evidence: Epic 5 retro DR-6. `guardHost` falls back to `defaultLookup` (`guarded-connect.ts:122`), which is `new Resolver({ timeout, tries: 1 })` (`target-safety.ts:279`). ARCHITECTURE 6.5 now says both times share it.
  target: Story 8.13 (planned 2026-12-31).
- source_spec: `spec-5-4-http-and-keyword-checks-behind-the-target-guard.md`
  summary: A server that ignores `accept-encoding: identity` and returns gzip makes a keyword check search compressed bytes.
  evidence: Epic 5 retro, lower findings; `src/modules/monitoring/checks/http-check.ts:56`; spec-5-4 E2.
  target: After version 1 (owner, 2026-12-31): Rare, and the check fails loudly instead of passing wrongly.
- source_spec: `spec-5-9-run-checks-on-the-worker-s-own-loop.md`
  summary: The process-wide check limiter's `close()` is permanent, so a second `startWorker` in one process runs no checks. Only tests do that.
  evidence: Epic 5 retro, lower findings; `src/modules/monitoring/checks/process-check-limiter.ts`, `src/worker.ts` (shutdown).
  target: Accepted for version 1 (owner, 2026-12-31): Only tests start two. The program starts one per process.
- source_spec: `spec-5-11-refresh-daily-uptime-rollups.md`
  summary: An organization deleted mid-pass fails its rollup step with `23503`, logged at `error` level; it was seen 11 times during one integration run. Decide whether a vanished organization's foreign-key failure should be a skip rather than an error.
  evidence: Epic 5 retro, lower findings and behavior verification; spec-5-11 B8/E2 predicted it.
  target: Story 8.14 (planned 2026-12-31).
- source_spec: `spec-5-9-run-checks-on-the-worker-s-own-loop.md`
  summary: VG-2. "Drains event handlers" on SIGTERM is never shown with a handler pending; the lifecycle test checks only that the close steps log no failure. Add a case with a slow event handler in flight when the signal arrives.
  evidence: Epic 5 retro VG-2; `worker-lifecycle.integration.test.ts:293`. The api half is the Story 9.9 entry above.
  target: Story 8.12 (planned 2026-12-31).
- source_spec: `spec-5-16-reconcile-missed-drafts-each-pass.md`
  summary: VG-3. "The monitor is still checked" after a dismissed draft is shown by calling `recordCheckOutcome` directly, not through the monitor loop.
  evidence: Epic 5 retro VG-3; `draft-reconciliation.integration.test.ts:328`.
  target: Story 8.13 (planned 2026-12-31).
- source_spec: `spec-5-11-refresh-daily-uptime-rollups.md`
  summary: VG-4. "Rollups survive the raw partitions being dropped" is never combined with an actual partition drop; the test checks the rollup rows alone.
  evidence: Epic 5 retro VG-4; `uptime-rollups.integration.test.ts:490`.
  target: Story 8.14 (planned 2026-12-31).
- source_spec: `spec-5-6-record-a-check-result-and-count-consecutive-failures.md`
  summary: VG-5. A monitor disabled while a check is in flight is tested for a failure only, not for a success.
  evidence: Epic 5 retro VG-5; `record-check-result.integration.test.ts:418`.
  target: Story 8.13 (planned 2026-12-31).

## From Story 4.1 (2026-10-18)

- source_spec: `spec-4-1-every-answer-under-status-carries-the-public-headers.md`
  summary: Paths that differ from `/status` only in letter case, such as `/STATUS/x/`, are not the public page's path. They keep the root 404 and the router's echo of the path.
  evidence: Story 4.1 Boundaries (Never).
  target: Accepted for version 1 (owner, 2026-12-31): Every unknown path gets it, and only the caller reads it. Its line in the log belongs to story 8.12.
- source_spec: `spec-4-1-every-answer-under-status-carries-the-public-headers.md`
  summary: Triage row #14. AGENTS.md should note the `/status` catch-all route, `frameworkErrors`, and that a not-found handler doubles as the app-wide bad-URL handler (Fastify wires the last-set one into its 404 router's `onBadUrl`, so a throwing one crashes the process).
  evidence: Story 4.1 Review Triage Log #14 and #1.
  target: AGENTS.md edit (next AGENTS.md reconciliation). RESOLVED by Epic 4 retro item 1 (2026-10-21): AGENTS.md's Known pitfalls says never to call `setNotFoundHandler`, and names the `/status` catch-all routes and `frameworkErrors`.
- source_spec: `spec-4-1-every-answer-under-status-carries-the-public-headers.md`
  summary: A cross-origin preflight to a router miss (`OPTIONS /status/x/`) or to a malformed URL (`OPTIONS /status/%E0`) gets a 404 or 400, and a browser fails any non-2xx preflight. So a conditional (`If-None-Match`) fetch of a missing page is opaque to the script even though the answer carries the public headers. A plain fetch is not preflighted and reads the miss.
  evidence: Story 4.1 Review Triage Log #21. The same was true on master. Answering preflights under `/status` with 204 plus the allowed methods and headers would fix it.
  target: Accepted for version 1 (owner, 2026-12-31): A plain request reads it, and a missing page itself answers as it should. Earlier note: Epic 8 (default). Retargeted 2026-10-20 by story 4.5 (owner): 4.5 added only its own stream's preflight, `OPTIONS /status/:orgSlug/events`, admitting `Last-Event-ID`; preflights to misses under `/status` still get the 404 or 400.

- source_spec: `docs/bmad/implementation-artifacts/spec-4-3-bridge-domain-events-to-notify.md`
  summary: Re-check ARCHITECTURE 5.3's NOTIFY bridge sketch against DOMAIN's updated channel sketch (payload built by the application and sent as one parameter; the `uptime.rollup_refreshed` aggregate is the organization).
  evidence: Story 4.3 changed DOMAIN's sketch, the owning document; the frozen intent allowed no other genesis edit. ARCHITECTURE 5.3 still shows `json_build_object` and does not name the uptime aggregate. Its semantics (six keys, emit-time `occurredAt`) already match.
  target: Next ARCHITECTURE reconciliation (owner). RESOLVED by Epic 4 retro item 1 (2026-10-21): ARCHITECTURE 5.3's sketch builds the payload in the application and sends it as one parameter, and its As built note names the `uptime.rollup_refreshed` aggregate.

- source_spec: `docs/bmad/implementation-artifacts/spec-4-4-listen-in-the-api-and-fan-out-per-organization.md`
  summary: AGENTS.md should record story 4.4's conventions. `buildApp(overrides, { listen })` opens a dedicated `watchdog-listener:<pid>` connection, a name shared by every listening app in one process. The test sentinel is `uptime.rollup_refreshed` with `aggregateType: 'test.sentinel'`, which admin subscribers in a listening test app receive unless they filter it. `subscribeForOrg` and `notifyRaw` are the helpers.
  evidence: Story 4.4 Review Triage Log #12. The fix edits an agent-context file, which the owner has held until the open row #14 is reconciled.
  target: AGENTS.md edit (next AGENTS.md reconciliation, with row #14). RESOLVED by Epic 4 retro item 1 (2026-10-21): AGENTS.md's Known pitfalls records `buildApp(overrides, { listen: true })`, `watchdog-listener:<pid>`, the sentinel, `subscribeForOrg` and `notifyRaw`.

## From Story 4.5 (2026-10-20)

- source_spec: `docs/bmad/implementation-artifacts/spec-4-5-open-a-public-status-stream.md`
  summary: The public stream's writes ignore backpressure. Before 4.6 pushes full pages, a stream needs a policy for a reader that does not drain, such as ending it once `writableLength` passes a bound.
  evidence: Story 4.5 Review Triage Log #5. In 4.5 a stream writes one page and then a 13-byte heartbeat every 30 s. With 4.6's pushes, up to 1,000 streams could each buffer whole pages without bound.
  target: Epic 4, story 4.6. RESOLVED by story 4.6 (2026-10-20): while a socket has not drained a stream is sent no page and no heartbeat, and on `drain` gets only the newest page if its ETag differs; a stream holds at most one page.
- source_spec: `docs/bmad/implementation-artifacts/spec-4-5-open-a-public-status-stream.md`
  summary: The stream caps key on the full socket address, so one actor with many addresses, or an IPv6 /64, can hold every `PUBLIC_STREAM_MAX_TOTAL` place and leave every organization's viewers with a 429.
  evidence: Story 4.5 Review Triage Log #12. Keying on the full address is ARCHITECTURE 5.4.1's decision, shared with the rate limit (F-18). Prefix grouping or a per-organization share would be a new policy, and the owner has not recorded it as an accepted risk.
  target: Story 8.4 (planned 2026-12-31).
- source_spec: `docs/bmad/implementation-artifacts/spec-4-5-open-a-public-status-stream.md`
  summary: ARCHITECTURE 5.4.1 should record `PUBLIC_STREAM_HEARTBEAT_SECONDS` (default 30), the stream's heartbeat interval, which is not a bound but is part of the stream's contract.
  evidence: Story 4.5 Review Triage Log #2. Story 4.5 added the setting, and the owner allowed only the 7.1 genesis edit. 5.4.1 names three stream bounds and no heartbeat.
  target: Next ARCHITECTURE reconciliation (owner). RESOLVED by Epic 4 retro item 1 (2026-10-21): ARCHITECTURE 5.4.1 records the heartbeat and `PUBLIC_STREAM_HEARTBEAT_SECONDS`.

## From Story 4.6 (2026-10-21)

- source_spec: `docs/bmad/implementation-artifacts/spec-4-6-push-the-public-page-when-it-changes.md`
  summary: The route's backpressure wiring has no test. Nothing covers the `drain` listener calling `member.drained()`, the heartbeat skipped while the socket needs draining, or the heartbeat re-armed on `drain`.
  evidence: Story 4.6 Review Triage Log #6. The unit spec drives only `createPagePush`. Deleting any of those lines keeps every test green. A real socket cannot be stalled deterministically, so a test needs a seam over `reply.raw` or a fake response.
  target: Story 8.9 (planned 2026-12-31).
- source_spec: `docs/bmad/implementation-artifacts/spec-4-6-push-the-public-page-when-it-changes.md`
  summary: Removing `member?.leave()` from the stream's cleanup fails no test, and a dead member would be held for the life of the process.
  evidence: Story 4.6 Review Triage Log #8. A dead member is unobservable from a test without a member count on the push, which is new surface.
  target: Story 8.9 (planned 2026-12-31).
- source_spec: `docs/bmad/implementation-artifacts/spec-4-6-push-the-public-page-when-it-changes.md`
  summary: A slug rename or an organization deletion emits no event, so an open stream keeps showing the page until its lifetime ends, while `GET` already answers 404.
  evidence: Story 4.6 Review Triage Log #12. Neither Better Auth hook emits a domain event. The bound is `PUBLIC_STREAM_MAX_LIFETIME_SECONDS` (3,600 by default).
  target: Story 8.9 (planned 2026-12-31).
- source_spec: `docs/bmad/implementation-artifacts/spec-4-6-push-the-public-page-when-it-changes.md`
  summary: ARCHITECTURE 5.4.1 should record the stream's backpressure rule: the latest page wins, and a stream holds at most one page in its buffer.
  evidence: Story 4.6 Review Triage Log #13. The owner decided the rule on 2026-10-20. It is a runtime bound of the anonymous surface, which ARCHITECTURE owns, and editing `docs/genesis` needs the owner.
  target: Next ARCHITECTURE reconciliation (owner). RESOLVED by Epic 4 retro item 1 (2026-10-21): ARCHITECTURE 5.4.1 records the backpressure rule.
- source_spec: `docs/bmad/implementation-artifacts/spec-4-6-push-the-public-page-when-it-changes.md`
  summary: A `resync` composes every organization with an open stream at once, and every composition draws on the shared pool.
  evidence: Story 4.6 Review Triage Log #21. This happens only when LISTEN reconnects, bounded by the number of organizations with streams (at most `PUBLIC_STREAM_MAX_TOTAL`). A concurrency cap would be a new policy.
  target: Story 8.9 (planned 2026-12-31).

## From Story 4.7 (2026-10-21)

- source_spec: `docs/bmad/implementation-artifacts/spec-4-7-subscribe-to-organization-events-over-graphql.md`
  summary: There is no cap on concurrent authenticated WebSocket subscriptions, per user or per IP. Any valid session, and sign-up is open, can hold as many sockets as it likes, each with up to 10 hub subscriptions and a queue of up to `MAX_QUEUED_SIGNALS` signals for each.
  evidence: Story 4.7 spec, Never: "No per-user or per-IP cap on concurrent authenticated sockets." Only an upgrade without a valid session is rationed (ARCHITECTURE 5.4.1, 5.5), a socket with no accepted subscription is closed 10 s after its upgrade, and one socket holds at most `MAX_SUBSCRIPTIONS_PER_SOCKET` (10) live subscriptions; the number of authenticated sockets has no bound. Revisit with the Story 9.2 authenticated-limit entry.
  target: Story 8.8 (planned 2026-12-31).
- source_spec: `docs/bmad/implementation-artifacts/spec-4-7-subscribe-to-organization-events-over-graphql.md`
  summary: Admin subscription sockets have no keep-alive or ping, so a client that vanishes without a FIN keeps its socket, hub subscription and signal queue until the OS's TCP timeout.
  evidence: Story 4.7 Review Triage Log #13. mercurius `keepAlive` is unset and nothing pings. Choosing an interval is a policy the spec did not settle.
  target: Story 8.8 (planned 2026-12-31).
- source_spec: `docs/bmad/implementation-artifacts/spec-4-7-subscribe-to-organization-events-over-graphql.md`
  summary: ARCHITECTURE 5.5 says an upgrade without a valid session "is refused". In fact the upgrade is answered 101 and `connection_ack`, and the refusal (`UNAUTHENTICATED`, close 4401) comes at `subscribe`, with a 10 s deadline closing any socket that never has a subscription accepted.
  evidence: Story 4.7 Review Triage Log #14. The owner allowed one 5.5 sentence in this story, so the wording is left for the owner.
  target: Next ARCHITECTURE reconciliation (owner). RESOLVED by Epic 4 retro item 1 (2026-10-21): ARCHITECTURE 5.5 says the upgrade is answered 101 and `connection_ack`, the refusal comes at `subscribe` with 4401, and the 10 s deadline closes with 4408.
- source_spec: `docs/bmad/implementation-artifacts/spec-4-7-subscribe-to-organization-events-over-graphql.md`
  summary: Story 4.8's access re-check must also reset a socket's cached admission (`state.admission` in `organization-events.resolver.ts`), not only close live subscriptions. Otherwise a later subscribe on the same socket is admitted from the first lookup after the session or membership is gone.
  evidence: Story 4.7 Review Triage Log #30. The admission is resolved once per socket and kept for its lifetime.
  target: Epic 4, story 4.8. RESOLVED by story 4.8 (2026-10-21): once a socket has an accepted subscription it re-checks its access every `ADMIN_SUBSCRIPTION_RECHECK_SECONDS`, idle or not, and closes on loss (4401) or a failed lookup (4500). The cached admission ends with the socket, so it never outlives access by more than one interval plus the next re-check's lookup, which is cut off at min(interval, 10 s).

## From Story 4.8 (2026-10-21)

- source_spec: `docs/bmad/implementation-artifacts/spec-4-8-close-a-subscription-when-access-is-lost.md`
  summary: Admin sockets accepted together re-check their access in lockstep, and any transient slow or failed lookup closes all of them with 4500 at once, so they reconnect together. The lookup deadline also shrinks with the interval (`min(interval, 10 s)`), so a 1 s interval gives the database a 1 s budget.
  evidence: Story 4.8 Review Triage Log #9. There is no jitter and no retry before a fail-closed close. Choosing jitter, a fixed lookup budget or a retry is a policy the story's frozen rules do not settle.
  target: Story 8.8 (planned 2026-12-31).
- source_spec: `docs/bmad/implementation-artifacts/spec-4-8-close-a-subscription-when-access-is-lost.md`
  summary: ARCHITECTURE 5.5 says the session, active organization and membership are re-checked. Story 4.8's AC instead keeps the organization a subscription was admitted for when the operator switches their active one, and re-checks membership of that organization.
  evidence: Story 4.8 Review Triage Log #10, `docs/genesis/ARCHITECTURE.md:450`. The AC owns the behaviour, and editing `docs/genesis` needs the owner.
  target: Next ARCHITECTURE reconciliation (owner). RESOLVED by Epic 4 retro item 1 (2026-10-21): ARCHITECTURE 5.5 says the re-check keeps the organization the socket was admitted for.

## From Story 4.9 (2026-10-21)

- source_spec: `docs/bmad/implementation-artifacts/spec-4-9-prove-worker-events-reach-api-clients-under-compose.md`
  summary: ARCHITECTURE still describes the `compose` job as `docker compose --profile app up` (the "Decided 2026-10-18" paragraph after section 9's table). Section 8 says the `app` profile stays down while the integration suites run, without the `watchdog-backplane` exception AGENTS.md now states, and it does not list `docker-compose.backplane.yml`. The reworded line 866 still sits under the "Planned checks, not current CI coverage" lead-in.
  evidence: Story 4.9 Review Triage Log #11. The owner allowed only the section 9 row and the line 866 rewording in this story.
  target: Next ARCHITECTURE reconciliation (owner). RESOLVED by Epic 4 retro item 1 (2026-10-21): section 8 records `docker-compose.backplane.yml` and the `watchdog-backplane` exception, and section 9's decision paragraph describes the separate project.

## From Story 6.1 (2026-10-21)

- source_spec: `spec-6-1-subscriber-addresses-never-reach-the-logs.md`
  summary: Fastify's request log records each request's URL (`incoming request`, under `req.url`). A confirm or unsubscribe token carried in a GET link's path or query string is therefore written to the log of every request that follows the link. Story 6.1 scrubs errors only; it leaves request URLs alone.
  evidence: Story 6.1 Boundaries (Never): request URLs in Fastify's request log are not covered. Epic 6 context: the links act on GET.
  target: Epic 6, story 6.4. RESOLVED by story 6.4 (2026-10-22): the links carry the token in the query string (`/status/:orgSlug/subscribers/confirm?token=…`, `…/unsubscribe?token=…`), and `serializeRequest` in `src/shared/db/sql-debug.ts`, the `req` serializer of every application logger, cuts the logged URL at the first `?`. `sql-debug.spec.ts` pins the cut.
- source_spec: `spec-6-1-subscriber-addresses-never-reach-the-logs.md`
  summary: AGENTS.md's pitfall "Log a database error only as a top-level `err` or `error`..." still says redaction covers only `parameters` and `args` and that `message`, `detail`, nested errors and `console.error` print. After story 6.1 the serializer and `logMethod` hook scrub all of those, and a logger built outside Fastify uses `scrubbedLoggerOptions`.
  evidence: Story 6.1 Review Triage Log #3. AGENTS.md is changed only with the owner's approval.
  target: Owner decision, raised with story 6.1's PR. RESOLVED by story 6.1 (2026-10-21, owner approved): the pitfall now describes the scrub, `scrubbedLoggerOptions`, the rule against quoting input or a database error's text in a message, and the two paths that bypass it.
- source_spec: `spec-6-1-subscriber-addresses-never-reach-the-logs.md`
  summary: `logFailure` logs a 4xx `ExceptionBase` by its message, so a subscriber slice's refusal must never interpolate the caller's address into an exception message (e.g. "x@y is already subscribed").
  evidence: Story 6.1 Review Triage Log #7. No such message exists yet; story 6.3 adds the first refusals that see an address.
  target: Epic 6, story 6.3. RESOLVED by story 6.3 (2026-10-21): the subscribe refusals are ajv's field messages and the uniform miss; `create-subscriber.integration.test.ts` asserts no 400 body and no log line carries the address.

## From Story 6.2 (2026-10-21)

- source_spec: `spec-6-2-send-email-through-smtp.md`
  summary: The SMTP sender abandons a send after a fixed 45 s overall limit (`SMTP_TIMEOUTS.overall` in `src/modules/notification/infrastructure/smtp-email-sender.ts`) and reports it `transient`, `EDEADLINE`. Story 6.7's claim lease, the `next_attempt_at` bump a pass makes when it claims a row, must outlast that limit, or a second pass could claim a row whose send is still running. 6.7's AC sets that bump from `NOTIFICATION_RETRY_BASE_SECONDS`, which is configurable, so 6.7 checks at boot that it exceeds the overall limit, naming the variable. nodemailer cannot abort a send, so the abandoned one may still be delivered after `EDEADLINE` and then be sent again on retry. Delivery is at-least-once, so that duplicate is accepted (ARCHITECTURE 5.6), but 6.7 should say so where it records the transient outcome. Three more points for 6.7:
    - The constraint holds per claimed row, not per send. A pass that leases a batch at claim time and sends its rows one after another must keep each row's lease longer than its wait plus its own send, and row k waits about k × 45 s. So 6.7 leases per row (or renews the lease before each send), or bounds the batch so the last row's wait still fits.
    - A 5xx at login or `MAIL FROM` is `transient`, because it says WatchDog's own settings are wrong. So 6.7 logs that settings-class diagnostic once, never with the address, instead of letting every due row retry silently.
    - An abandoned send's socket stays open while a server keeps trickling replies inside the 15 s inactivity limit. 6.7's shutdown wait does not cover it: the wait ends when `send` resolves at `EDEADLINE`, and the socket can still be open after that.
  evidence: Story 6.2 Boundaries (fixed timeouts; the late result is caught, never acted on). nodemailer 10.0.16 exposes no abort signal (`dist/cjs/smtp-connection/index.js`). Story 6.2 review.
  target: Epic 6, story 6.7. RESOLVED by story 6.7 (2026-10-22, `spec-6-7-send-owed-emails-with-retries.md`): leases are per row and measured from the claim; `NOTIFICATION_RETRY_BASE_SECONDS` has a minimum of the overall plus socket limit, pinned by `smtp-email-sender.spec.ts`; each pass logs transient diagnostics once as counts at `warn`; the at-least-once duplicate is commented where the transient outcome is recorded; the socket outliving `EDEADLINE` stays accepted (spec Design Notes).

## From Story 6.3 (2026-10-21)

- source_spec: `docs/bmad/implementation-artifacts/spec-6-3-subscribe-to-an-organization-s-status-page.md`
  summary: ARCHITECTURE 5.6 says the subscribe route has its own IP limit "besides section 5.4.1's bounds", which reads as two limiters. As built, the route has one, the stricter, and a boot check (`assertSubscribeLimits`) refuses a subscribe limit looser than the page's. 5.4.1 also has no paragraph, like the stream's, saying how `/status/:orgSlug/subscribers` inherits the bounds: a bucket of its own, `no-store` instead of cache validators, and its own `OPTIONS` route in front of the catch-all.
  evidence: Story 6.3 Review Triage Log #2. The behaviour meets both bounds; only the wording differs. A genesis edit needs the owner's OK.
  addendum (story 6.4): the confirm and unsubscribe links also differ from 5.4.1's bounds. They are `cache-control: no-store` with no validators, and have no `OPTIONS` route, because a link that changes state is never cached and is a navigation, not a cross-origin read. Record both in 5.4.1's paragraph for the subscriber routes.
  target: Epic 6 close-out PR 2, genesis wording (owner approves the text). RESOLVED by close-out PR 2 (2026-11-10, owner approved): 5.4.1 has a paragraph on how the subscriber routes inherit the bounds (one stricter limit of its own, `no-store`, the subscribe route's own preflight; the links `no-store` with no validators and no `OPTIONS`), and 5.6 says the subscribe limit replaces the page's.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-3-subscribe-to-an-organization-s-status-page.md`
  summary: Confirmation emails have no global or per-organization budget, only the per-IP limit and the per-address throttle (decision D7). Callers spread over many addresses, or an IPv6 range, can make the api mail any number of distinct third-party addresses once each, which can hurt the sender's reputation. In-flight sends are not capped either.
  evidence: Story 6.3 Review Triage Log #7. D7 set the bounds; a budget is a new product rule.
  target: Epic 6 close-out PR 8, the owner's decision on a confirmation budget (formerly: Epic 6 retrospective). RESOLVED by close-out PR 8 (2026-12-23, owner): each organization takes at most `SUBSCRIBE_MAX_PER_ORG_PER_HOUR` (default 200) subscribe requests an hour in each api process, then answers 429 until the hour ends. That also bounds each organization's sends in flight. Still open, and accepted (owner, 2026-12-23): callers on about 40 IPs can use up one page's hour, and its form then answers 429 until the hour ends; and sign-up is open, so someone who creates many organizations gets a cap for each.

## From Story 6.4 (2026-10-22)

The story's two open entries (secret rotation, Compose dev secrets) moved to "Aimed at Epic 8" below.

## From Story 6.5 (2026-10-22)

- source_spec: `docs/bmad/implementation-artifacts/spec-6-5-one-rule-for-what-is-public.md`
  summary: ARCHITECTURE still names the old location in two places. Section 5.4.x, the "Decided 2026-10-18 (owner)" public-stream paragraph (about line 392), names `src/modules/status-page/domain/public-page.ts`. Section 5.6 "One rule for what is public" (about line 543) says the rule "moves from `status-page/domain/public-page.ts` into `src/shared`". Both should name `src/shared/domain/public-page.ts` as built. The first sits inside an owner-decided paragraph.
  evidence: Story 6.5 Review Triage Log #4; `grep -n public-page docs/genesis/ARCHITECTURE.md` finds both. A genesis edit needs the owner's OK.
  target: Epic 6 close-out PR 2, genesis wording (owner approves the text). RESOLVED by close-out PR 2 (2026-11-10, owner approved): both places name `src/shared/domain/public-page.ts`; 5.6 also names `src/shared/db/public-page-sql.ts` and `public-rule-copies.spec.ts`.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-5-one-rule-for-what-is-public.md`
  summary: The "visible service" predicate (`is_public and archived_at is null`) is SQL in the status-page repository (`src/modules/status-page/database/public-status.repository.ts:226,304`), not in `src/shared/domain/public-page.ts`. Stories 6.6 and 6.8 would have to restate it. The shared `AffectedService.visible` is documented in words ("`is_public` and not archived"), so the shared rule trusts each caller to compute `visible` the same way in SQL. That is why a shared SQL fragment or view matters. ARCHITECTURE 5.6 says nobody keeps a copy, so they should share it and not copy it.
  evidence: Story 6.5 spec review, owner decision A (the move stays pure); Review Triage Log #7.
  target: Story 6.6 (first reader), then 6.8. RESOLVED by story 6.6 (2026-10-22): `visibleService(tx, alias)` and `publicTimelineEntry(tx, alias)` in `src/shared/db/public-page-sql.ts` return SQL fragments (no view, which would run as its owner and skip RLS). The status page's repository uses them at every site that held the predicate or `status <> 'draft'`, with its tests unedited, and the notification pass reads through them. Story 6.8's feed imports the same fragments.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-5-one-rule-for-what-is-public.md`
  summary: Nothing stops a copy of `publishable` or `overallStatus` from coming back. The "no copy in `src/modules`" check was a one-time grep, and dependency-cruiser blocks only imports. A spec in the style of `test-globs.spec.ts` that fails on a definition of either under `src/modules` would hold ARCHITECTURE 5.6's "none keeps a copy".
  evidence: Story 6.5 Review Triage Log #6.
  target: Story 6.6 (first reader of the rule outside status-page). RESOLVED by story 6.6 (2026-10-22): `src/shared/domain/public-rule-copies.spec.ts` fails on a function, method, or function-valued variable or property named `publishable` or `overallStatus` under `src/modules`, and on `is_public` in any `sql` template outside the `service` module. A renamed copy gets past it, which the spec accepts.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-5-one-rule-for-what-is-public.md`
  summary: The moved file's doc comments still speak only of the public page. The header at `src/shared/domain/public-page.ts:8-12` names "Epic 4's public event gate", and `visible` says "the only services the page lists". Now the feed and emails share it, so 6.6 should widen the wording when it first imports the rule.
  evidence: Story 6.5 Review Triage Log #8; the spec kept comment edits out of scope so the move stays pure.
  target: Story 6.6. RESOLVED by story 6.6 (2026-10-22): the header, `AffectedService.visible` and `publishable` now speak of the page, its stream, the feed and emails, and point to the SQL half in `src/shared/db/public-page-sql.ts`.

## From Story 6.6 (2026-10-22)

- source_spec: `docs/bmad/implementation-artifacts/spec-6-6-work-out-who-is-owed-each-public-change.md`
  summary: A window an operator completes while still `scheduled` (DOMAIN's "completes/cancels as completed") keeps `started_at` null, and 6.6 owes it a `maintenance_completed` delivery as DOMAIN "What notifies" requires. If 6.7 words every `maintenance_completed` email as "maintenance has completed", subscribers are told work finished that never started. 6.7 should word a completion with no `started_at` as a window that ended without starting.
  evidence: Story 6.6 Review Triage Log (edge case hunter, cancelled window). `maintenance.repository.ts` `completeDue` and `complete` leave `started_at` alone; the 6.6 test "owes two changes for a window that went straight to completed" pins the delivery.
  target: Story 6.7. RESOLVED by story 6.7 (2026-10-22): a completion with `started_at` null is worded "Maintenance ended without starting" (`notification-email.ts`).

## From Story 6.7 (2026-10-22)

- source_spec: `docs/bmad/implementation-artifacts/spec-6-7-send-owed-emails-with-retries.md`
  summary: `startWorker` aborts `stopClaiming` first in `shutdown`, and nothing tests that wiring. A spawned worker cannot stub `send`, so a test needs a stalling SMTP endpoint in the lifecycle harness to prove a shutdown during a send claims nothing more and waits for the record.
  evidence: Story 6.7 Review Triage Log #16 (verification gap). The abort inside `runNotificationPass` is tested; the `shutdown` call is not.
  target: Epic 6 close-out PR 3, worker lifecycle tests (formerly: story 6.10, or the next change to the worker lifecycle harness). RESOLVED by close-out PR 3 (2026-11-10): `stops claiming on SIGTERM and waits for the send in flight to be recorded` in `src/worker-lifecycle.integration.test.ts` sends SIGTERM mid-send to a spawned worker and asserts exit 0, the "waiting for the notification pass in flight" log, one `sent` and one untouched `pending` delivery, and a single `MAIL FROM` at the stub.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-7-send-owed-emails-with-retries.md`
  summary: Nothing pins that the dispatch budget counts from the start of the pass, queueing included. Moving `started` below the queueing loop in `runNotificationPass` fails no test, and a slow queue would then let a pass plus one send overrun `WORKER_PASS_OVERDUE_MS`.
  evidence: Story 6.7 Review Triage Log #34 (blind hunter; verification gap). The mid-round budget test spends its budget on the first send whichever way the clock starts.
  target: Epic 6 close-out PR 4, notification pass pins. RESOLVED by close-out PR 4 (2026-11-10): `counts the dispatch budget from the start of the pass, queueing included` in `src/modules/notification/send-queued-email.integration.test.ts` holds the org's cursor row past a 1 s budget and asserts one of three owed rows is sent; moving `started` below the queueing loop sends all three.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-7-send-owed-emails-with-retries.md`
  summary: The worker's start-up `warn` when the dispatch budget is 0 is untested, so it could be inverted or dropped unnoticed.
  evidence: Story 6.7 Review Triage Log #35 (verification gap). `startWorker` runs only in spawned processes, and no lifecycle test reads its log for this line.
  target: Epic 6 close-out PR 3, worker lifecycle tests, with the `shutdown` wiring test above. RESOLVED by close-out PR 3 (2026-11-10): `warns at start-up when the dispatch budget is 0` in `src/worker-lifecycle.integration.test.ts` asserts a spawned worker with a budget of 0 logs the warn at level 40, and the shutdown test above asserts a worker with a budget above 0 does not.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-7-send-owed-emails-with-retries.md`
  summary: A `sent` row keeps its last failure's `last_error`, and abandon-at-claim keeps an existing diagnostic (writing `EUNRECORDED` only when it is null). Neither is pinned by a test.
  evidence: Story 6.7 Review Triage Log #36 (verification gap). Both `coalesce` calls in `delivery.repository.ts` could become plain assignments with every test passing; nothing reads `last_error` yet.
  target: Epic 6 close-out PR 4, notification pass pins: fix or pin each (formerly: the first story that reads `last_error`). RESOLVED by close-out PR 4 (2026-11-10), pinned as is (DOMAIN leaves it unspecified; the diagnostic records why retries were needed): `keeps the earlier failure's last_error when a later claim sends` and `keeps a recorded last_error when it abandons at claim` in `src/modules/notification/send-queued-email.integration.test.ts` fail if either `coalesce` becomes a plain assignment.

## From Story 6.8 (2026-10-22)

- source_spec: `docs/bmad/implementation-artifacts/spec-6-8-follow-a-status-page-as-an-atom-feed.md`
  summary: The public surface's revalidation compares `If-None-Match` exactly, so a tag list, `*`, or a proxy-weakened `W/` tag never gets a 304, and neither the page nor the feed sends `Last-Modified`.
  evidence: `get-public-status-page.public.route.ts` and `get-atom-feed.public.route.ts` both test `req.headers['if-none-match'] === etag`; RFC 9110 13.1.2 uses weak comparison over a list. A gzip-ing reverse proxy weakens strong tags, so pollers behind one pay a full body every time (story 6.8 review, triage 24).
  target: Epic 6 close-out PR 5, public revalidation. `Last-Modified` is the owner's call in that PR. RESOLVED by close-out PR 5 (2026-12-23): both routes compare through `matchesETag` (`src/shared/api/public-surface.ts`), covered by `src/shared/api/public-surface.spec.ts` and by `answers 304 to a weak tag, a list and *, and 404 to * on a missing page` in `src/modules/status-page/public-surface-bounds.integration.test.ts` and in `src/modules/notification/atom-feed.integration.test.ts`. The owner decided against `Last-Modified` (ARCHITECTURE 5.4.1).

## From Story 6.9 (2026-10-22)

- source_spec: `docs/bmad/implementation-artifacts/spec-6-9-prune-old-deliveries-and-subscribers.md`
  summary: Nothing pins that `NOTIFICATION_RETENTION_DAYS` reaches `env.notification.retentionDays` and `SUBSCRIBER_PENDING_GRACE_DAYS` reaches `env.subscribe.pendingGraceDays`; swapping them in `env.ts` passes every test, because the prune suite ages rows from the mapped values.
  evidence: Story 6.9 Review Triage Log #27 (verification gap). No other `env.ts` mapping is pinned either (`maxAttempts`, for one); a general mapping check would cover them all.
  target: Epic 6 close-out PR 4, notification pass pins. RESOLVED by close-out PR 4 (2026-11-10): `src/config/notification-env-mapping.integration.test.ts` loads the real config in a spawned process with the two variables set to 11 and 22, and asserts each reaches its own field. The other `env.ts` mappings are a new entry under "Aimed at Epic 8".
- source_spec: `docs/bmad/implementation-artifacts/spec-6-9-prune-old-deliveries-and-subscribers.md`
  summary: `requestConfirmation`'s retry when the row is deleted between its `on conflict do nothing` insert and its `for no key update` select is untested, and the prune now makes it reachable every 30 s.
  evidence: Story 6.9 Review Triage Log #28 (verification gap). Changing its `continue` to a return or a throw fails no test; hitting the window needs a hook between two statements.
  target: Epic 6 close-out PR 4, notification pass pins. RESOLVED by close-out PR 4 (2026-11-10): `inserts again once when the conflicting row is deleted before the lock` in `src/modules/notification/create-subscriber.integration.test.ts` deletes the seeded row right after the first insert, through a forwarding `TenantTransaction`, and asserts the second insert and its `inserted` result.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-9-prune-old-deliveries-and-subscribers.md`
  summary: ARCHITECTURE 5.6 does not record that the notification pass prunes (after queueing, before dispatch, inside the dispatch budget), and line 178's list of the worker's retention jobs leaves it out.
  evidence: Story 6.9 Review Triage Log #29 (blind hunter). DOMAIN's Subscriber and NotificationDelivery sections already name both settings; ARCHITECTURE owns runtime wiring, and genesis wording is the owner's to change.
  target: Epic 6 close-out PR 2, genesis wording (owner approves the text). RESOLVED by close-out PR 2 (2026-11-10, owner approved): line 178 lists the notification prune among the worker's retention jobs, and 5.6 has a "Retention runs in the notification pass" bullet.

## From GH #149 (2026-10-27)

- source_spec: `docs/bmad/implementation-artifacts/spec-gh-149-mask-aggregate-errors.md`
  summary: GraphQL answers a caller's malformed request with a masked 500 that is logged at `error` with a stack. REST answers the same with a 4xx. The cases are malformed JSON in `GET /graphql`'s `variables` or `extensions` (mercurius stamps `MER_ERR_GQL_VALIDATION` on a bare `SyntaxError`, `routes.js:142-150`), a malformed JSON body, an unsupported media type such as `text/xml`, and `{"query":123}` ("Unknown query"). AGENTS.md says Fastify's own 4xx refusals pass through on both surfaces, and anonymous callers can write error-level lines on demand.
  evidence: GH #149 review triage #1 and #2. A probe confirmed each 500. The behaviour predates #149: none of these errors carries an `errors` list, so the old check masked them too. Fixing it means recognising refusals that carry no list, by `FST_ERR_` code or 4xx status, as `isRequestRefusal` does in `src/server/plugins/error-handler.ts`, and choosing what message a `SyntaxError` may show.
  target: Epic 6 close-out PR 6, GraphQL malformed-request refusals. RESOLVED by close-out PR 6 (2026-12-23): Fastify's refusals pass GraphQL's formatter by REST's rule (`isRequestRefusal`, now in `src/server/error-logging.ts`), and `src/server/graphql-request-check.ts` refuses a `GET` or `HEAD` that is not an upgrade, so `variables` and `extensions` are no longer read from a URL, a missing query and a query that is JSON. Correction to the summary: `{"query":123}` was a crash in validation, not "Unknown query". Tests: `src/server/graphql-request-check.spec.ts`, and "a malformed request, refused as REST refuses it" in `src/server/graphql-error-formatter.integration.test.ts`. This PR's review found two more, both fixed here: nothing bounded a query's size, so one anonymous query could hold the api for seconds or overflow the parser into a masked 500 (now at most 1,000 tokens, `maxTokens` in `src/server/index.ts`); and a client hanging up mid-body was logged at `error` with a stack on both surfaces (`isRequestRefusal` now accepts it; table in `src/server/error-logging.spec.ts`). A later review found that the token limit did not bound what a query asks for, or what the socket is sent. Now a query selects at most 300 fields, or 60 for the public page (`src/server/graphql-query-size.ts`; tests in `src/server/graphql-query-size.spec.ts` and `src/server/graphql-error-formatter.integration.test.ts`), and one message on the socket holds at most 16 KB (tests in `src/server/realtime/organization-events.integration.test.ts`). The last review found that mercurius kept the text of every different query, up to 2 MB each for the last 1,024 to 2,048. Its cache is off (`cache: false` in `src/server/index.ts`, pinned by "keeps no query, so that long ones cannot fill the memory").

## From GH #148 (2026-10-29)

- source_spec: `docs/bmad/implementation-artifacts/spec-gh-148-lock-incident-maintenance-edits.md`
  summary: DOMAIN's Maintenance state machine does not say that a window's update, complete and delete read it under its row lock and are judged one after another. Incidents have that statement ("Transitions of one incident are serialized"). It also does not record what #148 changed for a caller: a complete that races a delete now answers 404, not 200 `{changed: false}`, and a delete that races a start answers 409 `MaintenanceNotDeletableError`, not 404.
  evidence: GH #148 review triage #10. The owner approved only the `*.updated` paragraph (DOMAIN ~1448). Other genesis wording is the owner's to change.
  target: Epic 6 close-out PR 2, genesis wording (owner approves the text). RESOLVED by close-out PR 2 (2026-11-10, owner approved): DOMAIN's Maintenance invariants say changes to one window are serialized under its row lock, a complete racing a delete answers 404, and a delete racing a start answers 409.

## From GH #150 (2026-11-10)

- source_spec: `docs/bmad/implementation-artifacts/spec-gh-150-maintenance-reads-one-snapshot.md`
  summary: The notification pass (`queue-email-notifications.handler.ts`) runs one READ COMMITTED transaction. It scans changes (`scanIncidentEntries`, `scanMaintenanceChanges`), then reads their services (`incidentServices`, `maintenanceServices`) in later statements, so `publishable` can judge a scanned change against services written after the scan. The handler decides "on current rows" on purpose, which covers an edit. A delete is different (unverified): a scheduled window scanned and then deleted before `maintenanceServices` would come back with no services, which `publishable` treats as organisation-wide, so a window that named only hidden services could be owed to every subscriber.
  evidence: Found while fixing GH #150 and outside it (review triage #5). No probe ran. Settling it needs a test that deletes a scanned window between the scan and the services read, and a check of whether the later content read (`sourceContent`) drops a deleted window first. The #150 one-line fix is not a drop-in here: the pass writes (`lockForPass`, `insertPending`, `advance`), so REPEATABLE READ could fail with 40001 and would need a retry, or the services could be read in the scan's own statement.
  target: Epic 6 close-out PR 7: investigate first, then the owner picks an option. RESOLVED by close-out PR 7 (2026-12-23): the probe confirmed the delete race queues one delivery and that the delivery is dropped before any email, so the queueing pass is unchanged. It also found the harmful case beside it: a window or incident edited to name only hidden services after queueing was still emailed, with its new text. A claim now runs the public rule again and drops such a delivery.

## Aimed at Epic 8 (moved from Epic 6, 2026-11-10)

Moved here by the owner's decision when Epic 6 closed out. Each entry's `source_spec` names the story it came from.

- source_spec: `spec-6-1-subscriber-addresses-never-reach-the-logs.md`
  summary: The seed's failure logging is held only by inspection. No suite runs `db/seeds/seed.ts`, so putting `console.error(error)` back, or building its logger without `scrubbedLoggerOptions`, passes every check.
  evidence: Story 6.1 Review Triage Log #1. The scrub itself is unit-tested; the seed's two call sites are not executed by any test. Closing it needs a subprocess test or pulling the reporter out of the script.
  target: After version 1 (owner, 2026-12-31): The seed is a demonstration for people. It comes with 2/D-6, in the same file. Earlier note: Epic 8, full suite in CI (NFR28): a test that runs the seed's failure path, or a reporter pulled out of the script and unit-tested.
- source_spec: `spec-6-1-subscriber-addresses-never-reach-the-logs.md`
  summary: postgres.js prints every server notice with `console.log(parseError(x))` when no `onnotice` is set, and neither client sets one (`src/shared/db/postgres.ts`, `src/server/realtime/listener.ts`). A notice's `message`, `detail`, `where` and `hint` would print unscrubbed.
  evidence: Story 6.1 Review Triage Log #5; `node_modules/postgres/src/connection.js:915-918`. No migration raises a notice today (`grep -i "raise notice" db/migrations` is empty, rechecked 2026-11-10 after Epic 6), so nothing prints now.
  target: Story 8.12 (planned 2026-12-31). Earlier note: Epic 8, before release: give both clients an `onnotice` that logs through the scrub. Sooner if a migration adds `raise notice`.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-2-send-email-through-smtp.md`
  summary: Mailpit is `axllent/mailpit:latest` in both Compose and CI's database job, so a new release can change the `/api/v1` shapes that `src/shared/testing/mailpit.ts` reads (`messages: null`, `Headers` as arrays, CRLF in `Text`) and break CI without warning.
  evidence: Story 6.2 Review Triage Log #20. Compose used `latest` before story 6.2; CI's service now follows it.
  target: Story 8.20 (planned 2026-12-31). Earlier note: Epic 8, CI hardening (audit F-11): pin one Mailpit version in Compose and CI. Sooner if a Mailpit read breaks.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-3-subscribe-to-an-organization-s-status-page.md`
  summary: The subscribe limit keys on the socket address with `trustProxy` off. Behind a reverse proxy, every visitor of every organization shares one bucket of 5 subscribes an hour, so one client can lock the form for everyone. The cap for each organization (#163) does not change that. ARCHITECTURE 5.4.1 records the proxy point (F-18) for the page's 120 a minute; at 5 an hour it decides whether the form works at all.
  evidence: Story 6.3 Review Triage Log #6. `trustProxy` and the key are pre-existing choices of the public surface, not this story's. Corrected by the Epic 6 retrospective (2026-12-24): this entry also said that an IPv6 caller gets a new bucket for each address, but the limiter already groups IPv6 callers by /64 (`@fastify/rate-limit` 11.2.0, `index.js:14`).
  target: Story 8.4 (planned 2026-12-31). Earlier note: Epic 8, trusted proxy (code half of audit F-18): key the subscribe limit on the proxied client address.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-4-confirm-and-unsubscribe-through-the-emailed-links.md`
  summary: `NOTIFICATION_LINK_SECRET` cannot be rotated. Verify accepts one secret only, so an operator whose secret leaks must choose between forged unsubscribes and breaking every link already emailed. A second, previous secret that verify also accepts would allow a rotation window.
  evidence: Story 6.4 Review Triage Log #2. DOMAIN and D17 say changing the secret breaks old links, as decided; rotation is a new rule.
  target: After version 1 (owner, 2026-12-31): DOMAIN says that a change breaks old links. Nothing is lost as long as the secret stays secret. Earlier note: Epic 8, deployment hardening: the owner decides whether verify also accepts a previous secret during a rotation window (a DOMAIN edit first if so).
- source_spec: `docs/bmad/implementation-artifacts/spec-6-4-confirm-and-unsubscribe-through-the-emailed-links.md`
  summary: Compose gives api and worker `${NOTIFICATION_LINK_SECRET:-dev_only…}` and `${BETTER_AUTH_SECRET:-dev_only…}`, values printed in the repository. A self-hosted deployment that forgets either variable boots with a known key, so anyone could sign unsubscribe links (or sessions). Nothing refuses a known dev value when `NODE_ENV=production`.
  evidence: Story 6.4 Review Triage Log #3. The pattern predates this story (`BETTER_AUTH_SECRET`).
  target: Epic 8, boot checks (audit F-11): api and worker refuse a known dev secret when `NODE_ENV=production`. RESOLVED by the Epic 6 retrospective's item 4 (2026-12-24, owner approved): `api` and `worker` refuse the examples once `BETTER_AUTH_URL` or `PUBLIC_BASE_URL` is not this machine (`src/config/example-secrets.ts`), and Compose publishes its ports on `127.0.0.1` only. Accepted: a server that runs without Compose, listens on the network and still has a local address in both variables starts with the examples.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-6-retro-4-example-secrets.md`
  summary: Compose sets `BETTER_AUTH_URL` and `PUBLIC_BASE_URL` to `http://localhost:3000` in `docker-compose.yml` and ignores both in `.env`, and `worker` gets no `BETTER_AUTH_URL` at all. An operator who puts a public address in `.env` still gets `localhost` links in emails, and the refusal of example secrets never sees the public address.
  evidence: Review Triage Log of that spec, #1, #2, #14, #15, #22 and #23. The two fixed values predate it. The README and `.env.example` say so now.
  target: Story 8.3 (planned 2026-12-31). Earlier note: Epic 8, together with action item 7 of the Epic 6 retrospective, which passes the mail settings through (DR-12): pass both addresses to `api` and `worker` too, with `localhost` as the default.
- source_spec: `docs/bmad/implementation-artifacts/spec-6-7-send-owed-emails-with-retries.md`
  summary: Dispatch sends one email at a time across every organization, each over a new SMTP connection, so a pass sends about one interval's worth and a large subscriber list takes hours. This is not stated as a limit anywhere.
  evidence: Story 6.7 Review Triage Log #17 (blind hunter). Frozen Boundaries: one row per claim, no batch leases.
  target: Story 8.11 (planned 2026-12-31). Earlier note: Epic 8, load evidence (audit F-11): measure send throughput and state the limit. A connection pool or bounded concurrency would be its own story, before a deployment with a large subscriber list.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-6-closeout-4-notification-pass-pins.md`
  summary: Many of `src/config/env.ts`'s variable-to-field mappings are pinned by no test. A swap between two values of the same type passes every suite, as the retention pair did until Epic 6 close-out PR 4. Since #168 the email, notification and subscribe settings are pinned (`src/config/notification-env-mapping.integration.test.ts` has the list). The rest is still open.
  evidence: Story 6.9 Review Triage Log #27 named the general gap, close-out PR 4 pinned only the two retention settings, and #168 every email, notification and subscribe one (Epic 6 retrospective, VG-1). A general check would load the config with a distinct value for every variable and compare each field. `env.ts` validates at import, so that needs a pure mapping function or a spawned process; the test of #168 spawns one.
  target: Story 8.3 (planned 2026-12-31). Earlier note: Epic 8, full suite in CI (NFR28): one mapping check over every `env.ts` field.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-6-closeout-5-public-revalidation.md`
  summary: The API docs at `/api-docs` still call the project "fastify-boilerplate", in the title and the description. Under Compose they also show the wrong version, `0.0.0` instead of the `0.1.0` in `package.json`.
  evidence: Found while checking the README's claims on branch `docs/readme-what-runs-today` (2026-12-23). `src/server/plugins/swagger.ts:11-13`. The version comes from `npm_package_version` (line 14), which only a package manager sets, and Compose starts the api with `node` (Epic 6 retrospective).
  target: Story 8.18 (planned 2026-12-31). Earlier note: Epic 8, before release: name WatchDog in both, show the real version under Compose too, and drop the commented-out boilerplate block below them.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-6-closeout-5-public-revalidation.md`
  summary: Behind Apache with `mod_deflate`, a poller of the public page or the feed never gets a 304. Apache turns the tag `"x"` into `"x-gzip"`, which is a different tag, so the whole body is sent each time. Nothing tells an operator.
  evidence: Close-out PR 5's review, #7 and #13. Apache documents that its default, `DeflateAlterETag AddSuffix` (2.4.58 and later), prevents 304 answers for compressed content, and that `NoChange` keeps the tag. The PR leaves this out on purpose (spec, Never), and `"X-gzip"` is pinned as no match in `src/shared/api/public-surface.spec.ts`.
  target: Story 8.4 (planned 2026-12-31). Earlier note: Epic 8, trusted proxy (audit F-18): where the supported proxy setup is written down, say that Apache needs `DeflateAlterETag NoChange`.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-6-closeout-6-graphql-malformed-requests.md`
  summary: Anyone can still write `error` lines through the live-update socket, without signing in. A `subscribe` that GraphQL itself refuses, such as one for a field that does not exist, writes one line each time, and a socket may send as many as it likes in its first 10 seconds. A signed-in connection has no 10-second limit once a subscription is accepted, so it may send them for as long as it stays open. The JSON text `null` writes one with a stack, and the socket closes.
  evidence: Close-out PR 6's third review, #46 and #47. Reproduced on the real app without a session: 20 such subscribes wrote 20 lines at level 50. mercurius writes both itself, in `handleConnection` and `_executeSubscription` of `lib/subscription-connection.js`. Older than that PR (story 4.7), whose plan left the socket's answers alone. Since `spec-epic-7-graphql-long-error-answers.md` such a line holds the number of mistakes and none of the caller's text; before, one message of 15 KB wrote up to 750 KB. What stays is the level, the number of lines, and the work: one such message takes the process up to 18 ms. A directive without its argument passes, because mercurius validates no `subscribe`: a signed-in subscriber then gets "Internal Server Error" for each event, and each writes one line at `error` with a stack. The first accepted subscription stops the 10-second limit (`clearSubscriptionDeadline` in `src/server/realtime/organization-events.resolver.ts`; Epic 6 retrospective).
  target: Story 8.5 (planned 2026-12-31). Earlier note: Epic 8, with the other socket entries, from stories 4.7 and 4.8: refuse both before mercurius reads them, logged once at `info`, and decide whether a refused `subscribe` closes the socket, which would also bound how many there can be.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-1-reach-the-ai-provider-through-our-own-port.md`
  summary: On a server without an AI endpoint and key, the 503 "AI assistance is not available" would be logged at `error` with its stack, because `logFailure` does so for every 5xx. That server is set up as intended, so any member who asks for AI help would fill its log with errors.
  evidence: Review Triage Log #4 of that spec. `src/server/error-logging.ts` logs by status. Nothing calls the provider before story 7.3, whose gate refuses such a call first.
  target: Story 7.3, the gate: decide how a refusal for a server without AI is logged, and test it. RESOLVED by story 7.3 (2026-12-27): an exception can declare itself `expected`, and `logFailure` writes one `info` line without a stack for it, over REST and GraphQL.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-1-reach-the-ai-provider-through-our-own-port.md`
  summary: When a mail server's certificate cannot be checked, the log says only `ESOCKET` and not why.
  evidence: Review Triage Log #3 of that spec. `ERROR_CODE` in `src/modules/notification/infrastructure/smtp-email-sender.ts:43`, from story 6.2. The AI adapter copied the pattern and now allows 64. Tried on 2026-12-31 against servers with an unknown, an expired and a wrong certificate, by STARTTLS and by TLS from the start: a longer limit changes nothing, because nodemailer 10.0.16 overwrites Node's code with its own `ESOCKET` (`_formatError` in its `smtp-connection`) before the sender sees the error. The log says `ESOCKET` each time, also for a code of 31 characters. Only the error's `message` still says why, and the sender does not read it, because a message can quote the recipient.
  target: Story 8.10 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31). A repair would compare the message with the fixed texts that Node has for certificates and never pass it on, and its test would use a real TLS server (`startSmtpStub` takes `starttls`, `createTestCa` makes a certificate that nobody trusts).
- source_spec: `docs/bmad/implementation-artifacts/spec-7-4-draft-an-incident-update.md`
  summary: The table `ai_drafts` accepts any day as `week_start`, although DOMAIN calls it "the Monday a digest's week begins".
  evidence: Review Triage Log #5 of that spec. The two `CHECK`s name the kinds and tie each to its keys, and no more. Nothing writes a digest before story 7.12.
  target: Story 7.12, which writes the first digest: store Mondays only, with a test, and decide whether the table should refuse any other day. RESOLVED by story 7.12: every week comes from `src/modules/ai/domain/digest-week.ts`, which knows only Mondays, and its spec and the suite of the digest check that. The table still accepts any day, because only WatchDog writes there.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-7-retro-1-hidden-service-names.md`
  summary: AI.md 3.1 promises the warning for every message that names a hidden service, and a program cannot find each form of a name.
  evidence: Tried on 2026-12-31, after the repair of DR-1. No warning comes where the stem changes in another way than at its last letter (`Laskutus`, `Laskutuksessa`), where the name ends a longer word (`Kundenabrechnung`), where a plural name is written in the singular (`Payments`, `payment`), where two words are written as one (`Status Page`, `StatusPage`), or where the name is translated. A test in `draft-incident-update.answer.spec.ts` lists them. A person still reads each draft before it is posted.
  target: RESOLVED by the plan of Epic 8 (2026-12-31): the owner approved the words, and AI.md 3.1 has them.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-5-suggest-the-impact-and-the-affected-services.md`
  summary: Nothing tells a person that `PATCH /api/v1/incidents/:id` and `updateIncident` replace the whole list of affected services. Someone who follows a suggested service by sending only that one removes all the others.
  evidence: Review Triage Log #5 of that spec. `replaceAffectedServices` in `src/modules/incident/database/incident.repository.ts` deletes what the list leaves out, and neither the route's description nor the SDL says so. Pre-existing; the suggestions of story 7.5 make the mistake more likely.
  target: Story 7.6, which changes the neighbouring `incident` operations: say it in Swagger and in the GraphQL schema, in words the owner approves. RESOLVED by story 7.6 (2026-12-28, owner approved): both describe `affectedServices` of the edit in the same words, which `src/modules/incident/post-drafted-update.integration.test.ts` checks.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-7-draft-a-postmortem.md`
  summary: Drafting an incident update gets slow for a dismissed monitor draft with thousands of notes: 0.7 s with 2,000 and 4.7 s with 5,000. `publicTimelineEntry` looks through all entries of the incident for each one. `confirmedIncident` in `src/shared/db/public-page-sql.ts` (story 7.7) answers once for the whole incident, in 4 ms.
  evidence: Design Notes of that spec, tried on 2026-12-29. `latestPublicEntries` in `src/modules/ai/database/incident-context.repository.ts`, from story 7.4.
  target: Epic 8 (default). RESOLVED by the Epic 7 close-out 1 (2026-12-31): the rule is asked of the 20 latest entries alone, which takes 0.15 s at most with 10,000 entries. `confirmedIncident` alone would have left a confirmed incident at up to 8 s while Postgres has no statistics or old ones.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-7-draft-a-postmortem.md`
  summary: One unit test can fail while the computer is busy: "takes a text four times as long under eight times as long" in `src/modules/ai/domain/clean-prompt-text.spec.ts` (story 7.3). It measures by the clock, so the time of other programs counts too.
  evidence: It failed once on 2026-12-28 and twice on 2026-12-29, each time with four jobs at once (the last time 219.9 ms against 23.5 ms), and never alone. Tried on 2026-12-29 beside 66 busy programs, 40 rounds each: by the clock 1 failed and the worst was 11.9 times as long; by the process's own time (`process.cpuUsage()`) none failed and the worst was 6.3 times. It failed again on 2026-12-31 in the last full run of story 7.14, which does not touch the filter: 14.7 ms and then 171.0 ms, where 137.6 were allowed, while two runs of all unit tests and the static checks ran side by side. The other of the two passed in the same minute, and alone the test passed three times out of three.
  target: Epic 8 (default). RESOLVED by the Epic 7 close-out 1 (2026-12-31): it measures the process's own time.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-8-save-and-read-a-postmortem.md`
  summary: No operation shows an older version of a postmortem, and a save is not checked against the version it began with. When two members edit at once, the later save hides the other's changes, which stay stored.
  evidence: DOMAIN (Postmortem) decided the versions, and the owner confirmed it for this case on 2026-12-29. An operation that lists the versions would show them. Since story 7.9 the `acceptedAs` of an AI draft can name an older version, whose text nobody can open.
  target: Story 8.16 (planned 2026-12-31).
- source_spec: `docs/bmad/implementation-artifacts/spec-7-8-save-and-read-a-postmortem.md`
  summary: GraphQL repeats the whole input in each of up to 50 errors about it, so 1 MB sent without a sign-in gets 52 MB back in 0.7 s. It concerns every operation that takes an input, and is older than story 7.8.
  evidence: Tried on `createIncident` on 2026-12-29, with one text of 1 MB and 49 unknown fields or more. The errors reach `src/server/graphql-error-formatter.ts` as one error, whose `originalError.errors` holds the list. With each of those messages cut to 500 characters the answer was 0.03 MB, in 0.2 s.
  target: A pull request of its own right after story 7.8 (owner, 2026-12-29). RESOLVED by that pull request (`spec-epic-7-graphql-long-error-answers.md`, owner approved): of several wrong variables only the first mistake is answered (`src/server/graphql-variables-check.ts`), and a long message of GraphQL's own is cut in the middle (`src/server/graphql-error-formatter.ts`), so 1 MB of wrong variables gets at most 3.5 KB back. Long names in a query were repeated the same way and are cut too. Four neighbours were closed with it: a query has at most 1,000 lines, because very many line breaks in a wrong query held the process for 45 seconds; its aliases have at most 1,000 characters together, because GraphQL repeats an alias for every item of a list; a refused `subscribe` no longer writes the caller's text into the log; and a variable that is null where null is not allowed is refused before the operation runs, where it was a 500, up to 3 MB in the log, and 2.4 seconds of work for a query of 2 KB.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-8-save-and-read-a-postmortem.md`
  summary: A corrected version of a postmortem names no AI draft, so a read of the newest version does not tell that an older one began as one.
  evidence: A draft can be used once, so a corrected version leaves `aiDraftId` out, and reads answer null for it. The older version still names the draft. `acceptedAs` has to name that version, also when a newer one exists.
  target: Story 7.9. RESOLVED by story 7.9: `acceptedAs` of a read draft names the version that names the draft, whatever is newer, which `src/modules/ai/read-ai-drafts.integration.test.ts` checks.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-7-graphql-long-error-answers.md`
  summary: A `subscription` sent to `/graphql` over HTTP, where only queries and mutations belong, is answered with 500 "Internal Server Error" and logged at `error` with a stack, as if the server had failed. It is the caller's mistake.
  evidence: Reproduced on 2026-12-29 with `organizationEvents`, with a session and without. GraphQL runs it like a query and finds null where the field allows none. Nothing of the caller's reaches the answer or the log, and without a session the rate limit bounds the lines. Older than that spec, which leaves alone what the formatter masks.
  target: Story 8.5 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), with the entry on the `error` lines of the live-update socket: refuse it before it runs, with a message, logged once at `info`.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-7-graphql-long-error-answers.md`
  summary: Nothing limits the size of an answer to a right GraphQL query, and a caller who does not read the answer is never cut off, so what the server built stays in its memory until the caller leaves.
  evidence: Measured on 2026-12-29 with that spec's limits in place: a query of 4 KB gets up to 7 MB back without a session, and a signed-in member with the longest postmortem 58 MB. A hundred callers who never read the 7 MB took the api from 383 MB to 1.9 GB of memory. Within the limits on tokens and fields (2026-12-23) such a query is right, so older than that spec, which bounds only what repeats the caller's own text.
  target: Story 8.6 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), before release: decide between a limit on an answer's size and cutting off a caller who does not read, for REST too.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-7-graphql-long-error-answers.md`
  summary: The api takes any `request-id` header as the request's id, as long as Node lets headers be (16 KB). It writes the id into every log line of the request, and twice into the line of a refusal, and sends it back in the refusal.
  evidence: That spec's third check. Measured on 2026-12-29 without a session: a request with an id of 15,000 characters wrote 60 KB of log in three lines. A GraphQL operation does not multiply it further, because no field at the top of a query or a mutation may be null, so a refusal of ours is answered once. `genReqId` in `src/server/build-app.ts`, older than that spec.
  target: Story 8.4 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), trusted proxy (audit F-18), which decides whose `request-id` counts: take only a short one, and make a new id otherwise.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-7-graphql-long-error-answers.md`
  summary: On the live-update socket, a `subscribe` whose `operationName` names no operation of its query is answered with an internal JavaScript message, "Cannot read properties of null (reading 'operation')", and a query that is not a text with "documentAST.definitions is not iterable". A client should only read messages that are meant for it.
  evidence: That spec's third reviewer. Reproduced on 2026-12-29 without a session. mercurius looks for the operation in `handleGQLStart` of `lib/subscription-connection.js` and hands on whatever is thrown. Nothing of the caller's or of the server's data is in it, and nothing is logged. Older than that spec, which leaves the socket's answers alone.
  target: Story 8.5 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), with the entry on the `error` lines of the live-update socket, which refuses a wrong `subscribe` before mercurius reads it.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-9-read-ai-drafts-again.md`
  summary: The reads of AI drafts leave a weekly digest out: it is not in the list and answers 404 by id.
  evidence: Story 7.9 knows the kinds `incident_update` and `postmortem`. For a digest the reads need its kind in `AI_DRAFT_KINDS`, its content as a field of its own in one draft, and new words for `incidentId` and `requestedByUserId`, which a digest may leave null.
  target: Story 7.12. RESOLVED by story 7.12: the list, its filter and the read by id know `weekly_digest`, both have `weekStart`, and one draft has `weeklyDigest`. The words of `requestedByUserId` stay: a member asks for every digest there is so far.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-9-read-ai-drafts-again.md`
  summary: The list of AI drafts ends at the 100 newest and has no second page. An older draft is found through its incident, unless that has more than 100 newer ones of the same kind.
  evidence: The epic asks for exactly this limit, and the owner approved it on 2026-12-30. With the default limits an organization gets at most 40 drafts a day.
  target: Story 8.17 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), with the pagination policy (audit F-14).
- source_spec: `docs/bmad/implementation-artifacts/spec-7-9-read-ai-drafts-again.md`
  summary: Only the list of AI drafts has a test that notices when a route puts what the caller sent after the session's organization, as in `{ orgId: context.orgId, ...req.query }`. REST keeps an unknown query parameter, so `?orgId=` would then read another organization. Every route and resolver has the right order today.
  evidence: Tried on 2026-12-30 with that list. In the other order it answered with another organization's draft, and no test failed until one was added. `src/shared/api/contract/authenticated-surface.spec.ts` already reads every operation with the TypeScript parser, and could hold each to the order.
  target: Epic 8 (default). RESOLVED by the Epic 7 close-out 1 (2026-12-31): `authenticated-surface.spec.ts` holds every operation to the order, and fails where it cannot read one.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-10-ask-about-uptime.md`
  summary: A question can only be about uptime. The kinds `incidents` and `maintenance`, and their fields, are missing from the intent and the sources.
  evidence: AI.md 3.2 has `incidentStatuses`, `impacts` and `maintenanceStatuses` in the intent, and `status` and `impact` in a source. They come as new values of `NlQueryKind` and `NlQuerySourceType`. With them these texts of story 7.10 change: the operation, the instructions to the AI, the answer for `unsupported`, and the words of `sources` and its fields.
  target: Story 7.11. RESOLVED by story 7.11: both kinds are searched, and the texts named here are changed.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-10-ask-about-uptime.md`
  summary: A service whose name looks like an email address or a key cannot be asked about. The gate takes the name out before the AI sees the question, and the answer then says that the AI gave a name which is not in the question. `Basic API` is such a name too, because the gate takes out what follows `Basic`.
  evidence: Tried on 2026-12-30. The AI gets `How was the Basic [secret removed]?`, and the name it gives back does not stand in the question. Of 54 names of services tried, `Basic API` is the only one without an address in it that is taken out of every question. The gate could tell the handler what it took out, or the answer could say why the name was left out.
  target: Story 7.11, which asks the owner about the words of these answers anyway. RESOLVED by story 7.11: the name is still not looked up, but the answer now says that WatchDog hid it from the AI, and asks for another part of it.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-10-ask-about-uptime.md`
  summary: A name is found only if its spaces and letters are the same characters in the question, in the answer of the AI and in the stored name. With two spaces, a line break or a no-break space inside it, or with an accent written as a character of its own, it is left out. `Auth  Service` with two spaces is looked up as `Auth`, which also finds "Auth Gateway".
  evidence: Tried on 2026-12-30 with the finished code. No figure is wrong, because the answer names each service it is about. To count them as the same, the comparison with the question and the search in the database both have to change, and so does a rule that the owner approved.
  target: Story 7.11, which looks names up in the same way. RESOLVED by story 7.11: white space and accents count as the same in the question, in the answer of the AI and in the stored name.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-10-ask-about-uptime.md`
  summary: The uptime query of the public page is slow while Postgres has old statistics about an organization that has just grown. Each service is then compared with all its organization's days.
  evidence: Tried on 2026-12-30 with 500 public services and 90 days each. `listPublicUptime` took 2.2 seconds with statistics from before their rows came, and 0.3 seconds once the tables were analyzed. The search of story 7.10 had the same weakness, up to 9 seconds, until each service looked up its own days with `cross join lateral`.
  target: Story 8.19 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), which measures the load anyway.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-11-ask-about-incidents-and-maintenance.md`
  summary: The gate leaves a secret in a prompt when a tab stands between its label and the secret, as in `password:<tab>hunter`. It goes to the AI.
  evidence: Two of the story's reviewers. Reproduced on 2026-12-30, and older than that story. A prompt holds its data as JSON, where a tab is written as `\t`, while the rules in `src/modules/ai/domain/clean-prompt-text.ts` allow only a space or a real tab there. `password: hunter` is taken out. `password:<tab>hunter`, `token =<tab>Abc123def`, `cookie:<tab>sid=abc123` and `Bearer<tab>abc123DEF` are not. An email address, and a value that looks like a key by itself, are still taken out. This holds for every AI feature.
  target: Story 7.12, which sends more stored texts through the gate. RESOLVED by story 7.12: all ten places in `src/modules/ai/domain/clean-prompt-text.ts` that allow a space or a tab also allow a tab as JSON writes it, which its spec checks.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-12-draft-a-weekly-digest-on-request.md`
  summary: The words of `requestedByUserId` say "Null once their account is deleted", but a digest that the worker writes has no person from the start.
  evidence: `AI_DRAFT_WORDS.requestedByUserId` in `src/modules/ai/dtos/ai-draft.response.dto.ts`, which Swagger and the SDL show. True of every draft until story 7.13.
  target: Story 7.13, in words the owner approves. RESOLVED by story 7.13: the words also name a digest that WatchDog wrote by itself.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-12-draft-a-weekly-digest-on-request.md`
  summary: Compose passes 26 of the 52 settings that `.env.example` explains to nobody, among them `MONITOR_ALLOWED_CIDRS`, `MONITOR_CHECK_CONCURRENCY` and four that say how long data is kept: `CHECK_RESULTS_RETENTION_DAYS`, `ROLLUP_RETENTION_DAYS`, `NOTIFICATION_RETENTION_DAYS` and `SUBSCRIBER_PENDING_GRACE_DAYS`.
  evidence: `docker-compose.yml`, seen on 2026-12-30 and counted on 2026-12-31 (22 of the 26 are commented out in `.env.example`), and `.dockerignore` keeps `.env` out of the image. So under Compose every server uses the defaults, whatever its `.env` says. With a longer value there, such as `CHECK_RESULTS_RETENTION_DAYS=90`, the worker deletes data that its owner meant to keep.
  target: Story 8.3 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), together with the addresses and the mail settings. Whoever passes the four that say how long data is kept has to warn that a shorter value deletes older days on the worker's first pass.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-12-draft-a-weekly-digest-on-request.md`
  summary: The gate leaves a secret in a prompt when a blank other than a space or a tab stands between its label and the secret, such as the no-break space of a web page, or when a tab stands inside a label of two words, as in `api<tab>key: abc123DEF`.
  evidence: Two of the story's reviewers. Reproduced on 2026-12-30 with U+00A0, U+202F and U+2003 after `password:` and with U+00A0 after `Bearer`, and older than that story. `BLANK` in `src/modules/ai/domain/clean-prompt-text.ts` is a space or a tab, and a label of two words takes only a space, `_` or `-` between them. This holds for every AI feature. A value that looks like a key by itself is still taken out.
  target: Story 7.13, which changes the gate anyway. RESOLVED by story 7.13: every blank within a line counts, a zero-width space too, and a label of two words may have several between them. What stands on the next line is an entry of its own below.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-12-draft-a-weekly-digest-on-request.md`
  summary: On a computer with many cores, `pnpm run test:integration` comes near the 100 connections of Postgres, so a few more suites can make it fail. And a suite whose `after` fails never ends, because it does not reach the lines that close its connections. Then the whole run waits for ever.
  evidence: Seen twice on 2026-12-30 with 22 cores, where `node --test` runs 21 files side by side. They held or asked for 99 connections at once, five or six suites failed with `remaining connection slots are reserved`, and `incident-detail-read.integration.test.ts` never ended. An error put into its `after` does the same, one in its `before` alone does not. Story 7.12 made three suites read in turn. The run passes since then, but still came to 97. With 14 files side by side it came to 45 and took no longer. CI has few cores, and it never failed there.
  target: Story 8.20 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), and no job of its own: a suite gets a `finally` when it is changed anyway, as those of `worker-lifecycle` did on 2026-12-31. 61 of the 88 suites did something in `after` before they closed the app, without one. Tried on 2026-12-30: `--test-force-exit` ends such a run, but it then reports no failure and exits with 0, so CI would be green. `--test-timeout` does not end it. The new suite of story 7.13 reads its tables in turn and closes its app in a `finally`.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-13-write-the-weekly-digest-on-mondays.md`
  summary: The gate leaves a secret in a prompt when it stands on the line below its label, as in `Password:` with `hunter2` on the next line.
  evidence: Reproduced on 2026-12-30, and older than story 7.13. No rule for a label and its value in `src/modules/ai/domain/clean-prompt-text.ts` reads over a line break. This holds for every AI feature. A value that looks like a key by itself is still taken out. A rule that simply reads on lets through what is taken out today: it takes the next label for the value, as in `secrets:` with `token: abc123DEF` below it. It also takes a list mark for it, as in `- hunter2`.
  target: A job of its own, offered to the owner after story 7.13. The next line needs rules of its own that run after the others, that do not take a label or a list mark for a value, and that leave an ordinary word there. RESOLVED by the Epic 7 close-out 2 (2026-12-31): three rules of their own do this, for the labels of passwords and other secrets, for `Authorization` and for `Cookie`. An ordinary word that is a password stays there, and so do later words of the line.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-13-write-the-weekly-digest-on-mondays.md`
  summary: The gate leaves a secret in a prompt when a zero-width non-joiner, a zero-width joiner or a word joiner (U+200C, U+200D, U+2060) stands where a blank could stand.
  evidence: Two of the story's reviewers. Reproduced on 2026-12-30 with `password` + U+2060 + `: hunter2XY9` and with `Bearer` + U+200C + `abc123DEF`, and older than story 7.13, which made U+200B and what `\s` counts, such as U+FEFF, a blank. In `password:` + U+200C + ` hunter2XY9` the invisible character is taken out in place of the secret. This holds for every AI feature. A value that looks like a key by itself is still taken out.
  target: With the entry above. The first two are ordinary characters in some scripts and in emoji, so a text in such a script must stay as it is. RESOLVED by the Epic 7 close-out 2 (2026-12-31): the three count as a blank beside a label or its separator, as U+200B does, and stay everywhere else.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-7-closeout-2-secrets-filter.md`
  summary: The gate leaves a secret in a prompt when a mark of formatting stands between the label and the value on one line, or an invisible character other than U+200B, U+200C, U+200D and U+2060.
  evidence: Reproduced on 2026-12-31, and older than this change, which reads over such marks only at the end of the label's line. `**Password:** hunter2` becomes `**Password:[secret removed] hunter2`, so the mark goes and the secret stays. A row of a table such as `| Password: | hunter2 |` does the same. `**Password**: hunter2` stays whole. So does `password` + U+200E + `: hunter2`, also with U+200F, U+00AD or U+2066. On the lines below a label only one value goes, so the second item of a list stays. And a name such as `admin:` there is taken for a label of its own, so `Passwords:` with `admin: hunter2` below it stays. This holds for every AI feature. A value that looks like a key by itself is still taken out.
  target: The owner decides. A rule for the label's own line changes what goes today, so it needs the same comparison with the filter before as this change had. RESOLVED by the Epic 7 close-out 4 (2026-12-31): formatting between a label and its value is read over, on the label's line too, and every character that Unicode lists as invisible (`Default_Ignorable_Code_Point`) counts as a blank beside a label. A list and `admin:` below a label are left, in the entry below.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-7-closeout-4-marks-on-one-line.md`
  summary: The gate leaves a secret in a prompt when no `:` or `=` stands behind its label, or when the label is not in English, and it takes out only one value for each label.
  evidence: Reproduced on 2026-12-31, and older than this change. `| Password | hunter2 |`, a table with its labels in the first row, `Password - hunter2`, `Password (prod): hunter2`, `Password：hunter2` with a full-width colon, `Passwort: hunter2`, `<password>hunter2</password>` and `Password:&nbsp;hunter2` stay whole. So does a value in square or curly brackets, as in `Password: [hunter2]`. Of several words, and of a list below a label, only the first word goes: `Password: correct horse` keeps `horse`. In `Passwords: admin: hunter2` only `admin:` goes, and below a label `admin: hunter2` stays whole. `Password: <b> hunter2`, `Password:<br> hunter2`, `<td>Password:</td> <td>"hunter2"</td>`, `***Password:*** hunter2`, `Bearer access_token: k-1` and, below a label, `` `"hunter2"` `` lose what stands before the secret and keep the secret. This holds for every AI feature. A value that looks like a key by itself is still taken out.
  target: Story 8.15 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), action item 2 of the Epic 7 retrospective, together with the entry of that retrospective below. Without a separator a label is often an ordinary word ("The password reset emails were late"), so a rule for it would take out plain speech.
- source_spec: `docs/bmad/implementation-artifacts/spec-7-14-delete-old-drafts-and-counts.md`
  summary: `src/worker-lifecycle.integration.test.ts` is the slowest test file, and a full run of the integration tests waits for it at its end.
  evidence: Alone it took 134 seconds on 2026-12-30. In a full run on 2026-12-31, with other work on the computer, it took 278 of 288 seconds. Two nested blocks take 28 of the 134 seconds ("Story 7.13: the AI loop of a spawned worker") and 18 ("Story 6.7: shutdown and the dispatch budget in a spawned worker"). In files of their own they could run beside the rest, which would leave 88 seconds, a third less. Nobody has tried it.
  target: A job of its own (owner, 2026-12-31). The two blocks have 285 lines. They share about 170 lines of helpers with the rest of the file, which would move to `src/shared/testing/`. RESOLVED by the Epic 7 close-out 1 (2026-12-31): three files that run side by side, with the shared helpers in `src/shared/testing/worker-lifecycle.ts`.
- source_spec: `docs/bmad/implementation-artifacts/spec-epic-7-closeout-1-small-repairs.md`
  summary: The public page and the Atom feed get slow for an incident with thousands of timeline entries, because they ask `publicTimelineEntry` of every entry, as the draft of an incident update did.
  evidence: Review Triage Log #7 of that spec. Measured on 2026-12-31 for one organization. The page (`listActiveIncidents` in `src/modules/status-page/database/public-status.repository.ts`): 3 to 4.5 s for an open incident with 5,000 entries at `draft` and 5,000 after them, 0.8 s with only the latter while Postgres has no statistics or old ones, and 0.03 s once it has counted. The feed (`latestChanges` in `src/modules/notification/database/public-history.repository.ts`): 1.8 s for a dismissed draft with 5,000 entries after it, once counted. It needs thousands of entries in one incident, and only members write them, one at a time.
  target: Story 8.19 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), which measures the load. Two ways, neither tried: a limit on the entries of one incident, which the page sends all of, or a query that looks for the first active entry once.
- source_spec: `docs/bmad/implementation-artifacts/epic-7-retro-2026-12-31.md`
  summary: The gate leaves a part of a secret in a prompt when the secret holds `,` `;` `&` or `[`, and it leaves the whole login of a URL whose password holds `/`, `#` or `?` as they are.
  evidence: DR-2. Reproduced on 2026-12-31, and older than the Epic 7 close-out. `Password: Summer&Winter24` becomes `Password: [secret removed]&Winter24`, also in quotes, because `SECRET_VALUE` in `src/modules/ai/domain/clean-prompt-text.ts` ends at these characters. `postgres://app:Zx9/q7Lm@db:5432/x` stays whole, because the rule for a login ends at them. With `%2F` in place of the `/` the login goes. This holds for every AI feature.
  target: Story 8.15 (planned 2026-12-31). Earlier note: Epic 8 (owner, 2026-12-31), action item 2 of that retrospective, in one job with every other gap of the filter. One table of all forms comes first, with what must come out of each, and runs against the filter of today. Then a small parser for label, separator and value could replace 12 of its 17 rules. Its answers are compared with those of today's filter, so that nothing that goes today stays.
- source_spec: `docs/bmad/implementation-artifacts/epic-7-retro-2026-12-31.md`
  summary: A draft is lost, and the answer says that the incident or the organization does not exist, when the account of the person who asked is deleted while the AI writes.
  evidence: DR-3. Reproduced on 2026-12-31 with a row of `"user"` deleted during the call. The answer was 404, "Incident ... not found", the call was counted and no draft was stored, although the incident was there. `src/modules/ai/application/ai-draft-store.service.ts` takes every refused foreign key for a deleted incident or organization, and `requested_by_user_id` has one too. Story 7.12's review saw the same for a digest.
  target: After version 1 (owner, 2026-12-31): No part of WatchDog deletes an account yet. The change that adds it takes this along. Earlier note: The change that lets a person delete an account. Until then no part of WatchDog deletes one. The draft should be stored without a person, as `on delete set null` leaves the older ones.
