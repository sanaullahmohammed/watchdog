---
title: 'Story 7.9: Read AI drafts again'
type: 'feature'
created: '2026-12-30'
status: 'done'
baseline_commit: 'ecdccc22a0272575f7a785ddc212a2333605fdb5'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The AI's drafts are stored, but a member sees one only once, in the answer to the request that wrote it (stories 7.4 and 7.7). Nobody can find a draft again, or see what became of it and who approved it.

**Approach:** Every member can list the organization's drafts, the newest first, and open one. Each says what it became: the timeline entry or the version of the postmortem, who approved it, and when. These are only reads: nothing is written, no AI is called, and nothing becomes public.

## Boundaries & Constraints

**Always:**
- **The operations.** The list: `GET /api/v1/ai/drafts` and `aiDrafts(filter: AiDraftFilter): [AiDraft!]!`. One draft: `GET /api/v1/ai/drafts/:id` and `aiDraft(id: ID!): AiDraftDetail!`. REST answers 200, and both surfaces give the same fields with the same values. New in GraphQL beside these: `enum AiDraftKind` and `type AiDraftAcceptance`.
- **A draft in the list** has exactly `id`, `kind`, `incidentId`, `requestedByUserId`, `createdAt` and `acceptedAs`. It holds no texts (owner, 2026-12-30): with them, one GraphQL request could get 54 MB back, and one broken content would take the whole list down. The list does not read them from the database either, so 30 lists in one request stay cheap.
- **One draft** has these fields too, and `incidentUpdate` and `postmortem`. The field of its kind holds the content, with every field that stories 7.4 and 7.7 answer. The other one is null, over REST too.
- **`acceptedAs`** is null, or has exactly `id`, `approvedByUserId` and `approvedAt`: the id, the author and the time of the row that names the draft. That row is an entry of the timeline, whether posted or written by a move of the incident, or a version of the postmortem. A newer version, or another entry of the same incident, changes nothing about it. What a draft became is always of its own `kind`, so `acceptedAs` does not repeat it.
- **Order and number.** By `created_at`, the newest first, and at the same time by `id`, rising. At most 50, or as many as `limit` says, from 1 to 100.
- **Filters.** `kind`, `incidentId` and `limit` stand in one input type, `AiDraftFilter`. `kind` and `incidentId` together mean both. An incident that is unknown or of another organization gives an empty list, as an unknown service does for its monitors. Null in GraphQL's filter means "not set", for each field and for the whole filter, as in the other lists.
- **Who reads.** Every member, every draft of their active organization, also one that somebody else asked for. AI may be switched off, and the server may have no provider.
- **Deleted accounts.** `requestedByUserId` and `approvedByUserId` are null once the account is gone. The draft and `acceptedAs` stay.
- **The kinds** that the reads know are `incident_update` and `postmortem`. A stored digest, which nothing writes before story 7.12, is not in the list, takes no place in it, and answers 404 by id. `incidentId` may be null in the answer from the start, because a digest has none and a later change would break clients.
- **Told to nobody:** the sources, the provider, the deployment, the provider's request id, the token counts and a digest's week.
- **What is refused:**

  | When | Answer |
  |---|---|
  | Nobody is signed in | REST 401, GraphQL `UNAUTHENTICATED` |
  | `id` or `incidentId` is not a UUID, `limit` is not a whole number from 1 to 100, `kind` is unknown | 400, naming the field. What GraphQL's own types refuse, an unknown `kind` and a `limit` that is no whole number, gets GraphQL's own 400 |
  | The draft is unknown, of another organization, or a digest | 404: `AI draft <id> not found` |

**The words** that a member reads, in Swagger and in the GraphQL schema:

| Where | Text |
|---|---|
| The list | Lists the organization's AI drafts, the newest first: at most 50, or up to 100 with limit. The list does not hold their texts: read one draft to see what the AI wrote. |
| One draft | Reads an AI draft again: what the AI wrote, and what became of it. The incident may have changed since the draft was written. Every member of the organization can read it. |
| `id`, sent and read | The id of the AI draft. |
| `kind`, sent | Only drafts of this kind. |
| `incidentId`, sent | Only drafts that were written for this incident. |
| `limit`, sent | How many drafts at most, from 1 to 100. Without it, 50. |
| `kind`, read | What the draft is for. |
| `incidentId`, read | The incident that the draft was written for. |
| `requestedByUserId` | Who asked for the draft. Null once their account is deleted. |
| `createdAt` | When the draft was written. |
| `acceptedAs` | What became of the draft. Null if nobody has accepted it. The person who approved it may have changed the text. |
| `acceptedAs`: `id` | The id of the timeline entry, or of the version of the postmortem, that the draft became. The postmortem may have a newer version by now. |
| `acceptedAs`: `approvedByUserId` | Who approved it. Null once their account is deleted. |
| `acceptedAs`: `approvedAt` | When it was approved. |
| `incidentUpdate` | The drafted update. Null if this is another kind of draft. |
| `postmortem` | The drafted postmortem. Null if this is another kind of draft. |

The fields inside `incidentUpdate` and `postmortem` keep the words that stories 7.4 and 7.7 gave them.

**Never:**
- No migration, no AI call, no event, nothing in `AI_MUTATIONS`, nothing public, no change to `docs/genesis/` or to what stories 7.4 to 7.8 answer.
- No second page: the list ends at the 100 newest. An older draft is found through its incident, unless that has more than 100 newer ones of the same kind. With the default limits an organization gets at most 40 drafts a day.
- Known, and not changed by this story:
  - No operation shows an older version of a postmortem (Epic 8, owner, 2026-12-29). So `acceptedAs` can name a version whose text nobody can open.
  - An id written `urn:uuid:…` answers 500, here by `id` and by `incidentId`, as on every operation (Epic 8).
  - An unknown query parameter over REST is ignored, as in every list.
  - Nothing limits the size of a right GraphQL answer. One request can ask for the whole list 30 times, and gets 1.1 MB back in at most 0.2 s, with 15 MB of memory.
  - A stored content without a field that its shape requires answers 500 by id. The application writes none.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| The list | Drafts of both kinds and of two incidents, stored in another order than their times | The newest first, each with exactly the six fields | N/A |
| The same time | Several drafts with one explicit `created_at`, between an older and a newer one | By `id`, rising, between the two | N/A |
| How many | 101 drafts, and no `limit`, 1, and 100; over GraphQL also `limit: null` | The newest 50, the newest one, the newest 100; for null the newest 50 | N/A |
| Not a number of drafts | `limit` 0, 101, 1.5 and a word | N/A | 400, as in the table above |
| Narrowed | `kind` alone; `incidentId` alone; both, where each alone would give more; with `limit` 1, where the newest draft does not fit | Only what fits everything that was sent, and as many of those as `limit` says | N/A |
| No such incident | An unknown one, and one of another organization that has drafts | An empty list | N/A |
| Null over GraphQL | `kind` or `incidentId` null, beside the other one with a value; `filter: null`; no filter | As if it had not been sent | N/A |
| Bad filters | `incidentId` is no UUID; `kind` is `weekly_digest` or unknown | N/A | 400, as in the table above |
| One draft of each kind | A content in which every field and list is filled; a postmortem's with every text and list at its limit | The content whole, the other field null | N/A |
| Over today's limits | A stored postmortem's draft with a summary of 4,001 characters and 51 lines | Read whole over both surfaces | N/A |
| Not whole | A stored content `{}`, which the application never writes | The list shows the draft like any other | N/A |
| Accepted by posting | An entry from the draft, then one without a draft, both on an incident with a second, unused draft | `acceptedAs` names the first entry, its author and its time; null for the unused draft | N/A |
| Accepted by a move | The move to `identified` names the draft | `acceptedAs` names the entry that the move wrote | N/A |
| Accepted as a postmortem | One member saves a version from the draft, and another a newer one without | `acceptedAs` names the older version, its author and its time | N/A |
| The account is gone | Of the person who asked; of the person who approved | That id is null, all else stays | N/A |
| Another member | Neither the owner of the organization nor the one who asked | Reads both | N/A |
| Another organization | One of its drafts by id; the list | Nothing of it is told | 404 as for an unknown id; an empty list |
| A stored digest | It is the newest row, and `limit` is 1 | The newest draft of a known kind | 404 by id |
| A malformed id | `not-a-uuid` | N/A | 400, naming `id` |
| Nobody signed in | Each of the four operations, on drafts that exist | Nothing of them is told | 401, `UNAUTHENTICATED` |
| No AI | Switched off, on a server without a provider | Both reads work | N/A |

</frozen-after-approval>

## Code Map

- `src/modules/ai/database/ai-draft.repository.ts` -- `insert` only. It gets both reads.
- `src/modules/ai/domain/ai-draft.types.ts` -- `IncidentUpdateDraft` (13), `PostmortemDraft` (28), `NewAiDraft` (39), whose `kind` can use the new list of kinds.
- `src/modules/ai/dtos/incident-update-draft.*`, `src/modules/ai/dtos/postmortem-draft.*` -- the content's schema, presenter, SDL type and words, used as they are. Both contents carry the draft's `id`.
- `src/modules/incident/dtos/incident.response.dto.ts`, `incident.present.ts`, `incident.graphql-schema.ts` -- the pattern for `X` in a list and `XDetail` alone.
- `src/modules/incident/queries/list-incidents/`, `src/modules/incident/queries/get-postmortem/` -- the slices to follow. `src/modules/ai/commands/draft-postmortem/draft-postmortem.schema.ts`: words that both surfaces share. `src/modules/monitoring/queries/list-monitors/list-monitors.handler.ts` (23): why an unknown parent is an empty list.
- `src/shared/validation/typebox-guard.ts` -- `assertMatchesSchema` for the filter, `assertUuid` for the id. A property that is `undefined` counts as left out, and one that is null is refused, so the handler turns null into undefined first. It sets no default either: the 50 is the handler's, once for both surfaces.
- `src/modules/incident/domain/incident.errors.ts` (18) -- the words of the 404. Modules never import each other, so the `ai` module throws its own `NotFoundException`.
- `src/shared/testing/` -- `insertAiDraft` (`ai.ts`: it writes `{}` as content unless told otherwise, and keeps only milliseconds of a time), `switchAi`, `postmortemContent`, `declareIncident`, `transitionIncident`, `signUpWithOrg`, `addMember`, `rowsOf`, `gql`, and `draftSuite` with its fake provider.
- `src/modules/incident/postmortem.integration.test.ts` (114, `newMember`; 287, `emitted`) and `src/modules/ai/ai-settings.integration.test.ts` (194, `activate`; 208, `secondMember`) -- lines that this story's suite needs as well, so they move to `src/shared/testing/` (story rule 9).
- Tests whose statements change on purpose, and no others: `src/shared/api/graphql-id-queries.integration.test.ts` (41), `src/shared/db/foreign-table-allowlist.spec.ts` (70). The two suites above only get their helpers from another place, and assert what they did.
- Do not change: `src/modules/incident/` but for `postmortem.integration.test.ts`, `src/server/`, `src/shared/events/`, `docs/genesis/`, `src/shared/api/contract/`.

## Tasks & Acceptance

**Execution:**
- [x] `src/modules/ai/domain/ai-draft.types.ts` -- the known kinds as one list, which the filter, the SDL's enum and the SQL all use; a stored draft without and with its content; what it became.
- [x] `src/modules/ai/database/ai-draft.repository.ts` -- the list and one draft, one statement each. Only the second selects `content`.
- [x] `src/modules/ai/dtos/ai-draft.*` (new) -- both shapes, the words, the SDL types, one presenter for each shape.
- [x] `src/modules/ai/queries/list-ai-drafts/`, `src/modules/ai/queries/get-ai-draft/` (new) -- schema, SDL, handler, resolver and route each.
- [x] `src/shared/testing/tenant.ts` -- `joinOrganization`: `addMember`, and then the owner's organization is the invitee's active one. `src/shared/testing/events.ts` -- `emitted`, which sees every event of any type. The two suites named above use them instead of their own lines.
- [x] `src/modules/ai/read-ai-drafts.integration.test.ts` (new) -- every row of the matrix over both surfaces, and the criteria below.
- [x] `src/shared/api/graphql-id-queries.integration.test.ts` -- an entry for `aiDraft` and one for `aiDrafts`, whose filter takes an incident's id. `src/shared/db/foreign-table-allowlist.spec.ts` -- `postmortems` for `ai`, and the comment above says that the reads look up what a draft became.
- [x] `README.md` (167) -- the `ai` module also reads its drafts again. `AGENTS.md`, known pitfalls -- the first of the Design Notes, in two sentences.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- the entry for story 7.9 (524) is resolved; the one on `urn:uuid:` (20) names the new reads; the one on older versions of a postmortem (516) says that `acceptedAs` can name one; a new one for story 7.12 says what the reads need for a digest: its kind in the list of kinds, its content as a field of its own, and new words for `incidentId` and `requestedByUserId`, which a digest may leave null.

**Acceptance Criteria:**
- Given a draft of each kind, asked for through the operations of stories 7.4 and 7.7 with the fake provider, when it is read again over both surfaces, then its content is what that request was answered, field by field.
- Given any test about `acceptedAs`, when its rows are set up, then the person who asked, the one who approved and the one who reads are three people, the draft and its acceptance have different times, and beside the row that is right stands one that would give another answer.
- Given a list that the repository read, when one of its rows is looked at, then it has no content.
- Given Swagger's document and the GraphQL schema, when they are read, then each text is the one above, word for word, and each answer has exactly the fields named above, required or nullable alike on both surfaces.
- Given every read of the matrix, when it was answered, then the organization's incidents, timeline, drafts, postmortems and settings are as before, no event of any type was emitted, no AI call was counted, and a provider that is there was not asked.
- Given each promise above, when it is broken on purpose, then its test fails, and the Implementation Notes record it. At least: the oldest first; equal times without `id`, or falling; 49 or 51; 0 or 101 taken on one surface; `limit`, `kind` or `incidentId` lost on one surface; the two joined by "or"; `limit` applied before the filters; null refused, or taken as a value, for `limit` as "no limit"; another organization's draft by id and in the list; `acceptedAs` always null, with the one who asked, with the draft's time, with the newest version, with another entry, gone with the account, or missing for a move; an unused draft missing from the list; the content read for the list; the content under the wrong kind; each field and each text missing on each surface; an untold field told; a stored content judged by today's limits; a digest shown, counted by `limit`, or breaking the list; no session needed, on each of the four operations; a provider or the switch needed; a row written, a call counted or an event emitted.

## Implementation Notes

The plan was checked by Claude Sonnet 5.6 at high effort before its approval: 11 remarks, and each changed the plan. The owner approved it with all its words on 2026-12-30. The most important remarks: the plan said that a stored content is not judged at all, while three of its fields still are (Design Notes); and `limit: null` needs a test with more than 50 drafts, or "no limit" looks like 50.

Claude Sonnet 5.6 then built the story at high effort. Its production code was read line by line and stayed, but for two small things: the list's handler, which now sets the 50 in one place, and after the reviews the type of `approvedAt`.

A second reading of the rules, written before the code was read, was compared with the finished code on random drafts, filters, ids and callers: 3,464 answers over both surfaces. No difference.

Measured on the finished code, two runs of three requests each, the highest of all: one GraphQL request takes 30 whole lists of 100 accepted drafts, 1.1 MB, in 0.2 s and with 14 MB of memory, and is refused with 31. With one field each it takes about 80 lists, 0.4 MB. It can open one draft about 55 times, which is 1.1 MB for a draft of 32 KB, about the longest that the AI can write.

Breaks tried on 2026-12-30, one at a time, in copies without `.env`: 188, each on the finished code. Each makes its test fail, while a control test still passes. The first errors were read: they are about the promise, not about a server that does not start.

- Order and number: the oldest first; equal times without `id`, by falling `id`, or by kind first; 49, 51 or 100 without a limit; 0, 101 or 1.5 taken, 100 refused; one draft more than asked for; the handler without its check; REST without the schema that makes a number of `limit`.
- The filters: each of the three lost on each surface; the two joined by "or"; another kind than the one asked for; `limit` applied before the filters; each null refused, or taken as a value, for `limit` as "no limit"; `filter: null` as an error; a 404, or other drafts, for an unknown incident.
- Whose drafts: no row security; a query string that names another organization; for each of the four operations no refusal without a session, once as an error and once as if there were nothing; only the owner of the organization may read; only the person who asked may read; an unknown draft as another error or with other words; a malformed id taken.
- `acceptedAs`: always null; with the person who asked, the draft's time or the draft's id; the id, the person and the time each of the newest version, of the newest entry and of the incident's first entry; gone with the account; missing for a move, for a posted entry, for every entry and for a postmortem; told by any accepted draft of the incident; a used or an unused draft missing from the list; a draft gone with the account of the person who asked; times in another form.
- The content: read for the list, or needed for it; in the wrong field, or in both; the other field left out instead of null; a stored content judged by today's limits.
- A digest: shown, in the list alone, by id alone, or counted by `limit`.
- What is told: each field missing on each surface; each of the seven untold columns told on each surface; `incidentId` never null; each text missing on each surface, and each text changed.
- A read that needs a provider or the switch, writes a row, counts a call, emits an event or asks the AI, for the list and for one draft.

Checks on the finished code, 2026-12-30, on the branch's own database: `check`; 1,007 unit tests, with and without `.env`; 1,332 integration tests in 85 files; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. Nothing failed on the way.

## Spec Change Log

## Review Triage Log

Pass 1, 2026-12-30: blind hunter, edge cases and verification gaps, each by Claude Sonnet 5.6 at high effort. As the workflow asks, they were not shown `docs/bmad`, but for the plan, which the edge-case reviewer reads last.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | blind | A union inside a stored content, such as `rootCause`, is still judged by today's limits, so REST answers 500 where GraphQL shows the draft. The comment and the line in `AGENTS.md` do not say so exactly | low | True, measured before the approval, and in the Design Notes. Each text is checked before it is stored, so there is no such draft. | patch: both sentences name it. The behaviour stays as approved |
| 2 | blind | An id as `urn:uuid:…` answers 500, by `id` and as `incidentId` | low | True, as on every operation. The plan names it, and `deferred-work.md` lists the new reads for Epic 8. | reject |
| 3 | blind | The type of a row says that `approvedAt` is never null | low | True: it is null for a draft that nobody has accepted. Nothing used it there. | patch: the type, and the one place that builds `acceptedAs` |
| 4 | blind | `acceptedAs` would mix two rows, if an entry and a postmortem named the same draft | false | Both ways to accept a draft check its kind first (`src/modules/incident/domain/ai-draft.ts:64`), so no draft is named by both. | reject |
| 5 | blind | A draft older than the 100 newest cannot be reached through the list | low | True. The epic asks for this limit, and the owner approved it. Such a draft is found through its incident. | reject, with an entry in `deferred-work.md` for the pagination policy of Epic 8 |
| 6 | blind | No operation shows the approved text, once a postmortem has a newer version | low | True, and decided by the owner on 2026-12-29. `deferred-work.md` has it for Epic 8. | reject |
| 7 | blind | The plan, the status and `deferred-work.md` are not part of the change | false | They are. The reviewer was not shown them. | reject |
| 8 | blind | REST ignores a misspelled filter and answers with every draft | low | True, as in every list, and the plan names it. | reject. The test of #14 now sends an unknown parameter |
| 9 | blind | `incidentId` may be null, and nothing says when | low | True: it never is for the two kinds of today. The words are approved, and story 7.12, which brings the first kind without an incident, writes new ones (`deferred-work.md`). | patch: a comment in the code says why |
| 10 | blind | The default of 50 is a bare number in the handler | low | It stands there once. One test holds the number, and two hold its text. | reject |
| 11 | edge | The same as #2 | low | As #2. | reject |
| 12 | edge | The same as #1 | low | As #1. | patch, with #1 |
| 13 | edge | `deferred-work.md` is unchanged, although its task is ticked | false | As #7. | reject |
| 14 | own check | No test notices a route in which the caller's query string wins over the session's organization | medium | Tried in a copy: with `{ orgId: context.orgId, ...req.query }` the list answered `?orgId=` with another organization's draft, and every test passed. The code has the right order. | patch: a test and a break. `deferred-work.md` has an entry for the other routes, which all have the right order too |

The verification-gap reviewer found nothing.

Pass 2, 2026-12-30: the blind hunter read the repair of #1, #3, #9 and #14, and found nothing.

## Design Notes

- **A read is no stricter than the request that wrote the draft.** `Type.Union([content, Type.Null()])`, the form used elsewhere for "or null", makes REST's serializer check a stored content against the whole shape, limits included, and answer 500 where it does not fit: tried on 2026-12-30 with a summary of 4,001 characters and with 51 lines, while GraphQL shows both. So the two fields are declared as `Type.Unsafe<… | null>({ ...schema, type: ['object', 'null'], description })`, which checks what the answers of stories 7.4 and 7.7 check, and no more. That is not nothing: `rootCause`, `suggestedImpact` and a line's `incidentUpdateId` are unions inside those schemas, so REST still answers 500 for a root cause of 4,001 characters. The application stores none, because each text is checked before it is stored. A later story that narrows a limit or adds a required field has to think of the drafts that are there.
- **What a draft became**, in both statements. One statement for each read needs no isolation level. Each key is unique, so a draft stays one row. Plain columns, not `json_build_object`: a time inside that comes out as Postgres writes it, and not like the other times of our answers. Tried with 5,000 drafts, 21,000 entries and 1,200 postmortems: 50 drafts in 10 to 17 ms.

  ```sql
  coalesce(u.id, p.id), coalesce(u.created_by_user_id, p.created_by_user_id), coalesce(u.created_at, p.created_at)
  from ai_drafts d
  left join incident_updates u on u.ai_draft_id = d.id
  left join postmortems p on p.ai_draft_id = d.id
  where d.kind in (<the known kinds>)
  ```

- **`limit` over REST** needs Fastify's own validator, which turns the text of a query string into a number. `strictValidatorCompiler` converts nothing and would refuse `limit=10`.
- **Why `limit` stands in the filter:** the parity contract reads only the fields of an input type if there is one, so an argument beside `filter` would fail it.
- **The order in a test.** The database keeps microseconds and an answer shows milliseconds, so two drafts can read as the same time and still not stand in the order of their ids. A test of equal times gives them one explicit `created_at` and explicit ids, and stores them in falling order of `id`, so that an order without `id` shows.

## Verification

**Commands:**
- `pnpm run check`, `pnpm run test` with and without `.env`, `pnpm run test:integration`, `pnpm run test:e2e`, `pnpm run auth:schema:check`, `pnpm run test:compose` -- expected: all pass, on a database of the branch's own.
