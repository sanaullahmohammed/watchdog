---
title: 'Story 7.8: Save and read a postmortem'
type: 'feature'
created: '2026-12-29'
status: 'done'
baseline_commit: 'db281026e08fd065b88045bef935921af920c190'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** A member can ask the AI for a draft of a postmortem (story 7.7), but there is no place for the report that a person approved, or wrote without AI. Nobody can read it later.

**Approach:** A member saves the postmortem of a resolved incident, and every member can read it. Each save is a new version, and reads return the newest one. A version that began as an AI draft names the draft, and that row is the approval record. No AI is called, and nothing public changes.

## Boundaries & Constraints

**Always:**
- **The operations.** Save: `POST /api/v1/incidents/:id/postmortem` (201, `{ id }`) and `savePostmortem(id: ID!, input: SavePostmortemPayload!): ID!`. Read: `GET` on the same path (200) and `postmortem(id: ID!): Postmortem!`. The `id` that is sent is the incident's; a save answers the id of the new version.
- **The request** holds the fields of AI.md 3.1's `PostmortemContent` at its top level, as 7.7 answers them, and optionally `aiDraftId`. So a client takes a draft, drops its `id` and `caveats`, changes what it wants, and sends the draft's id as `aiDraftId`.
- **The answer** of a read: `id` (the version's), the content's fields, `aiDraftId`, `createdByUserId` and `createdAt`.
- **As sent.** The content is stored and returned as the member sent it: spaces, line breaks, the time zone of `at`, the order of the lines. Nothing is cleaned, sorted, cut or converted; what cannot be kept that way is refused.
- **The shape** is `postmortemContentShape`, the one a draft has, with its limits. It gets two rules, for what would otherwise end in a broken answer: a text holds no NUL character and no half of a surrogate pair, because `jsonb` takes neither (500), and `at` holds no white space, because ajv's `date-time` takes a line break after the date, and REST then answers broken JSON.
- **Nothing is dropped in silence.** Both surfaces refuse a field that the shape does not know, also inside a line or a follow-up; a field that is left out, also `rootCause` and `incidentUpdateId`, which may be null; a value of another type, such as the number 5 for a text; and `aiDraftId: null`. One exception is GraphQL's own rule: where a list is expected it takes one line or one follow-up, as a list of one.
- **REST stops at the first problem**, as Fastify's own check does, and shows at most 100 characters of an unknown field's name. The check runs before anybody looks at the sign-in. With `validatorFor`, which lists every problem, one body of 1 MB sent by anybody took 2 seconds and 700 MB of memory and got an answer of 84 MB.
- **The table** `postmortems` is DOMAIN's (Postmortem), with keys to the incident and to the draft that span the organization, and for the draft also the incident. A draft's key is unique where set and has no `on delete` rule, so a draft that a version names cannot be deleted, while deleting the organization still works. RLS is enabled and forced, with the standard policy. `watchdog_app` may read and insert, and can neither `UPDATE` nor `DELETE` a version, nor choose its `sequence`.
- **Versions.** The newest version is the one with the highest `sequence`, never the latest time. Two saves at the same moment are both stored, neither waits for the other, and the one written last is shown.
- **What is refused, and with which words.** The first line that applies counts, the same over REST and GraphQL. Nothing is then stored.

  | # | When a member saves | Answer |
  |---|---|---|
  | 1 | The incident's id or the content is not as above | 400, naming the field |
  | 2 | A command names a draft but no person, which no route can send | 400: `Only a person can accept an AI draft.` |
  | 3 | The incident is unknown or of another organization | 404: `Incident <id> not found` |
  | 4 | The incident is not `resolved` | 409: `This incident is not resolved yet. A postmortem can be saved once it is.` |
  | 5 | The incident is a monitor's draft that was dismissed | 409: `This draft incident was dismissed, so there is nothing to write a postmortem about.` |
  | 6 | The AI draft is unknown, of another organization, or deleted before the version is written | 404: `AI draft <id> not found` |
  | 7 | The draft is of another kind | 409: `This AI draft is not a draft of a postmortem.` |
  | 8 | The draft was written for another incident | 409: `This AI draft was written for another incident.` |
  | 9 | The draft was used before, or is used by another save at the same moment | 409: `This AI draft was already used for a saved postmortem. To save a corrected version, leave out aiDraftId.` |
  | 10 | A line of the timeline names an entry that is not one of this incident | 400: `A line of the timeline names an entry that this incident does not have.` |

  A read answers 400 for a malformed id, line 3 for an unknown incident, and 404 `This incident has no postmortem yet.` for one without a version, whatever its status.
- **When.** 1 and 2 need no database. 3 reads the incident under a `for share` lock, so a save waits for a move to `resolved` that is under way. 4 and 5 come before the draft, 10 comes last. What GraphQL's own types refuse gets GraphQL's own answer, as for every operation.
- **Accepting a draft** follows one rule for both kinds: story 7.6's check gets the kind as an argument, and its two answers from the database's key names hold here too. For an update nothing changes, not one word.
- **Nothing public.** A save emits no event and owes no email. The public page, its live stream and the feed stay as they are.

**The words** that a member reads, in Swagger and in the GraphQL schema:

| Where | Text |
|---|---|
| Saving | Saves the postmortem of a resolved incident, for members and not for customers. Each save is a new version, and reads return the newest one. The answer is the id of the new version. Nothing public changes and no email is sent. |
| Reading | Reads the newest version of an incident's postmortem. Every member of the organization can read it. |
| `id`, sent with both | The id of the incident. |
| `aiDraftId`, sent with a save | The id of the AI draft that the postmortem is based on, even if you changed it. A draft can be used once, and only for its own incident. Leave it out when you save a corrected version. |
| `timeline`, sent and read | The most important moments of the incident. WatchDog keeps the order of the lines. |
| `rootCause`, sent and read | The cause, or null if it is not known. |
| `id`, read | The id of this version. |
| `aiDraftId`, read | The AI draft that this version is based on. Null if there was none. |
| `createdByUserId`, read | Who saved this version. Null once their account is deleted. |
| `createdAt`, read | When this version was saved. |

The other fields have the words of `POSTMORTEM_WORDS`, unchanged. `timeline` and `rootCause` of a draft keep theirs too: they say what the AI may write, which does not bind a person.

**Never:**
- No AI call, and no change to the `ai` module, the gate, `AI_MUTATIONS`, the event catalog or `docs/genesis/`.
- No operation that shows, changes or deletes an older version, and no check that a save began with the newest one. Two members who edit at once: the later save hides the other's changes, which stay stored. DOMAIN decided the versions, and the owner confirmed it for this case on 2026-12-29; an entry in `deferred-work.md` keeps the consequence for Epic 8.
- The server's limit of 1 MB for a request stays. The largest postmortem in plain letters has 0.3 MB; one in which every character is an emoji has 1.2 MB and gets a 413.
- Known, older than this story, and not changed by it, because each concerns every operation: an id written `urn:uuid:…` in the path or as `aiDraftId` answers 500 (inside the timeline it is line 10); and GraphQL repeats the whole input in each of up to 50 errors about it, so 1 MB sent without a sign-in gets 52 MB back (tried on `createIncident`). The second is new to us: it gets a pull request of its own right after this story (owner, 2026-12-29), and until then an entry in `deferred-work.md`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Written by a person | The content alone, over REST or GraphQL: spaces at both ends of a text, an empty line, an emoji, an `at` that ends in `+05:30` | Stored as sent with the member and no draft; every member reads the same over both | N/A |
| Begun with a draft | 7.7's answer, changed, with the draft's id, saved by a member who did not ask for it | The version names the draft and the member who saved; the draft's row is unchanged | N/A |
| Saved again | Changed content by another member, without `aiDraftId` | Reads return the new version; the old row is still there, unchanged | N/A |
| The same draft again | A second save that still names the draft | One version | 409, line 9 |
| Two saves at the same moment | Two contents, no draft, while another transaction holds the incident `for share` | Both finish while it is still held, and both are stored; reads return the one with the higher `sequence` | N/A |
| One draft at the same moment | Two saves that name it | One version | 409, line 9, for the other |
| Deleted meanwhile | The draft is deleted between the check and the write | Nothing stored | 404, line 6 |
| Resolved meanwhile | The move to `resolved` is not yet committed | The save waits for it and is stored | N/A |
| The clock stepped back | An older version with a later time | Reads return the one with the higher `sequence` | N/A |
| Not the shape | One at a time: an unknown field at the top (`aiDraftID`), in a line and in a follow-up; `rootCause` and `incidentUpdateId` left out; the number 5 for a text; `aiDraftId: null`; a NUL character, half a surrogate pair, a line break in `at` | Nothing stored, dropped or converted | 400, line 1; for what GraphQL's types know, GraphQL's own answer |
| Several reasons | Lines 1 and 2, 2 and 3, 4 and 6, 5 and 6, 7 and 8, 8 and 9, 9 and 10 at once; an incident that is still a monitor's draft, which is line 4 | Nothing stored | The first line |
| Lines | About no entry, one entry on two lines, an internal note, an entry's id in capitals; in an order of the member's own | Stored as sent | N/A |
| A foreign entry | Of another incident, of another organization, unknown, or the incident's own as `urn:uuid:…`; alone or beside good ones | Nothing stored | 400, line 10 |
| A monitor's incident | Its draft was confirmed and then resolved | A postmortem can be saved | N/A |
| No AI | AI is switched off, on a server without a provider | Saving with or without a draft, and reading, work | N/A |
| The account is gone | The member who saved is deleted | The version stays, `createdByUserId` is null | N/A |
| Another organization | Reading its incident's postmortem | Nothing of it is told | 404, line 3 |
| Nothing to read | A resolved and an open incident without a version; an unknown id; a malformed id | N/A | 404 `This incident has no postmortem yet.` for the first two; 404, line 3; 400 |
| The largest | 50 lines and 20 follow-ups, each text of 4,000 letters | Stored and read whole | N/A |
| A flood of problems | 1 MB of wrong lines, or one unknown field with a name of 900 KB, without signing in | Refused in an answer below 1 KB | 400 |

</frozen-after-approval>

## Code Map

- `src/shared/domain/postmortem-content.ts` -- the shape and `POSTMORTEM_WORDS`. `TEXT` (36) is the one place for a text's rules. Tried: `allOf: [{ pattern: '^[^\\u0000\\ud800-\\udfff]*$' }]` beside `pattern: '\\S'` works on both surfaces. Do not join the two into one pattern: it would need quadratic time. For `at`: `pattern: '^\\S+$'`.
- `src/shared/domain/postmortem-content.graphql-schema.ts` -- `PostmortemTimelineLine`, `PostmortemFollowUp`, `FollowUpPriority`: answers use them as they are. GraphQL takes no answer type as an input, so a line and a follow-up need input types, like `AffectedServiceInput`; the enum serves both.
- `src/shared/validation/typebox-guard.ts` -- `assertMatchesSchema` for the handler. The route needs a new `strictValidatorCompiler`: ajv with the same options but without `allErrors`, compiled for the schema it is handed, `({ schema }) => …`. Compiled for the body alone, as in `draft-postmortem.route.ts`, it would judge the path's `:id` by the body's schema and refuse every request.
- `src/server/plugins/error-handler.ts` (13) -- builds `subErrors`. An unknown field stands in `params.additionalProperty` and not in the path, so its name, cut to 100 characters, has to be added to `path`. No other route refuses unknown fields.
- `src/modules/incident/domain/ai-draft.ts`, `src/modules/incident/domain/incident.errors.ts` -- 7.6's rule, to widen by the kind: what `assertDraftUsable` accepts, and the words of line 7 and of `AiDraftUsedError`. The check for a person has to be usable without the one for a message.
- `src/modules/incident/database/incident.repository.ts` -- `findAiDraft` (261): `used` has to look in `postmortems` too. `appendUpdate` (222): the pattern for answers by the key's name. `findById` takes the lock.
- `src/shared/db/public-page-sql.ts` (82) -- `confirmedIncident(tx, alias)`: false for a dismissed draft. `src/modules/ai/database/incident-context.repository.ts` (280) uses it.
- `src/modules/incident/commands/post-incident-update/`, `src/modules/incident/queries/get-incident/` -- the slices to follow. `get-incident-timeline.handler.ts` tells an unknown incident from an empty result. Pass `req.body` and `args.input` on as one object, beside the ids of the session, never spread over them.
- `src/modules/ai/commands/draft-postmortem/draft-postmortem.schema.ts`, `src/modules/ai/dtos/postmortem-draft.*` -- the pattern for words that both surfaces share, and for a DTO made of the shape's fields. Tried: `{ ...postmortemContentShape.properties.timeline, description }` keeps the limits and the types. A request made of the shape's `properties` needs its own `additionalProperties: false`: without it an unknown field at the top passes.
- `src/modules/incident/index.ts` (6) -- `Dependencies`: the new repository, as `ReturnType<typeof postmortemRepository>`.
- `db/migrations/` -- `20261227120000_create_ai_drafts.sql` (RLS, keys), `20261228120000_add_ai_draft_id_to_incident_updates.sql` (the key to a draft, the unique index), `20261017130000_incident_updates_sequence.sql` (insert per column, the right to the sequence taken away), `20260911191653_incident_updates_write_time.sql` (`clock_timestamp()`).
- `src/modules/incident/post-drafted-update.integration.test.ts` -- the test pattern: `REFUSALS`, the races with `holdTransaction` and `waitUntilBlockedBy`, `emailsOf`, the words, the table. `incident-updates.integration.test.ts` (115 to 312): a table that nobody may change.
- Do not change: `src/modules/ai/`, `src/server/graphql-ai-call-limit.ts`, `src/shared/events/`, `docs/genesis/`, and what 7.6's tests expect, because they prove that nothing changes for an update.
- Tests that state today's behaviour and change on purpose, and no others: `src/shared/api/graphql-mutations.integration.test.ts` and `src/shared/api/graphql-id-queries.integration.test.ts` (an entry each), `src/shared/db/foreign-table-allowlist.spec.ts` (35 and the comment at 76).

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/20261229120000_create_postmortems.sql` -- the table, `postmortems_incident_fkey` and `postmortems_ai_draft_fkey`, the partial unique index `postmortems_ai_draft_uk`, a unique index on `(incident_id, sequence)`, an index on `org_id`, RLS, the policy and the rights; `created_at` defaults to `clock_timestamp()`, as on `incident_updates`. `migrate:down` drops the table.
- [x] `src/shared/domain/postmortem-content.ts`, `src/shared/validation/typebox-guard.ts`, `src/server/plugins/error-handler.ts` -- the two rules, the strict compiler, the name of an unknown field; the specs of the first two.
- [x] `src/modules/incident/domain/` -- `ai-draft.ts` and `incident.errors.ts` widened by the kind; `postmortem.ts` (new): the content's fields with the words above, and lines 4 and 5.
- [x] `src/modules/incident/database/` -- `findAiDraft`; `postmortem.repository.ts` (new): whether an incident is confirmed, whether every named entry is one of the incident, the insert, the newest version. `index.ts`.
- [x] `src/modules/incident/commands/save-postmortem/`, `src/modules/incident/queries/get-postmortem/`, `src/modules/incident/dtos/postmortem.*` (new) -- schema, SDL, handler, resolver and route each; the answer with one presenter.
- [x] `src/shared/testing/` -- a postmortem content for the suites; `emailsOf` moved there from `post-drafted-update.integration.test.ts`, which then uses it.
- [x] `src/modules/incident/postmortem.integration.test.ts` and `src/modules/incident/postmortem-table.integration.test.ts` (new) -- every row of the matrix, every line of the table over both surfaces, line 2 through `savePostmortemCommand` with `userId: null`, and the criteria below. The three tests named above.
- [x] `AGENTS.md` -- `postmortems` beside the other append-only tables; when a route takes `strictValidatorCompiler`, and why not `validatorFor`.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- the entry on older versions and on two members who edit at once, and the one on GraphQL's answers of 52 MB.

**Acceptance Criteria:**
- Given a member who asks for a draft (fake provider), changes it and saves it with its id, when the rows are read, then the version holds what the member sent, and the draft what the AI wrote.
- Given a saved postmortem whose texts occur nowhere else, when the public page, the feed, the emails that are owed and the timeline's answer are read, then they are as before the save, and a client that listens to the organization's live events hears nothing. No event of any type was emitted.
- Given each limit of the shape, for each text and list, when it is exceeded over REST and over GraphQL, then both answer 400 and name the field.
- Given the input types of a line and of a follow-up, when their fields are compared with the shape, then they are the same, because the parity contract compares only the top level.
- Given Swagger's document and the GraphQL schema, when the words are read, then each is the text above, word for word, for each operation and field.
- Given any refusal of the table, when it was sent, then every row of the organization's incidents, timeline, drafts and postmortems is as before, and no event was emitted.
- Given the table itself, as `watchdog_app` uses it, then Postgres refuses an update and a delete (42501), a chosen `sequence` and the use of its counter (42501), another organization's row (42501), another organization's incident and another incident's draft (23503), a used draft (23505), and the deletion of a draft that a version names (23503); and the organization can be deleted with all of it.
- Given a database error from another key of the same insert, such as an account that was deleted at that moment, when a postmortem is saved, then it is not reported as a missing or used draft.
- Given a table with rows, when the migration runs down and up again, then down removes it and nothing else, and up makes the same table. Done by hand in a throwaway database and recorded below.
- Given each promise above, when it is broken on purpose, then its test fails, and the Implementation Notes record it.

## Implementation Notes

The plan was checked by Claude Sonnet 5.6 at high effort before its approval: eight remarks, and each changed the plan. The owner approved it with all its words on 2026-12-29. The most important remarks: the plan called GraphQL's answers bounded, and they are not; and no row asked for a test of unknown fields, of fields left out, or of a read that finds nothing.

Claude Sonnet 5.6 then built the story at high effort in 23 minutes and tried 28 breaks of its own. Its production code was read and stayed as it was until the reviews.

**One rule that the approved text does not name** came from the reviews. A time that `Date` cannot read, such as `2026-12-28T10:00:00+05` or a leap second, is refused with line 1, as incidents and maintenance do (`parseDate`, whose words exist). It would have been stored for good, and no client in JavaScript could have shown it.

Found out on the way:

- A refusal by GraphQL's own types has the status 400 for one problem and 200 for several, as for every operation.
- Over REST, one problem in a field that may be null gives up to three `subErrors`.
- The handler's own check lists every problem. A member who sends 1 MB of wrong lines over GraphQL costs 0.2 s and 83 MB, and gets a short answer.

A second reading of the table of refusals, written before the code was read, was compared with the finished code: 1,104 mixes of incident, draft and content, each over REST, over GraphQL, as a command and as a command without a person, and 300 rounds of five saves and a deletion at the same moment. No difference.

The migration was tried by hand in a throwaway database, up, down and up again, with rows in the new table and around it. Down removes the table and nothing else, every other row stays as it was, and up makes the same table again.

Breaks tried on 2026-12-29, one at a time, in copies without `.env`: 224, each on the finished code, and each makes its test fail. In 205 of them a control test still passes; the other 19 change the table's own rules or the check that REST uses, each of which has one test. The first errors were read: they are about the promise, not about a server that does not start.

- The table: the right to update, to delete, to choose the number or to use its counter; no row security, or not forced; a policy that reads or writes everything; each key missing, without the organization or without the incident; a named draft that can be deleted; a draft used twice; an account that cannot be deleted or takes its versions along.
- The request: an unknown field dropped at the top, in a line or in a follow-up; its name not told, or not cut; a field left out; `aiDraftId: null`; a NUL character, half a surrogate pair, a line break in a time; a time that nobody can read, in the first line or a later one; a number for a text; every problem listed; each limit missing, or too small; each surface without its check.
- The refusals: each of the ten lines missing, and each two neighbours the other way round; the checks made only for a save that names a draft; a draft of any kind, any incident or any organization; "used" told by any draft, or not at all; both answers from the database's keys missing, and one for a key that is not meant; a dismissed incident told by another incident; an entry of another incident; one good entry enough; one entry on two lines; capitals; a URN.
- What is stored: another person or none, the one who asked for the draft; no draft; the draft's id inside the content; the AI's text; the content trimmed, joined, sorted, converted or cut; the draft's row changed; anything after a refusal.
- Two at once: a save that does not wait for the move to `resolved`; two saves that wait for each other.
- What is read: the oldest version, the latest by its time, another incident's; nothing told apart from an unknown incident; each field missing on REST and on GraphQL.
- Nothing public: an event, a notification, an entry, an email; the text on the public page, in the feed or in the timeline.
- The surfaces: no refusal for a caller without a session, on each of the four operations; each text and each field missing on REST and on GraphQL; the input types of a line and a follow-up with a field less or more; AI that has to be switched on.
- Story 7.6: the kind, the words, "used" and the person of an update's draft.

The breaks, a reading of the tests and the reviews found eight weak places in the tests: "used" and the newest version were told apart from other rows only by what other tests had left; every refused request named a draft, so a check made only then would have passed; the order of an unknown incident and an unknown draft; a malformed `aiDraftId`; another organization's read of the table; a drafted postmortem without a line; and a caller without a session.

Checks on the finished code, 2026-12-29, on the branch's own database: `check`; 996 unit tests, with and without `.env`; 1,263 integration tests; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. One test failed on the way, once, during the build: the timing test of story 7.3 ("takes a text four times as long under eight times as long"), with 241.1 ms against 24.3 ms. It then passed three times alone and in every later run. This story does not touch that code; `deferred-work.md` has an entry.

## Spec Change Log

## Review Triage Log

Pass 1, 2026-12-29: blind hunter, edge cases and verification gaps, each by Claude Sonnet 5.6 at high effort.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | gaps | No test sends a good save or a read without a session over REST, or the `postmortem` query without one | medium | True: only the mutation had such a test. A draft of 7.7 has one on both surfaces. | patch: one test for the four, with a stored version to protect; four breaks |
| 2 | blind | The same | medium | As #1. | patch, with #1 |
| 3 | blind | `at` takes times that a client cannot read, `…T10:00:00+05` and `…T23:59:60Z` | medium | True, tried: both pass the format, and `new Date()` reads neither. The times of incidents and maintenance refuse both (`parseDate`). Here nothing did, and a version cannot be changed. | patch: the handler asks `parseDate` for every line. Its words are not new; five breaks |
| 4 | edge | `at` may have 900,000 digits after the second, stored forever and sent with every read | low | True. But a version full of emoji comes as close to the server's 1 MB, and nobody writes such a time by accident. | reject |
| 5 | blind | An id as `urn:uuid:…` answers 500, in the path and as `aiDraftId` | low | True, and older than this story: the text above names it, and `deferred-work.md` has it for Epic 8. | reject |
| 6 | edge | The same for `aiDraftId` | low | As #5. | reject |
| 7 | edge | The same for the path | low | As #5. | reject |
| 8 | gaps | The same for both | low | As #5. | reject |
| 9 | blind | A postmortem at every limit in emoji does not fit into a request | low | True, and decided above: the server's limit stays, and such a request gets a 413. | reject |
| 10 | edge | The same | low | As #9. | reject |
| 11 | blind | Older versions are stored, but nobody can read them | low | Decided by the owner on 2026-12-29. `deferred-work.md` has it for Epic 8, which the reviewer was not shown. | reject |
| 12 | blind | A corrected version answers `aiDraftId: null`, with "Null if there was none" | low | The sentence is about this version, and by the approved rule a corrected version names no draft. The version that named it stays, and the words are approved. Story 7.9 can tell it from the draft's side. | reject, with an entry in `deferred-work.md` for story 7.9 |
| 13 | blind | A save can hide a colleague's, and a repeated one makes a second version | low | As #11. A repeated save with a draft is told that the postmortem is saved. | reject |
| 14 | blind | A body is read and checked before anybody looks at the sign-in | low | So it is on every route, because Fastify checks before the handler runs. Here 1 MB of wrong lines takes 21 ms, and the answer is below 1 KB. | reject |
| 15 | blind | An unknown field's name stands in `path` without the escapes of a JSON pointer | low | True: `a/b` is shown as `/a/b`. No document calls `path` a pointer. It shows a person the name they sent, and `a~1b` would not. | reject |
| 16 | blind | A command without a person stores a version without an author | false | Only the two surfaces send the command, and both pass the session's user. | reject |
| 17 | blind | The story's status, its spec and the README's "Runs today" are missing | false | The reviewer was not shown `docs/bmad`, as the workflow asks. The README calls AI assistance as a whole not built yet, and no story of this epic changed that line. | reject |
| 18 | edge | GraphQL repeats a long input in each of its errors | medium | True, and older than this story: the text above and `deferred-work.md` have it, for a pull request of its own right after this one. | reject |
| 19 | edge | `deferred-work.md` holds none of this | false | It has both entries. The reviewer's copy left out `docs/bmad`. | reject |

## Design Notes

- **The entry check compares text**, so that an id Postgres cannot read is a foreign entry and not a 500, and capitals still match. Tried: 0 for none, for the same entry twice and for capitals; 1 for an entry of another incident or organization, an unknown one and `urn:uuid:…`.

  ```sql
  select count(*)::int from unnest(${ids}::text[]) as cited (id)
  where not exists (select 1 from incident_updates u
    where u.incident_id = ${incidentId} and u.id::text = lower(cited.id))
  ```

- **Why a lock**, although `resolved` is final: the project's rule is a lock before a check that a write depends on, and with it a save that comes just after the move to `resolved` is stored instead of refused.
- **Why `used` looks in both tables:** the kind is judged first, so a draft can only be in the table of its kind. One read serves both.
- **No tie to the draft's text.** As in 7.6, nobody compares what is saved with the draft: the person approves the text, not the draft.

## Verification

**Commands:**
- `pnpm run check`, `pnpm run test` with and without `.env`, `pnpm run test:integration`, `pnpm run test:e2e`, `pnpm run auth:schema:check`, `pnpm run test:compose` -- expected: all pass, on a database of the branch's own.
