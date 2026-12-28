---
title: 'Story 7.5: Suggest the impact and the affected services'
type: 'feature'
created: '2026-12-28'
status: 'done'
baseline_commit: 'cb4150099f5bd13d31e10d3845f8800d286535aa'
route: 'dispatch'
review_loop_iteration: 1
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** During an incident, a member easily forgets to raise its impact or to add a service that fails too. The draft of story 7.4 does not help with that: the AI sees only the services that are already set.

**Approach:** The same request and the same single AI call also return a suggested impact and suggested services, each with a reason. For that, the AI also sees the organization's other live services. WatchDog checks every suggestion and applies none. The member follows one with the ordinary edit of the incident.

## Boundaries & Constraints

**Always:**
- **What stays.** The operation, its request, the order of the steps, the row, the event and every refusal are story 7.4's. The answer and the stored `content` gain `suggestedImpact` and `suggestedServices`, in AI.md 3.1's shape and place, over REST and GraphQL.
- **What is sent in addition** is this and nothing else (AI.md 3.1). `otherServices` comes after `affectedServices`:

  | AI.md 3.1, for an update | In the user message |
  |---|---|
  | The organization's other live services to choose from: name, current status, and whether the public page shows it | `otherServices`: `ref`, `name`, `status`, `shownOnPublicPage` |
  | For each monitor of those services: type, state, consecutive failures and last error code | each service's `monitors`: `type`, `state`, `consecutiveFailures`, `lastErrorCode` |

- **`ref` is no stored id.** It is `s1`, `s2` and so on, in the order sent, and WatchDog turns it back into the service's id. Only `otherServices` have one, so nothing else can be suggested.
- **Never sent:** an archived service that the incident does not affect, a service of another organization, an id, and what story 7.4 lists.
- **It still always fits** in 40,000 bytes, measured after the cleaning. The services are one list: first those the incident affects, in 7.4's order; then the others with a `failing` monitor; then the rest. The others are ordered by status, the worst first, then by name and id. Each service is followed by its monitors, the worst first.
  1. The affected ones and those with a failing monitor get up to 15,000 bytes.
  2. The timeline gets its room, the newest entries first.
  3. The list goes on where it stopped, in what is left.

  What does not fit is left out from the end of the list. So if not even all services with a failing monitor fit, the last of them are left out, and counted like the others.
- **A caveat says how many** were left out: entries, affected services, other services, monitors, in this order. The monitors of all services are counted together.
- **WatchDog checks each suggestion** and drops the ones it cannot use, without a word. What the answer leaves out counts as none. The draft stays, because it is paid for and the message is what makes it usable.
  - An impact needs a known value and a reason. The impact that the incident had when it was read is no suggestion: `null` (the owner, 2026-12-28).
  - A service needs a `ref` that was sent, a known confidence and a reason. The same service twice counts once: the first usable one.
  - The AI's order stays. A reason is made storable as the message is, and one that is then blank is none. The AI is asked for at most 20 services (the owner, 2026-12-28), so that a wide outage does not make the answer too long for the call. WatchDog itself cuts neither the list nor a reason: the 8,000 output tokens bound both.
- **Nothing is applied.** Only the ordinary edit (`PATCH /api/v1/incidents/:id`, `updateIncident`) changes the incident.
- **A hidden service that is named** gets story 7.4's caveat, now for every service of the organization that the public page does not show: affected or not (AI.md 3.1), archived or not, sent or not. A name that the page shows on any live service is no secret. Nor does a name count where it stands only inside a longer name that the page shows, such as "API" in "Public API". The other way round it does: "Checkout database" is found although the page shows "Checkout".

**The words**, approved by the owner on 2026-12-28, "and at most 20" after the first review. The system message changes in five places; the rest stays as it is:

1. The first paragraph gets one more sentence at its end: `For that person you also suggest what the incident may still lack: another impact, and more affected services.`
2. The shape becomes:
   ```text
   {"message": string, "caveats": string[], "suggestedImpact": {"value": "none" | "minor" | "major" | "critical", "rationale": string} | null, "suggestedServices": [{"ref": string, "confidence": "low" | "medium" | "high", "rationale": string}]}
   ```
3. Before the line `- Do not name a service whose …`, which so stays the last word, comes: `- Say nothing about the services in "otherServices", unless the title, the timeline or "note" does.`
4. After the paragraph about `"caveats"` come three paragraphs:
   ```text
   "suggestedImpact" is the impact that the data points to, if it is not the incident's own: none (customers notice nothing), minor (something is slower or worse than usual), major (a part does not work) or critical (most or all of it does not work). null if the incident's own impact fits, or if the data does not say.

   "suggestedServices" are the services of "otherServices" that the incident probably affects too, the most likely first and at most 20, each with its "ref" and how sure you are. Suggest one only if the data gives a reason, such as a failing monitor, or a title, a timeline or a note that speaks of it. An empty list if there is none.

   Each "rationale" is one short sentence for the person, never for customers, in the same language as the message. It says what in the data points to the suggestion, and calls a service by its "name", never by its "ref". The person has not decided on your suggestions yet: write "message" as if there were none, and do not repeat them in "caveats".
   ```
5. After the sentence about `"timeline"` comes: `"affectedServices" are the services set as affected so far, and "otherServices" the company's other ones.`

What a member reads:

| Where | Text |
|---|---|
| The operation, in Swagger and in the GraphQL schema | Drafts the next update of an incident, for customers, and suggests an impact and affected services that are not set yet. The draft is stored, nothing is posted and the incident does not change: a person checks the text, changes it where needed and posts it, and follows a suggestion by editing the incident. The AI writes it while the request waits, which can take up to a minute. The AI settings say which texts are sent to it. |
| `suggestedImpact` | An impact that may fit better than the incident's own. Null when there is none to suggest. |
| its `value` | The suggested impact. |
| `suggestedServices` | Services that the incident may affect too and that are not set yet, the most likely first. |
| their `serviceId` | The id of the suggested service. |
| their `confidence` | How sure the AI is. |
| `rationale`, of both | Why the AI suggests it. Written for members, not for customers. |
| Caveat | 12 other services did not fit into the request to the AI and were left out, so none of them could be suggested. |
| For one | 1 other service did not fit into the request to the AI and was left out, so it could not be suggested. |

**Never:**
- No second AI call, no new operation, field of the request, table, migration, event or setting.
- No suggestion is applied, logged or turned into a caveat. No suggested impact per service: AI.md has none.
- No `aiDraftId` and no change to the `incident` module: 7.6.
- No change to `docs/genesis/`, `AI_DATA_NOTICE`, the gate, the provider port, the Azure adapter, `AI_MUTATIONS` or the list of tables `ai` may read.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Suggestions | An incident at `major`; the AI answers `critical`, and two services with their `ref` | Both in the answer and in the row, the services with their ids; one AI call; the incident is unchanged | N/A |
| Nothing to suggest | The AI answers `null` and `[]`, or leaves both out | `null` and `[]` | N/A |
| The impact it has | `major` for an incident at `major` | `null` | N/A |
| An unusable suggestion | An unknown impact or confidence; a reason that is missing, blank or no text; no `ref`; something that is no object or no list | Dropped; the other suggestions and the draft stay | N/A |
| Not one of those sent | A made-up `ref`, one that did not fit, an affected service by its name or id | Dropped | N/A |
| Twice | The same `ref` twice | Once, the first usable one | N/A |
| A hidden service is named | "LEDGER"; "Ledger" is private and not affected, archived and affected, archived and not affected, or did not fit | The caveat with the name as stored | N/A |
| The page shows that name | A private "API", and a public "api" or, in the message, the public "Public API" | No caveat; one for "API" where it also stands alone | N/A |
| Too many services | More than fit | Those at the end of the list are left out, with a caveat | N/A |
| A long timeline as well | 20 entries of 4,000 characters, 40 other services with a failing monitor and 400 without | All 40 are sent; the oldest entries are left out, and so are the healthy services that no longer fit, each with a caveat | N/A |
| A suggestion is followed | The member edits the incident, then asks for another draft | The service is under `affectedServices` and can no longer be suggested | N/A |

</frozen-after-approval>

## Code Map

- `src/modules/ai/commands/draft-incident-update/draft-incident-update.prompt.ts` -- `SYSTEM_MESSAGE`, `SERVICES_BYTES`, `thatFit`, `itemBytes`, `sentService`, `fitServices`, `leftOutCaveats`, `sourcesOf`, `buildIncidentUpdatePrompt`. The sizes add up, because the cleaning treats each text of the JSON by itself; keep that.
- `src/modules/ai/commands/draft-incident-update/draft-incident-update.answer.ts` -- `parse` (what it throws is a 503), `storable`, `hiddenServiceCaveats`.
- `src/modules/ai/commands/draft-incident-update/draft-incident-update.handler.ts` -- puts the draft together; stores `null` and `[]` today.
- `src/modules/ai/commands/draft-incident-update/draft-incident-update.schema.ts` -- `DRAFT_INCIDENT_UPDATE_WORDS.operation`, used by both surfaces.
- `src/modules/ai/domain/incident-context.types.ts` and `src/modules/ai/database/incident-context.repository.ts` -- read only the affected services today. `visibleService` decides what the page shows; `public-rule-copies.spec.ts` fails on a copy.
- `src/modules/ai/domain/ai-draft.types.ts` -- `IncidentUpdateDraft` already has both fields.
- `src/modules/ai/dtos/incident-update-draft.{response.dto,graphql-schema,present}.ts` -- the answer. The words stand once, in `INCIDENT_UPDATE_DRAFT_WORDS`. `IncidentImpact` is already an SDL enum (`src/shared/domain/status-ladders.graphql-schema.ts`).
- `src/shared/validation/typebox-guard.ts` -- `validatorFor(schema)` answers whether a value fits, without throwing.
- `src/ai-check.ts` -- its own copy of the shape, which the real model answered in story 7.1. Do not touch or start it.
- Tests that state today's behaviour and change on purpose:
  - `src/modules/ai/draft-incident-update.integration.test.ts`: `scene()` and its `MARKER-OTHER-SERVICE` (lines 411, 636), the ignored impact (601, 667), `SYSTEM`, `OPERATION`, `ANSWER_WORDS`, `MUTATION`, `bulkIncident`;
  - `draft-incident-update.prompt.spec.ts`: `SYSTEM`, the fields sent, the 15,000 bytes (312, 313); `draft-incident-update.answer.spec.ts`: line 14;
  - `src/shared/api/graphql-mutations.integration.test.ts`: the fields asked for (369).

## Tasks & Acceptance

**Execution:**
- [x] `src/modules/ai/domain/ai-draft.types.ts` -- the confidences as a constant, from which the type, the check, the DTO and the SDL enum come.
- [x] `src/modules/ai/domain/incident-context.types.ts` -- `otherServices`, and the names of the archived services that the incident does not affect, in a field of their own that says they are never sent.
- [x] `src/modules/ai/database/incident-context.repository.ts` -- one read of the organization's services and one of the monitors of those that can be sent, in the same snapshot. Group the monitors by service once, because the list is now the whole organization's.
- [x] `draft-incident-update.prompt.ts` -- the words, `otherServices` with `ref`, the one list filled in two goes, the caveats, the sources of what is sent, and the ids behind the `ref`s that were sent.
- [x] `draft-incident-update.answer.ts` -- the suggestions in the shape and in `parse`; what is kept of them; hidden names over all services.
- [x] `draft-incident-update.handler.ts`, `draft-incident-update.schema.ts` -- the stored draft; the words of the operation.
- [x] `src/modules/ai/dtos/incident-update-draft.{response.dto,graphql-schema,present}.ts` -- both fields, with their words on both surfaces. In the SDL: the types `SuggestedImpact` and `SuggestedService`, and the enum `SuggestionConfidence`.
- [x] `src/shared/db/foreign-table-allowlist.spec.ts` -- the comment on `ai` names the other services; the list stays.
- [x] The tests named above, and new ones for every row of the matrix and the criteria below: unit for the prompt and the answer, integration over REST and GraphQL.

**Acceptance Criteria:**
- Given services of the organization in every state, one of another organization and an archived one that the incident does not affect, when a draft is asked for, then the fake provider received exactly the keys above for every live service, and neither of the last two, no id, no monitor's name or target and no error text.
- Given an answer that suggests every `ref` of the request, the affected services by name and id, and `ref`s that were not sent, when the draft is stored, then its services are exactly the organization's other live services that were sent, each once.
- Given a stored draft with suggestions, when the incident, its services, its timeline and the owed emails are read, then nothing changed and no `incident.*` event was emitted; and when the member then edits the incident as suggested, then it changes.
- Given the longest texts a member can store and type, 1,000 affected and 1,000 other services with failing monitors, when the prompt is built, then the gate accepts it, and each caveat's number plus what was sent is the whole.
- Given a request that leaves services out, when its sources are read, then they name each service, monitor and check that was sent, and none that was left out.
- Given each promise above, when it is broken on purpose, then its test fails, and the Implementation Notes record it.

## Implementation Notes

Built by GLM-5.3 at high effort through OpenCode, in 22 minutes. Read in full, then the prompt and the answer were made shorter: one list with one kind of item, the ref on the item itself, and one check for both kinds of suggestion.

Decisions the plan left open:

- An affected service has no `ref` key at all, not one that is `null`.
- "Failing" is the state `failing` only. A service whose monitors are `degraded`, or that nothing checks, stands with the rest, where its status orders it.
- Names are ordered by code unit, as in 7.4, so that every server leaves out the same services.
- Public names are taken out of the message, one after the other, before a hidden name is looked for. So with a public "API API", the first "API" of "API, API API" stands alone and counts.

A second reading of the rules, written before the code was read, was compared with it on random data: 360 incidents without a difference, and 20,000 messages with three, all of the kind just named, where the code is right.

Breaks tried on 2026-12-28, one at a time, in copies without `.env`: 139, each on the finished code, and each makes its test fail. Those that need a database used the branch's own, and a broken migration one of its own.

- What is sent: a `ref` on an affected service, a stored id as `ref` or beside it, refs from 0, none; the other services missing, before the affected ones, or among them too; an archived one that is not affected, or its name; another organization's; the monitors of the affected services only, or none of an archived one; a monitor's name, its target, an error text, the first error; another incident's services; the page's rule replaced by the flag alone, or by "live".
- The order and the room: each part of each order; `degraded` or unchecked counted as failing; no share for those with a failing monitor, a share for the healthy too, two shares, 14,999 and 15,001 bytes; no second go, one that starts again, one before the timeline, one without the affected services, one with too much room; the comma, the instructions, the note or the first go not counted; measured before the cleaning.
- What is said about it: each count, each singular, a caveat for nothing, their order and words; the sources of what was left out, or without the other services or the monitors; ids behind refs that did not fit.
- The words for the AI, in each of the five places and without "at most 20", and each text a member reads, in Swagger and in the GraphQL schema.
- The suggestions: an unknown impact or confidence, a reason that is blank, missing or not storable, an impact in a list, something that is no list; the draft refused for any of them; the incident's own impact kept, or "none" taken for no suggestion; a `ref` that was not sent, an id; the same service twice, or its last mention; another order; extra keys.
- Hidden names: only among the affected services, only among those sent, without the archived ones; a public name reported, or one inside a longer public name; a name missed that begins like a public one, or that also stands alone; the case, the letters' other forms, invisible characters, parts of words, names of symbols only, words that meet where a public name was taken out; the caveat twice, or after the others.
- What is kept: nothing stored; an impact or a service applied to the incident; a service that was followed and is set offered again; a second call; a suggestion turned into a caveat; each field missing on each surface; the impact required over GraphQL.

The breaks found four weak tests: the order of affected services of which one fails, names with capital letters, an impact in a list, and monitors that differ only in their id. Reading the tests before them found eight more: the four impacts, reasons with NUL or half a pair, extra keys, a public name twice in a row, the exact edge of the 15,000 bytes, a degraded service among the others, the ids behind the refs, and a service that another incident affects. All have a test now.

Checks on the finished code, 2026-12-28, on the branch's own database: `check`; 936 unit tests, with and without `.env`, and none reached the AI provider; 1,089 integration tests; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. One failure: with four jobs running at once, the timing test of 7.3's cleaning ("takes a text four times as long under eight times as long") measured 317 ms instead of at most 289. It passed three times alone and twice in the whole run, and this story does not touch that code.

## Spec Change Log

- 2026-12-28, review pass 1, finding 2 (intent gap). The approved words asked the AI for every service that the incident probably affects, and the plan relied on the 8,000 output tokens to bound them. In an outage of about 100 services the answer would outlast the 45 seconds of a call, and the paid draft would be lost, against "The draft stays". The owner chose "at most 20" for the words. KEEP all the rest: the one list filled in two goes, the refs, the checks on the answer, and that WatchDog itself cuts nothing. The code was not derived again, because only this one sentence changed.

## Review Triage Log

Pass 1, 2026-12-28, at high effort: edge cases by Kimi K3.1 Pro through OpenCode. Then OpenCode's 5-hour limit was reached, and the owner chose Claude Sonnet 5.6 for the blind hunter and the verification gaps.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | edge | The impact or the services change while the AI writes, so a stored suggestion can be out of date | low | True for the up to 45 seconds of a call, and named in the Design Notes. A suggestion applies nothing, and the member decides. | reject |
| 2 | blind | A wide outage can lose the whole draft: the AI is asked for every service, without a maximum | medium | Real by estimate, not tried with a model: see "At most 20" in the Design Notes. The approved intent had missed it. | intent_gap: the owner chose "at most 20"; see the Spec Change Log |
| 3 | blind | Services with a failing monitor are left out while timeline entries stay, although the story says that they stay | low | True where more than 77 fail at once beside a long timeline, and approved so: no plan keeps any number of them in 40,000 bytes. Of 300 failing ones, 124 are sent beside 20 entries of 500 characters. With at most 20 suggestions, those beyond 77 hardly matter. | reject |
| 4 | blind | The test that follows a suggestion sends only a part of the list, and so removes two services | low | True. It showed a wrong use as a success. | patch: it sends the whole list |
| 5 | blind | Nothing tells a person that the edit replaces the whole list of services | medium | True, and older than this story: `replaceAffectedServices` deletes what the list leaves out, and neither Swagger nor the SDL says so. The `incident` module is outside this story. | defer: story 7.6 |
| 6 | blind | "The most likely first" is asked of the AI and not ensured by sorting | low | The AI's order stays, as approved, and each suggestion shows its confidence. | reject |
| 7 | blind | A reason can name a `ref`, which the member cannot look up | low | The words forbid it, and the suggestion itself names its service. Replacing refs in a reason would damage names such as "S3". | reject |
| 8 | blind | Resolved and dismissed incidents get suggestions from today's monitors | low | The AI is given the incident's status and end. Such a request is rare, and the member decides. | reject |
| 9 | blind | The whole organization is read before the gate can refuse the call | low | The order is 7.4's, so that an unknown incident counts nothing. The read takes about 20 ms for 2,000 services. | reject |
| 10 | blind | The caveat about monitors does not say whose they were | low | Approved: they are counted together. | reject |
| 11 | blind | The end of the test of #4 proves little: it passes with no suggestion at all, and `s2` can be another service by then | medium | True. | patch, with #4: the exact services, refs and suggestions |
| 12 | blind | `sprint-status.yaml` and the story's spec are not updated | false | They are. The reviewer was not shown `docs/bmad`, as the workflow asks. | reject |
| 13 | gaps | As #3, and the caveat does not say that failing ones were among them | low | As #3. | reject |
| 14 | gaps | Without the mark between two parts, the words around a public name could join into a hidden one. Noted by the reviewer, not filed | low | No test noticed it. | patch: a line in the test |

Pass 2, the same day: the loopback changed one sentence of the words, and the patches only tests. Read again without a new reviewer. What each change protects was broken once more, and its test failed.

## Design Notes

**The words were compared line by line** on 2026-12-28. The table of what is sent with AI.md 3.1: `ref` is the only field that is not on its list. It is the id "that was given", which AI.md's rule on answers needs, and it holds nothing stored. `AI_DATA_NOTICE` names everything that is new: "service names, states … and whether the public page shows them", "monitor types and states, check counts and error codes". It does not limit them to affected services, so it needs no change.

**The room.** The system message grows from 2,095 to 3,612 bytes. With the longest title and note, and 15,000 bytes of services, 7,880 bytes stay for the timeline in the worst case (control characters). With title, note and entry in letters of one to three bytes, which covers the scripts in daily use, the newest entry of 4,000 characters still fits; of 4,000 emoji it does not, as in 7.4. The 15,000 bytes hold 77 services with one failing monitor each (names of 12 letters, the code `connection_refused`). A usual incident leaves room for about 180 services with a healthy monitor, or 320 without one.

**At most 20.** By estimate, one suggestion in English takes about 35 tokens. The real call of story 7.1 wrote 87 tokens a second, and a call may take 45 seconds, so about 100 suggestions would not come through, and the draft would be lost with them. 20 take about 8 seconds.

**Those that stay.** The story says that the affected services and those with failing monitors stay. That holds without exception up to 15,000 bytes, and beyond them for as many as fit beside the timeline. More than that cannot be promised in 40,000 bytes, and customers' own updates would be the price.

**Why two goes.** With the timeline before all other services, a long one would push out those with a failing monitor, which the story wants to stay. With all services before the timeline, a large organization's healthy services would push out what customers were told. The affected services that did not fit into the 15,000 now get the free room too.

**The read** of 2,000 services with 3,800 monitors takes about 20 ms (measured with 384,000 checks), so it has no limit of its own.

**Names inside longer names.** Story 7.4 looked at the few services of one incident. With every service of the organization, a private "API" would be reported each time a message names the public "Public API", and people would stop reading the caveat. So an occurrence that lies inside an occurrence of a longer visible name is left out, and only that one.

**A suggestion is judged by the snapshot** the prompt was written from, as `status` is. A service that a member adds or archives while the AI writes can therefore still be suggested. That is a matter of seconds, and the member decides anyway.

## Verification

**Commands:**
- `pnpm run check` and `pnpm run test`, the second also with `.env` moved aside -- expected: pass
- `pnpm run test:integration` and `pnpm run auth:schema:check` on the branch's own database -- expected: pass
- `pnpm run test:e2e` and `pnpm run test:compose` -- expected: pass

**Deliberate breaks** (story rule 11), each in a copy of the project: an archived service that is not affected sent; a stored id sent, or a `ref` on an affected service; a monitor's name, target or error text sent; the others in another order, or not after the affected ones; no share for those with a failing monitor, or one for the healthy too; the second go missing, or before the timeline; each caveat's count and singular; the sources of what was left out; the size measured before the cleaning; an unknown value, confidence or `ref` kept; a blank or missing reason kept, or one with a NUL character; the whole draft refused for one bad suggestion; the same service twice, or the last one kept; the incident's own impact stored; the affected service suggested; the incident changed; a hidden name looked for only among the affected services, only among those sent, or not among archived ones; a visible name reported, or one inside a longer visible name, or a hidden name missed because it begins like a visible one; a field on one surface only; each word.
