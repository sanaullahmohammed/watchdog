---
title: 'Story 7.6: Post a drafted update'
type: 'feature'
created: '2026-12-28'
status: 'done'
baseline_commit: '6d78a9e03f557f7bb18cd9f27ef44e6173773b54'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** A member can ask the AI for a draft of an incident's next update (stories 7.4 and 7.5), but nothing connects the draft with what is then posted. Nobody can see later that a text began as an AI draft, or who approved it.

**Approach:** Posting an update and moving an incident take an optional `aiDraftId`. The timeline entry they write then holds the text as the member sent it, the member, and the draft. That row is the approval record. Each draft can be used once.

## Boundaries & Constraints

**Always:**
- **The column.** `incident_updates.ai_draft_id` as DOMAIN gives it (IncidentUpdate): nullable, unique where set, and a foreign key over the draft, the incident and the organization together, without an `on delete` rule. So an accepted draft cannot be deleted, while deleting the organization still works. `watchdog_app` may insert the column, and still can neither `UPDATE` nor `DELETE` an entry.
- **What is stored** with `aiDraftId`: the text exactly as sent, the person who sent it, and the draft, in the one transaction that also moves the incident. The draft's own row stays as the AI wrote it. Events and emails are those of any other update or move, once each.
- **What is refused, and with which words.** The first line that applies counts, the same for both operations and over REST and GraphQL. Nothing is then written or moved, and no event or email follows.

  | # | When | Answer |
  |---|---|---|
  | 1 | An id is malformed, or `aiDraftId` is `null`; the message is `null`, empty or over 4,000 characters; the message of a post is missing or only spaces | 400, naming the field, as today |
  | 2 | A draft is named, and the message of a move is missing or only spaces | 400: `A message is required when aiDraftId is given.` |
  | 3 | A command names a draft but no person, which no route can send | 400: `Only a person can accept an AI draft.` |
  | 4 | The incident is unknown | 404, as today |
  | 5 | The draft is unknown, of another organization, or deleted before the entry is written | 404: `AI draft <id> not found` |
  | 6 | The draft is of another kind: a postmortem or a weekly digest | 409: `This AI draft is not a draft of an incident update.` |
  | 7 | The draft was written for another incident | 409: `This AI draft was written for another incident.` |
  | 8 | The draft was used before, or is used by another request at the same moment | 409: `This AI draft was already used. Check the incident's timeline before you send it again.` |
  | 9 | The move is not allowed | 400, as today |

- **When.** 1 to 3 need no database. 4 takes the incident's lock, as today. 5 to 8 read the draft after that lock and before 9, so that the same move sent twice hears that the draft is used, not that the move is illegal.
- **Two guards for "once":** the read of 8, and the unique index for two posts at the same moment, which share the incident's lock and so do not wait for each other. A database error becomes one of these answers only by the name of the key that refused: the foreign key to the draft is 5, the unique index is 8. Any other error stays what it is.
- **"Only spaces"** is today's rule for a blank message (`trim()`).
- **Not asked:** which status the draft was written for, because the person approves the text and not the draft; whether AI is still switched on, or the server still has one, because posting needs no AI; whether the incident is itself still a draft that a monitor opened.
- **Without `aiDraftId`** both operations work exactly as before.

**The other words** that a member reads, in Swagger and in the GraphQL schema:

| Where | Text |
|---|---|
| `aiDraftId`, on both operations | The id of the AI draft that the message is based on, even if you changed the text. A draft can be used once, and only for its own incident. |
| the same, on a move, continues | Needs a message. |
| `message` of a move, which has words only in Swagger. Was: "The timeline entry this transition appends; a default is written when absent" | The timeline entry this transition appends; a default is written when absent. Required when aiDraftId is given. |
| `affectedServices` of the incident's edit, which has no words today | Replaces the whole list: a service that is not in it is removed. Leave the field out to keep the list as it is. |

**Never:**
- No AI call, no new operation, event, table or setting, and no change to `docs/genesis/`, the gate, `AI_MUTATIONS` or the prompts.
- No answer changes, not even the timeline's. The public page, the feed and the emails say nothing about AI. Story 7.9 shows members what became of a draft.
- No database rule that an entry with a draft needs a person: `created_by_user_id` becomes null when that account is deleted, and the rule would block the deletion.
- Nothing for postmortems. The check stands once in the `incident` module, where story 7.8 can use it.
- Known and left to Epic 8, because it concerns every route: REST ignores a field it does not know, so a misspelled `aiDraftID` posts without a record; a NUL character in a message, and an id written `urn:uuid:…`, answer 500.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Post a drafted update | The draft's id and a text the member changed, over REST or GraphQL | 201, or the entry's id; the entry holds the changed text, spaces and line breaks included, the member and the draft; one `incident.update_posted`; one email for each subscriber | N/A |
| Move with one | The next status, the text and the draft's id | The incident moves; the entry as above; the events of any such move, once each; one email for each subscriber | N/A |
| A second person | One member asked for the draft, another posts it | The entry names the one who posted | N/A |
| Again | The same request twice, one after the other | One entry | 409, line 8; for a move too, although it is no longer allowed |
| At the same moment | Two posts, or two equal moves, with one draft | One entry, its events once | 409, line 8, for the other |
| Deleted meanwhile | The draft is deleted between the check and the write, for a post and a move | Nothing written or moved | 404, line 5 |
| Several reasons | An unknown incident with a draft and a blank message (a move), with a draft and no person (a command), with an unknown draft; a digest, which has no incident; a used draft of another incident; an unknown draft and an illegal move | Nothing written | Lines 2, 3, 4, 6, 7, 5 |
| A usable draft | An illegal move, then a legal one with the same draft | The second works | 400, line 9, for the first |
| No AI | AI is switched off, on a server without a provider | The draft is accepted | N/A |
| Another status | A draft written for `resolved`, sent with a move to `identified` | It is accepted | N/A |
| A monitor's draft incident | A note, then its confirmation, each with a draft | As without: no `incident.update_posted` for the confirmation, but `incident.confirmed` | N/A |
| Capital letters | The ids of the incident and of the draft in capitals | The draft is accepted | N/A |
| The account is gone | The member who approved is deleted | The entry stays without a person and still names the draft | N/A |

</frozen-after-approval>

## Code Map

- `src/modules/incident/commands/post-incident-update/` and `src/modules/incident/commands/transition-incident/` -- the two slices. Route and resolver pass each field on **by name**, so `aiDraftId` has to be added in four places, and to the object each handler gives `assertMatchesSchema`.
- `src/modules/incident/database/incident.repository.ts` -- `appendUpdate` (217) writes every entry; `create-incident` and `create-draft-from-monitor` call it too and never have a draft. `insertImpacts` shows where a database error becomes an answer, but it looks only at `code`; here `error.constraint_name` decides. `findById` takes the lock.
- `src/modules/incident/database/incident.repository.port.ts` -- the type of `appendUpdate`'s entry (80).
- `src/modules/incident/domain/incident-timeline.ts` -- `timelineEntryMessage`: the rule for a blank message, and the default text of a move.
- `src/modules/incident/domain/incident.errors.ts`, `src/shared/exceptions/exceptions.ts` -- `ArgumentInvalidException` 400, `NotFoundException` 404, `ConflictException` 409.
- `src/modules/incident/commands/update-incident/update-incident.{schema,graphql-schema}.ts` -- `affectedServices`, without words today.
- `src/modules/ai/commands/draft-incident-update/draft-incident-update.schema.ts` -- the pattern for words that both surfaces share.
- `db/migrations/20261227120000_create_ai_drafts.sql` -- the key `(id, incident_id, org_id)` to reference. `db/migrations/20261017130000_incident_updates_sequence.sql` -- why insert is granted per column.
- `src/shared/testing/` -- `capturing` and `capturingTypes` (events), `holdTransaction`, `waitUntilBlockedBy` and `waitUntilWaiting` (locks), `insertDraftIncident` and `insertConfirmedSubscriber` (fixtures). `runNotificationPass` in `src/worker.ts`: the worker's email pass, which `send-queued-email.integration.test.ts` runs for its own organizations.
- Do not add a file `ai-draft.repository.ts`: the app registers repositories by file name across all modules, and `ai` has that one.
- Tests that state today's behaviour and change on purpose, and no others:
  - `src/modules/incident/incident-updates.integration.test.ts` (216): the columns that `watchdog_app` may insert;
  - `src/shared/db/foreign-table-allowlist.spec.ts` (76): `incident: []`.

## Tasks & Acceptance

**Execution:**
- [x] `db/migrations/20261228120000_add_ai_draft_id_to_incident_updates.sql` -- the column, `incident_updates_ai_draft_fkey`, the partial unique index `incident_updates_ai_draft_uk` and the insert right; `migrate:down` drops the column, which takes the other three with it.
- [x] `src/modules/incident/domain/ai-draft.ts` (new) -- the words of `aiDraftId`; the check of lines 2 and 3; the check of lines 5 to 8 on what was read of a draft. `src/modules/incident/domain/incident.errors.ts` -- its errors.
- [x] `src/modules/incident/database/incident.repository.{port.ts,ts}` -- a read of a draft (its kind, its incident, whether an entry names it), and `aiDraftId` in `appendUpdate`, optional, with the two key names turned into lines 5 and 8.
- [x] Both slices -- the field in schema, SDL (`ID`), route, resolver and handler; the new words of a move's `message`.
- [x] `src/modules/incident/commands/update-incident/update-incident.{schema,graphql-schema}.ts` -- the words of `affectedServices`.
- [x] `src/shared/testing/` -- `insertAiDraft` in `ai.ts`, moved from `src/modules/ai/draft-incident-update.integration.test.ts` (1997), and `rowsOf` in `tenant.ts`, moved from there (237); that suite then uses both.
- [x] `src/modules/incident/post-drafted-update.integration.test.ts` (new) -- every row of the matrix, every line of the table over REST and GraphQL for both operations, and the criteria below. The two tests named above.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- mark story 7.5's entry about the list of services as resolved; add to the entry on REST bodies that a misspelled `aiDraftId` costs the record of an approval, and that a NUL character was tried for incident messages (500); add to the entry on ids that are not canonical `aiDraftId`, the `incidentId` of a request for a draft, and that a posted update announces the incident's id as the request spelled it.

**Acceptance Criteria:**
- Given a member who asks for a draft (fake provider), changes it and posts it with the `id` from the answer, when the draft's row is read, then it still holds what the AI wrote, and the entry holds what the member sent.
- Given that entry, when the public page, the feed, the email and the member's timeline are read, then they show the member's text, and neither the AI's text nor the draft's id; the timeline's answer has the same keys as before.
- Given Swagger's document and the GraphQL schema, when the descriptions of `aiDraftId` (both operations), of `message` (a move, Swagger) and of `affectedServices` (the edit) are read, then each is the text above, word for word.
- Given any refusal of the table, when it was sent, then every row of the organization's incidents, timeline and drafts is as before, no `incident.*` event was emitted, and no further email is owed.
- Given the table itself, as `watchdog_app` uses it, then Postgres refuses an entry that names a draft of another incident (23503 on the foreign key) or a used one (23505 on the unique index), the deletion of an accepted draft (23503 on the foreign key) and a change of an entry's draft (42501); and the organization can still be deleted with all of it.
- Given a database error from another key of the same insert, such as an account that was deleted at that moment, when a drafted text is posted, then it is not reported as a missing or used draft.
- Given a timeline with entries, when the migration runs up, down and up again, then they are kept, and down leaves the table as it was. Done by hand in a throwaway database and recorded below, never by a suite, because the suites share one database.
- Given each promise above, when it is broken on purpose, then its test fails, and the Implementation Notes record it.

## Implementation Notes

The plan was checked by Claude Sonnet 5.6 at high effort before its approval: seven remarks, and each changed the plan. Then Claude Sonnet 5.6 built the story at high effort in 11 minutes, because OpenCode's 5-hour limit was reached. Read in full, then made shorter: the four answers that are given in one place stand where the rule stands, in `ai-draft.ts`, and only the two that the repository gives as well are classes in `incident.errors.ts`.

Decisions the plan left open:

- The 404 names the draft's id as the request spelled it, as the incident's 404 does.
- Line 2 comes before line 3 for a command that lacks both a text and a person.
- REST turns `null` into an empty text before any check, as for every field. So `aiDraftId: null` and `message: null` get a 400 on both surfaces, but in other words.

A second reading of the table, written before the code was read, was compared with the finished code: 9,720 mixes of operation, surface or command, incident, draft, text and person, with status, words, rows and events. No difference. Then 600 rounds of five requests with one draft at the same moment, posts and moves over both surfaces, half of them with the draft's deletion among them: always one entry, or none and a 404 for each when the deletion won, and never a database error.

Breaks tried on 2026-12-28, one at a time, in copies without `.env`: 87, each on the finished code, and each makes its test fail. In 85 of them a control test still passes, and the first errors of the other two show that they fail for the right reason. A broken migration had a database of its own.

- The table: no insert right, an update right; no foreign key, one without the incident, one without the organization; one that cascades, sets all of its columns null, or only the draft; no unique index, one per status, one per text; an entry with a draft that needs a person; `ai_drafts` without row security.
- The checks: each line missing; a blank text refused only when it is missing, or only when it is spaces; 2 and 3 after the incident is read; 4 and 5, 5 and 9, 6 and 7, 7 and 8, 8 and 9 the other way round; a postmortem refused only for another incident, a draft of another incident only when it is used; the ids compared as text; the draft read before the lock, or judged after the move; `null` taken for "no draft"; `aiDraftId` or the message missing from each handler's schema check; without a draft, a text or a person asked for all the same.
- The database's errors: each of the two not turned into its answer; any 23503 taken for a missing draft.
- What is stored: `aiDraftId` not passed on in each of the four places, by each handler, or by the repository; the text trimmed, or the AI's text; no person, or the one who asked for the draft; the draft's row changed by the entry; the draft forgotten on a monitor's draft incident, by a note or by the confirmation; an entry or a move written although the answer is a refusal.
- What is announced: an event after a refusal, or before a write that is then refused; an event twice, or none; `incident.update_posted` for the confirmation of a monitor's draft incident.
- What must not matter: AI switched off, the draft's status, an incident that is still a draft.
- What is shown: the draft in the timeline's answer; the entry's id where a move answers the incident's, and the other way round for a post; each text on each surface.

The breaks and a reading of the tests before them found eight weak places, all in the tests: who sent a move was also who had asked for its draft; the status of an answer over GraphQL; a postmortem of the same incident; an unused draft of another incident; two texts, or two statuses, with one draft; a command without a draft and without a person; and the helper `insertAiDraft`, which stored a draft's content as a JSON text and not as an object. The reviews found three more: the id that a move answers over REST, what is stored on a monitor's draft incident, and a draft that a move used.

Checks on the finished code, 2026-12-28, on the branch's own database: `check`; 936 unit tests, with and without `.env`; 1,146 integration tests; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. No failure. The new suite also ran with an AI provider configured and a recorder in its place, which nothing connected to.

## Spec Change Log

## Review Triage Log

Pass 1, 2026-12-28, at high effort through OpenCode: the blind hunter by Qwen4 Max, edge cases by Kimi K3.1 Pro, verification gaps by MiniMax M4.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | blind | The test helper `insertAiDraft` sends `[object Object]` as JSON, so every insert of a draft fails | false | postgres.js asks the server for a parameter's type before it sends the value (`describeFirst` in its `connection.js`), so an object goes out as jsonb. `jsonb_typeof` gives `object` and `array`, for a first insert and a repeated one, and every suite that uses the helper passes. | reject; the helper now says so, because two reviewers read it wrong |
| 2 | blind | No test uses a draft with one operation and then with the other | low | Half true. "8 before 9" moves with a draft that a post used; the other way round had no test. | patch: "8: a draft that a move used" |
| 3 | blind | No test lets a post and a move use one draft at the same moment | low | True of the suite. The two wait for each other at the incident's row, as two moves do, so the second one reads the first one's entry. The 600 rounds of the Implementation Notes mixed both. | reject |
| 4 | blind | For a monitor's draft incident the test looks at the events, and not at the stored draft | medium | True: a confirmation that forgets the draft passed every test. | patch: the drafts of the note and of the confirmation, as stored |
| 5 | blind | The test that asks for a draft changes `env.ai` before the `try` that restores it | low | True, and without harm: only a failing `buildApp` skips the restoring, which fails the test by itself, and nothing later in that file reads the setting. | reject |
| 6 | blind | A helper of the test knows a post over REST by the words of its title | low | True. A changed title would fail the test, not weaken it. | patch: it asks for the surface and the operation |
| 7 | blind | The id that a move answers is never checked | medium | Half true. Over GraphQL `graphql-mutations.integration.test.ts` looks at it; over REST no test did, in the 19 older suites that move an incident, while the plan promises that no answer changes. | patch: the incident's id for a move, the entry's for a post |
| 8 | blind | GraphQL does not say at `message` that a named draft needs one | false | It says so at `aiDraftId`: "Needs a message." The approved words give `message` a text in Swagger only. | reject |
| 9 | edge | An `aiDraftId` written `urn:uuid:…` answers 500 to a post | low | True, tried on 2026-12-28. The approved plan leaves it to Epic 8, because every id of every route has it. | defer: the entry on ids in `deferred-work.md`, which names `aiDraftId` since this story |
| 10 | edge | The same for a move | low | As #9. | defer, with #9 |
| 11 | edge | A misspelled `aiDraftId` in a post over REST is dropped, so the text is posted without its record | medium | True, tried on 2026-12-28. The approved plan leaves it to Epic 8, because every route drops a field it does not know. | defer: the entry on REST bodies in `deferred-work.md`, which names it since this story |
| 12 | edge | The same for a move | medium | As #11. | defer, with #11 |
| 13 | gaps | No gap in the tests. Beside that, the same as #1 | false | As #1. | reject |

Pass 2, the same day: the patches changed only tests and one comment, so there was no new reviewer. What each new check protects was broken, and its test failed. Then all breaks and all checks ran once more.


## Design Notes

**Tried in a throwaway database** on 2026-12-28 with master's migrations and the new one (Postgres 17.11): up, down and up again with an entry in the table; a used draft cannot be deleted (23503; with `on delete set null` it is refused as well, but with 23502, so the tests check the code), the organization can, and the approver's account can, after which the entry still names the draft; an `UPDATE` of the new column is refused (42501); an entry by an account that is gone fails on `incident_updates_created_by_user_id_fkey`, with the same 23503 as a missing draft. That is why the key's name decides.

**Compare ids as the database holds them.** A request may write the incident's id in capital letters, so compare the draft's incident with the row that was locked, never with the text of the request.

**The order of 6, 7 and 8.** A digest has no incident, so its kind says more than "another incident". The hint to look at the timeline helps only if the draft was used on this incident.

**Races are staged, never left to chance:**
- Two posts at the same moment: hold the member's `"user"` row `for update` in a transaction, send both, wait until two backends wait (`waitUntilWaiting`), commit. Both have then read the draft as unused: one waits for the row, the other for the first one's entry in the unique index.
- Two equal moves: hold the incident's row, send both, wait for two, commit. With the draft read before the lock, the second would answer 400.
- Deleted meanwhile: delete the draft in an open transaction, send the request, wait until it is blocked, commit.

**Emails in the tests:** run `runNotificationPass` for the test's own organization only (`orgIds`), with the app's `emailSender.send` replaced by one that keeps the message. Run it twice, with the due time of what is queued moved back by a minute in between: the first pass may find a row not due yet when the clock steps back (AGENTS.md), and the second also shows that nothing is owed twice.

## Verification

**Commands:**
- `pnpm run check` and `pnpm run test`, the second also with `.env` moved aside -- expected: pass
- `pnpm run test:integration` and `pnpm run auth:schema:check` on the branch's own database -- expected: pass
- `pnpm run test:e2e` and `pnpm run test:compose` -- expected: pass

**Deliberate breaks** (story rule 11), each in a copy of the project:
- The table: no insert right; an update right on the new column; no foreign key, one without the incident, one that cascades or sets null; no unique index; a rule that an entry with a draft needs a person; `ai_drafts` without row security.
- The checks: each line of the table missing; 2 for each kind of blank; 2 and 3 after the incident is read; the draft read before the lock, or judged after the move; 4 and 5, 6 and 7, 7 and 8, 5 and 9, and 8 and 9 the other way round; the ids compared as text; `aiDraftId` missing from each handler's schema check.
- The database's errors: each of the two not turned into its answer; any 23503 taken for a missing draft.
- What is stored: `aiDraftId` not passed on in each of the four places, or by each handler; the text trimmed, or the AI's text stored instead; no person, or the one who asked for the draft.
- What is announced: an event after a refusal, also after one that comes from the write itself; an event twice, or none at all.
- What must not matter: the draft's status, AI switched off, an incident that is still a draft.
- What is shown: the draft in the timeline's answer; each text on each surface.
