---
title: 'Epic 6 close-out PR 6 — GraphQL refuses a malformed request as REST does'
type: 'bugfix'
created: '2026-12-23'
status: 'done'
baseline_commit: '7ab52d60139ecbfedf8968f59b4b632afa25e891'
route: 'dispatch'
review_loop_iteration: 2
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** GraphQL answers a caller's malformed request with a masked 500 and logs it at `error` with a stack. REST answers the same mistakes with a 4xx at `info`. So a caller is told the server broke, and anyone can write error-level log lines without signing in. Separately, a signed-in `HEAD /graphql` runs mutations: mercurius refuses them only for `GET`, and Fastify serves `HEAD` from the same route. Source: deferred-work.md, "From GH #149".

**Approach:** Fastify's own refusals of a request pass through GraphQL's error formatter by the rule REST already uses. A check that runs before mercurius refuses the requests mercurius would crash on.

## Boundaries & Constraints

**Always:**
- One function decides "Fastify refused this request" for both surfaces. GraphQL applies it only to an error with no `path`, so nothing a resolver throws gets through, whatever code or status it copies.
- Every refusal below answers `{"data":null,"errors":[{"message":…}]}` and is logged once, at `info`, with no stack and none of the caller's input.
- An internal fault is still a masked 500 with a correlation id, logged at `error`.
- The anonymous limit still runs first, so a refused request counts against it.
- WebSocket upgrades to `/graphql` work as they do today.

**Never:**
- No rule on status alone, such as "any 4xx passes": Better Auth's errors carry a status too.
- No new dependency, and no change to what REST answers.
- No change to the WebSocket transport's answer to a malformed `subscribe`: an `error` frame, and nothing logged.

**Decided (owner, 2026-12-23): over HTTP, `/graphql` takes `POST` only.** No document promised `GET`, and no client or test uses it for a query. The WebSocket upgrade, which is also a `GET`, stays.

**Approved wording (owner, 2026-12-23)** for ARCHITECTURE 7.1, a paragraph of its own right after the one that starts "**Rules have one source":

> **Over HTTP, `/graphql` takes `POST` only** (decided 2026-12-23, owner). Any other `GET` or `HEAD` answers 405 with `Allow: POST`; the one `GET` it accepts is the WebSocket upgrade (section 5.5). mercurius refuses a mutation sent by `GET` but not one sent by `HEAD`, which Fastify serves from the same route, so a signed-in `HEAD` could run one.

**Decided after the first review (owner, 2026-12-23):**
- **A query holds at most 1,000 tokens**, whoever sends it. Until then nothing bounded its size: one anonymous 286 KB query held the api for 4 seconds while other callers waited, and deep nesting overflowed the parser's stack.
- **A client that hangs up in the middle of its request is the caller's doing**, on both surfaces: one `info` line and no stack. Nobody is left to read the answer, so only the log changes, REST's included.
- **A serialized document stays refused**, though a valid one works today and the first plan wrongly said that it crashes. JSON never passes the parser, so it would slip past the limit.

**Decided after the second review (owner, 2026-12-23):**
- **A query selects at most 300 fields**, whoever sends it, counting a fragment and its fields each time it is used. The token limit bounds what a query looks like, not what it asks for: 604 tokens held the api for 1.7 s, and 1,000 would for hours.
- **A query for the public page selects at most 60.** The whole page is 45. With 300, one caller inside the anonymous limit could keep the api busy on a page of 50 services.
- **One message on the live-update socket holds at most 16 KB.** A larger one closes the socket with 1009. That, and any other message the socket cannot read, is the caller's doing: one `info` line and no stack.

**Approved wording (owner, 2026-12-23)** for ARCHITECTURE 5.4.1, at the end of the bullet "**One page per GraphQL operation.**", in place of the text approved after the first review:

> A query is limited in size too (decided 2026-12-23, owner): at most 1,000 tokens, words and punctuation alike, and at most 300 selected fields, counting a fragment and its fields each time it is used. A query for the public page may select at most 60, since the whole page is 45. Past any of these, it answers 400. Without the first, one anonymous 559 KB query repeating a single field kept the process busy for 27 seconds, and deep nesting overflowed the parser. Without the second, 3 KB of nested fragments would take about 16 hours to validate, or ask for 930 million dates from a page of five services. Full introspection, the largest query the schema needs, is 184 tokens and 240 fields; the whole public page is 72 and 45. A long list belongs in variables, which are not counted. A query sent as JSON, which mercurius would accept as a parsed document, is refused, because it never passes the parser. The WebSocket (section 5.5) takes only a `subscribe`, which mercurius parses without these limits, so there one message holds at most 16 KB, and a larger one closes the socket.

**Approved wording (owner, 2026-12-23)** for ARCHITECTURE 5.5, where "Three bounds keep an admitted socket in check" becomes "Four bounds", as the first of the four:

> One message holds at most 16 KB. A larger one closes the socket with 1009 (section 5.4.1).

**Approved wording (owner, 2026-12-23)** for AGENTS.md, in the pitfall about the clock that steps back, for the email tests fixed in #164:

> For the same reason, a row stamped `now()` can be "not due yet" in the next transaction. A test that queues an email and then sends it moves its due time back by a minute first.

## I/O & Edge-Case Matrix

Each row is a `POST /graphql` unless it says otherwise.

| Scenario | Request | Answer |
|----------|---------|--------|
| Broken JSON body, or one with a `__proto__` key | `{"query":` | 400, Fastify's message, word for word REST's |
| Empty body sent as JSON; wrong `Content-Length` | | 400, the same |
| Media type unknown, unreadable or missing, with a body | `text/xml`, `;;;`, none | 415, the same |
| Body over the size limit | 1.1 MB | 413, the same |
| No query | `{}`, `null` or `""` as `query`, empty `application/graphql` | 400 `query is required` |
| The query is JSON | `123`, `"{}"`, `"null"`, a serialized document | 400 `query must be a GraphQL document, not JSON` |
| Exactly 1,000 tokens | 124 × `__typename @include(if:true)`, 6 × `__typename`, and the braces: 130 fields | 200, as today |
| Over 1,000 tokens | one plain field more: 1,001; 20,000 open lists; a chain of 10,000 fragments | 400, the library's own words: `Syntax Error: Document contains more that 1000 tokens. Parsing aborted.` |
| 300 fields; full introspection with every option | `__typename` 300 times; `getIntrospectionQuery` | 200, as today |
| Over 300 fields | 301; pairs of fragments nested 38 levels under `__schema`; a fragment that uses itself | 400 `query may select at most 300 fields, counting a fragment each time it is used` |
| 60 fields, the public page among them; the whole page | the page's `overallStatus` 59 times | 200, as today |
| Over 60 fields, the public page among them | 61; the page asked for through a fragment; aliases multiplied through nested fragments | 400 `query may select at most 60 fields when it asks for publicStatusPage, counting a fragment each time it is used` |
| GraphQL's own refusal; a body that is not an object | syntax error, `[]`, no body at all | as today: 400 and its own message |
| A resolver throws an error copying `FST_ERR_CTP_INVALID_JSON_BODY` and status 400 | | masked 500 |
| Any `GET` that is not an upgrade | a query, a mutation, bad `variables`, nothing at all | 405 `GraphQL over HTTP takes POST only`, with `Allow: POST` |
| Any `HEAD` | a mutation from a signed-in caller | 405 with `Allow: POST` and no body; nothing is written |
| WebSocket upgrade | | 101, as today |
| The client hangs up in the middle of its body, on `/graphql` or on a REST route | | logged once at `info`, no stack |
| A message on the socket | a `subscribe` of exactly 16,384 bytes | answered as any `subscribe` from that caller is |
| A larger one | 16,385 bytes; 20,000 sent in two frames | closed with 1009; one `info` line, `{ code }` and `WebSocket closed on a message it could not read`, no stack |
| A frame that is not WebSocket | an unknown opcode | closed; the same line |

</frozen-after-approval>

## Code Map

- `src/server/plugins/error-handler.ts:84-96` -- `isRequestRefusal` (an `FST_ERR_` code with a 4xx status), private today. Move it unchanged to `src/server/error-logging.ts`, which both surfaces already import and which is not a plugin.
- `src/server/error-logging.ts` -- `logFailure` already logs a 4xx `FST_ERR_` error by its code only, because the message can quote the request. No change to it.
- `src/server/graphql-error-formatter.ts:47-55` -- the pass-through condition. `statusOf` already returns the 4xx an original carries. `isValidation`'s `MER_ERR_METHOD_NOT_ALLOWED` branch (`:117-124`) and its comments are dead code once only `POST` gets through.
- `src/server/index.ts:224-239` -- the anonymous limit's `onRequest` hook. The new `preHandler` goes right after it. Probed: a root `preHandler` runs for `POST`, `GET`, `HEAD`, `//graphql` and the upgrade, where `request.ws` is true. It does not run when Fastify could not read the body.
- `src/server/anonymous-graphql.ts` and its spec -- the style to copy: a small module outside `plugins/`, matched on `request.routeOptions?.url`, unit-tested with a fake request.
- `src/shared/exceptions/exceptions.ts` -- `ArgumentInvalidException` for the 400s. There is no 405 class.
- What mercurius does (`node_modules/mercurius`):
  - `lib/routes.js:235` answers a missing query with "Unknown query".
  - `index.js:471` falls back to `JSON.parse` when a query does not parse, then crashes validating the result.
  - `index.js:521` refuses mutations for `GET` only.
- The route schema has coerced a POST body before the hook runs, so `{"query":123}` arrives as `"123"`. A body that is not an object sets `request.validationError`: leave it to mercurius, whose 400 is pinned at `graphql-error-formatter.integration.test.ts:432`.
- The size limit is mercurius's own option: `graphql: { parseOptions: { maxTokens: 1_000 } }`, beside `errorFormatter` in `src/server/index.ts`. It answers one `GraphQLError` inside `MER_ERR_GQL_VALIDATION`, which the formatter already passes, so nothing else is needed. Measured on the real app, without the limit and then with it:
  - one field repeated 26,000 times: 4 to 7 s, then a 400 in 4 ms. `OverlappingFieldsCanBeMergedRule` compares every pair;
  - 2,000 open lists, 5,000 nested inline fragments, a chain of 8,000 fragments: each overflowed the stack, a masked 500, then a 400. So the limit must stay well under 2,000;
  - full introspection is 163 tokens, 184 with every option, every field of all 11 queries 182, and 100 affected services written inline 809.
- The WebSocket transport parses a `subscribe` without that option (`lib/subscription-connection.js:236`). It validates nothing either, so nothing is compared pairwise, and an overflow is caught and answered with an `error` frame. What it costs is parsing: one socket sending 1 MB messages made every other caller wait about 1 s, and 16 KB messages 6 to 17 ms. So the message is capped, not the document.
- A hang-up: Node fails the body stream with `aborted`, code `ECONNRESET`, and Fastify stamps it 400 (`fastify/lib/content-type-parser.js:283`). A database or mail connection that resets has the same code and no status, so the rule needs both.
- JSON and GraphQL never overlap: a document starts with a definition, and `{` before `"` or `}` is not a selection. So a query that `JSON.parse` accepts is never GraphQL.
- Tests to keep unedited: `graphql-error-formatter.integration.test.ts:350-389` (copied codes stay masked), `public-surface-bounds.integration.test.ts:614-624` (`GET` and `HEAD` are rationed). `error-logging.integration.test.ts:169-192` is the pattern for "one info line, no stack, no caller input".

- What the token limit does not bound (third pass), all measured on the real app, unauthenticated:
  - graphql's `MaxIntrospectionDepthRule` walks every path through the fragments under `__schema`: paired fragments double its time with each level, and 11 fragments that all use each other took it 1.7 s. So the count must come before validation, and a cycle must be refused, not left to the library's own rule.
  - The heaviest page query on 5, 25 and 50 services: 72, 274 and 616 ms with 300 fields; 114 ms on 50 with 60. The whole page there takes 14 to 23 ms.
- mercurius's `preValidation` hook gets the parsed document after the token limit and before validation (`index.js`, `fastifyGraphQl`). A document in its cache has passed already. An `ExceptionBase` it throws answers 400 through the formatter, with nothing added.
- `src/server/graphql-public-page-limit.ts` and its spec -- the style to copy, and the memo per fragment. There a cycle counts 0, because another rule reports it; here it must not.
- The socket: `ws` reads `options.maxPayload` at each upgrade, over all the frames of a message. mercurius registers `@fastify/websocket` with 1 MiB and offers no option, but inside our `onRoute` hook `this.websocketServer` is that server. `@fastify/websocket/index.js:126-136` puts an `error` listener on each socket, which logs at `error` with its stack, just before it calls the route's handler; mercurius adds its own later, inside that handler.
- `src/server/realtime/organization-events.integration.test.ts` -- its helpers `open`, `assertRefused` and `logged`, and `rawUpgrade`, are enough for the socket rows. Its last test closes the app.

## Tasks & Acceptance

**Execution:**
- [x] `src/server/error-logging.ts`, `src/server/plugins/error-handler.ts` -- move and export `isRequestRefusal` -- one rule for both surfaces.
- [x] `src/server/graphql-error-formatter.ts` -- pass through an error with no `path` whose original is a request refusal; remove the dead branch; update the comments -- the body-reading refusals.
- [x] `src/server/graphql-request-check.ts` -- new: refuse a `GET` or `HEAD` that is not an upgrade, a missing query, and a query that is JSON -- what mercurius would crash on.
- [x] `src/shared/exceptions/exceptions.ts` -- `MethodNotAllowedException`, 405.
- [x] `src/server/index.ts` -- the `preHandler` hook that calls the check and sets `Allow` on a 405.
- [x] `src/server/graphql-request-check.spec.ts` -- new unit spec: each refusal, plus what must pass (a normal query, another route, an upgrade, a request with a `validationError`).
- [x] `src/server/graphql-error-formatter.integration.test.ts` -- a table of the matrix's refusals, each with status, exact message and log; the copied `FST_ERR_` code; the signed-in `HEAD` mutation, checked in the database; and the `GET` mutation test's new message.
- [x] `docs/genesis/ARCHITECTURE.md` 7.1 -- the approved paragraph.
- [x] `AGENTS.md` -- one sentence in the anonymous-surface bullet: POST only over HTTP, and where the check lives.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- mark the "From GH #149" entry RESOLVED, naming the tests, and correct it: `{"query":123}` was a crash in validation, not "Unknown query".

**Execution, second pass** (the first pass stays as it is, apart from these):
- [x] `src/server/index.ts` -- the token limit, with a comment that says why it is there and what it must stay under.
- [x] `src/server/error-logging.ts` -- `isRequestRefusal` also accepts a hang-up, `ECONNRESET` with status 400. Its comment says what it reads, a code and a status that any error can copy, and that its caller must know by other means that no handler threw the error, as GraphQL does by `path`.
- [x] `src/server/error-logging.spec.ts` -- a table for `isRequestRefusal`. True: an `FST_ERR_` code with a 4xx; `ECONNRESET` with 400. False: an `FST_ERR_` code with a 500; a 4xx with no code, and with another code; `ECONNRESET` with no status -- today no test fails when the rule is loosened to any 4xx.
- [x] `src/server/graphql-error-formatter.integration.test.ts` -- the new matrix rows, each with its log line. Hang up over a real socket, on both surfaces. The signed-in `HEAD` upgrade also checks `Allow: POST`.
- [x] `src/server/graphql-request-check.spec.ts` -- add a number and `null` as `query`, and a `null` body, to the missing-query case.
- [x] `src/server/graphql-request-check.ts`, its comment -- keep the two causes apart. A missing query is mercurius's "Unknown query", a server fault. A query that is JSON is taken for a serialized document: one that is not a document crashes validation, and one that is slips past the token limit. The route schema has already turned `123` into `"123"`.
- [x] `src/server/graphql-error-formatter.ts`, its comments -- it is an error a resolver threw that always has a `path`; an unknown `operationName` has none. Re-wrap the comment on `isValidation`.
- [x] `docs/genesis/ARCHITECTURE.md` 5.4.1 -- the second approved text.
- [x] `AGENTS.md` -- take this change's sentence out of the middle of the anonymous-surface bullet, and end the bullet with: "Over HTTP, `/graphql` takes `POST` only, the WebSocket upgrade aside, and a query holds at most 1,000 tokens (`maxTokens` in `src/server/index.ts`). `src/server/graphql-request-check.ts` refuses, before mercurius, any other `GET` or `HEAD`, a missing query, and a query that is JSON, which would slip past that limit."
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- the RESOLVED note also names the token limit and the hang-up, both found by this PR's review.

**Execution, third pass** (the first two stay as they are, apart from these):
- [x] `src/server/graphql-query-size.ts` -- new: `graphqlQuerySizeRefusal(document)` returns the exception to throw, or null. It counts every selection of every definition, an unused fragment included, since validation visits those too. A fragment's count is taken once and added at each use, plus one for the use itself. A fragment that uses itself is endless; one that does not exist counts as its use alone. Over 300 is refused, and over 60 when the operation selects `publicStatusPage`, directly or through fragments. Its comment says why the count comes before validation, why a cycle is refused, and why the page has its own limit.
- [x] `src/server/index.ts` -- call it from mercurius's `preValidation` hook, added right after mercurius is registered. The comment on `maxTokens` says what that limit does not bound and points to the new file; full introspection is 184 tokens.
- [x] `src/server/index.ts` -- the `onRoute` hook also caps a message at 16,384 bytes, and the wrapped handler replaces the `error` listener `@fastify/websocket` has just added. A code starting `WS_ERR_` gives the matrix's `info` line; anything else is logged at `error` as today.
- [x] `src/server/graphql-query-size.spec.ts` -- new unit spec: both limits, at and over; the page found directly, through a fragment and through an inline fragment; a fragment used twice; an unknown fragment; two operations, each counted alone; an unused fragment over the limit; a fragment that uses itself, directly and through another; 38 levels of pairs. And from the merged SDL (`getGQL()`): every field of `PublicStatusPage` fits in 60 and introspection with every option in 300, the tests that fail if the schema outgrows a limit.
- [x] `src/server/graphql-error-formatter.integration.test.ts` -- the new matrix rows, each refusal with its one log line, and `//graphql`: a `GET` answers 405, a JSON query 400. The expected token sentence becomes a pattern that also accepts it spelled right ("more than").
- [x] `src/server/realtime/organization-events.integration.test.ts` -- the three socket rows, as new tests before the one that closes the app.
- [x] `docs/genesis/ARCHITECTURE.md` 5.4.1 -- the new approved text, in place of everything from "A document may hold at most 1,000 tokens" to the end of that bullet.
- [x] `AGENTS.md` -- the end of the anonymous-surface bullet becomes: "Over HTTP, `/graphql` takes `POST` only, the WebSocket upgrade aside. A query holds at most 1,000 tokens (`maxTokens` in `src/server/index.ts`) and selects at most 300 fields, or 60 if it asks for `publicStatusPage`, counting a fragment each time it is used (`src/server/graphql-query-size.ts`). One message on the socket holds at most 16 KB. `src/server/graphql-request-check.ts` refuses, before mercurius, any other `GET` or `HEAD`, a missing query, and a query that is JSON, which would slip past those limits."
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- the RESOLVED note also names the field limits and the message limit, with the files of their tests.

**Acceptance Criteria:**
- Given any refusal in the matrix, when the same mistake is sent to a REST route, then the status and Fastify's message are the same.
- Given the anonymous limit is used up, when a malformed request arrives, then it answers 429.
- Given the realtime suites, when they run, then every test they had passes unedited.

## Implementation Notes

- The upgrade exemption is `GET` with `request.ws` only. A `HEAD` with upgrade headers also has `request.ws` true, and `@fastify/websocket` leaves the `HEAD` route on mercurius's query handler. Covered by the unit spec and an integration test that sends one.
- Fastify's 415 message names the media type, so the three 415 rows answer `Unsupported Media Type: text/xml`, `: %s` and `: undefined`, the same on both surfaces.
- `request.ws` is declared locally in `graphql-request-check.ts`: `@fastify/websocket` is not a direct dependency.
- `pnpm run test` was run with `.env` in place: the implementing session was told not to move it.
- Second pass: the token-limit answer is GraphQL's own error, so each entry carries `locations` beside `message`, as a syntax error does. The "Always" line's `[{"message":…}]` does not show it. It was left as the library answers it.
- Orchestrator, after the second pass: 16 breaks, each in a copy of the tree, all caught by the test meant for it; the rule loosened to any 4xx is now one of them.
- Third pass: an inline fragment counts as one selection, like any other. The page's limit is looked for in every operation before the 300 limit is applied, so a query for the page is told its own limit even when one of its fragments is over 300.
- Third pass: the socket changes lean on two things `@fastify/websocket` does not promise, `this.websocketServer` in our `onRoute` hook and its `error` listener being added before the handler runs. The socket tests fail if either changes.
- After the third review, by the orchestrator, since the building session had ended:
  - mercurius's cache is off (row 33). It is not a limit a caller can meet, so it needs no rule and no wording: a query is read again each time, 0.2 ms for a small one and 0.6 ms for introspection.
  - `logSocketErrors` moved to `src/server/error-logging.ts`, where a unit test can reach it, and logs with the upgrade request's logger.
  - The request row for fields multiplied through nested fragments asked for `services` directly under the page, where there is no such field. It now nests them as the schema does, so only the limit can refuse it.
- Orchestrator, after the third review: 44 breaks on the final code, the earlier ones among them, each in a copy of the tree and each caught by the test meant for it.
- On the rebased code: unit 532 of 532 without `.env`, end to end 12 of 12, integration 947 of 948 and then 948 of 948. The one failure was "listens in the real api entrypoint, and lets go on SIGTERM", which gives the api 15 s to start. The PC was busy with another project's build: master, timed in turn with this branch, took up to 15.4 s to start, and this branch up to 8.4 s. The test's file then passed three times alone.
- The "Never" line says that the socket logs nothing about a malformed `subscribe`. That is wrong for two kinds (rows 46 and 47), and was before this change.

## Spec Change Log

1. 2026-12-23, after the first review (triage rows 1, 2, 11, 15, 16, 17). The intent covered neither a query's size nor a hang-up. The owner decided both, and approved the wording.
   - Amended: the frozen block (three decisions, one approved text, three matrix rows), the Code Map, and the second-pass tasks, which also carry the review's patches.
   - Known-bad state avoided: an anonymous caller who can freeze the api, or fill the log with errors, on demand.
   - KEEP: everything the first pass built. The review found nothing wrong in it beyond the comments and tests listed as tasks, so it was amended in place, not reverted.

2. 2026-12-23, after the second review (triage rows 18 to 24, 27, 29 and 30). The token limit left two ways to freeze the api with a small query, and the socket had no limit worth the name. The owner decided both, and the page's own limit, which came up while this pass was planned: measured on 50 services, 300 fields still let one caller fill the process.
   - Amended: the frozen block (three decisions, the 5.4.1 text replaced, seven matrix rows), the Code Map, and the third-pass tasks, which also carry the second review's patches.
   - Known-bad state avoided: 3 KB of fragments that hold the api for hours, and one socket that makes everyone else wait.
   - KEEP: everything the first two passes built. The token limit stays: it bounds the parser and the pairwise rule, which a count taken after parsing cannot.

## Review Triage Log

Three layers, one pass, all on Opus 5.6 (2026-12-23). Rows marked "intent_gap" went to the owner, who decided both on the same day (Spec Change Log 1). The patches were made in the same second pass.

| # | Layer | Finding | Verdict | Evidence | Route |
|---|-------|---------|---------|----------|-------|
| 1 | blind | A deeply nested query is still a masked 500, logged at `error` | high | Reproduced on the real app: 2,000 open lists, 5,000 nested fragments or a chain of 8,000 fragments overflow the stack. Looking into it found worse: nothing bounds a query's size, and validation compares every pair of repeated fields. On master, one anonymous 286 KB query ran for 4 s while another caller's `/health` waited 3.8 s; 559 KB ran for 27 s | intent_gap (query size) |
| 2 | blind | The GH #149 entry is marked RESOLVED too early | medium | Same cause as #1: the harm it names, error-level lines on demand, is still there | intent_gap (query size) |
| 3 | blind | `{"query":123}` is told "not JSON", and nothing says the schema turned it into text first | low | The message is the frozen matrix's. The comment can say it | patch (comment) |
| 4 | blind | The unit spec has no non-string `query`, and no `null` body | low | True: only `undefined` reaches that branch | patch |
| 5 | blind | Nothing proves that the new refusals use up the anonymous limit | false | The limit is an `onRequest` hook and the check a `preHandler`, so every request is counted first. The test gets 429 for a `GET` once the limit is spent, and would get 405 if the check ran first | reject |
| 6 | blind | The signed-in `HEAD` upgrade test does not check `Allow` | low | True, and its answer is written by a different path | patch |
| 7 | blind | "An error from execution always has a `path`" is too broad | low | An unknown `operationName` has none. True only of what a resolver throws | patch |
| 8 | blind | No test holds "no rule on status alone" | medium | Checked: with the rule loosened to any 4xx, 14 test files still pass | patch |
| 9 | blind | `isRequestRefusal`'s comment promises "before any route handler ran", which it cannot know | low | It reads a code and a status, which any error can copy | patch |
| 10 | blind | The old `GET` mutation test repeats a new row | low | True. The approved task keeps it, with its new message | reject |
| 11 | blind | Refusing a serialized document is a client-visible choice that nothing records | medium | Checked on master: one that is valid answers 200, so this plan's reason for the row, "crashes", is true only of JSON that is not a document. The refusal is needed all the same: JSON never passes the parser, so it would slip past a token limit | intent_gap (query size) |
| 12 | blind | The new AGENTS.md sentence is ambiguous and sits between two sentences about the rate limit | low | True. It is this change's own sentence, so the task gives its exact text and place | patch |
| 13 | blind | One comment gives one cause for two faults | low | A missing query is mercurius's "Unknown query", not a crash | patch |
| 14 | blind | One comment is not re-wrapped | low | True | patch |
| 15 | edge | Deep nesting | high | Same as #1 | intent_gap (query size) |
| 16 | edge | A client that hangs up in the middle of its body is logged at `error` with a stack | medium | Reproduced on `/graphql` and on REST: "aborted", `ECONNRESET`, which Fastify stamps 400. Older than this change. The rule is shared, so fixing it changes REST's log too | intent_gap (hang-up) |
| 17 | gaps | Deep nesting | high | Same as #1. It found no gap in the tests | intent_gap (query size) |

Second review, the same three layers on the whole diff (2026-12-23). Rows marked "question" went to the owner, who decided them the same day (Spec Change Log 2). The patches are part of the third pass.

| # | Layer | Finding | Verdict | Evidence | Route |
|---|-------|---------|---------|----------|-------|
| 18 | blind | A query under 1,000 tokens can still freeze the api | high | Reproduced on the real app, unauthenticated: pairs of nested fragments under `__schema` took 0.24 s at 20 levels, 0.84 s at 22 and 1.74 s at 23 (604 tokens, 2 KB), doubling with each level. 38 levels fit in 1,000 tokens, which works out at about 16 hours. The cause is graphql's own `MaxIntrospectionDepthRule`, which walks every path; 16.15.0 remembers the fragments it has checked, and 16.12.0, installed here, does not. Master has the same hole | question 1 |
| 19 | blind | ARCHITECTURE, the comment and the RESOLVED note claim a protection that is not there | high | Same cause as #18 | question 1 |
| 20 | blind | No test covers what validation costs | medium | True. The tests come with the limit | question 1 |
| 21 | blind | The WebSocket parses a `subscribe` without the limit, before anyone is authenticated | medium | Measured from a second process: one anonymous socket sending 1 MB messages made every other call wait about 1 s (3 ms when calm). With 16 KB messages, 6 to 17 ms. My earlier "leave it" looked at one message, not at a stream of them | question 2 |
| 22 | blind | "The largest query the schema needs" ignores long inline lists | low | True of a mutation naming over 115 services inline; variables are not counted | wording, question 1 |
| 23 | blind | No test sends the introspection query | low | True | patch |
| 24 | blind | `//graphql` is untested for the new check | low | True: only the limit's own suite sends it | patch |
| 25 | blind | `PUT`, `PATCH` and `DELETE` answer 404, not 405 | false | The text promises 405 to "any other `GET` or `HEAD`". The rest have no route, on this path as on any other | reject |
| 26 | blind | The hang-up rule could show an internal error's message on REST | low | Carried from #9. No error in this code base has both the code and the status, a database reset has no status, and the function's comment says what its caller must know | reject |
| 27 | blind | The test pins the library's misspelling | low | True. An upgrade that corrects it would fail three tests | patch |
| 28 | blind | The hang-up test waits 100 ms for a second line | low | A second line would come from the same reply, at once. Nothing can log one later | reject |
| 29 | edge | Aliasing `__schema` 60 times makes a 59 MB answer | high | Reproduced at a smaller size, and it is worse on the public page. Aliases inside fragments multiply: 228 tokens made 33 MB in 1.4 s from a page with five services, and what fits in 1,000 tokens asks for 930 million dates | question 1 |
| 30 | gaps | ARCHITECTURE states the token limit without saying that the WebSocket is exempt | medium | True | wording, question 2 |

Third review, the same three layers on the whole diff (2026-12-23). No row went back to the plan. The patches are in the notes above and in the tests.

| # | Layer | Finding | Verdict | Evidence | Route |
|---|-------|---------|---------|----------|-------|
| 31 | blind | Deep nesting still overflows the parser over the socket, and the caller reads the library's raw message | low | Reproduced: 15,000 open lists answer one `error` frame, "Maximum call stack size exceeded". Nothing is logged, nothing else is held up, and the socket stays open. The intent leaves the socket's answers alone | reject |
| 32 | blind | Nothing limits how many messages a socket sends | low | True, and no worse than any flood. Measured: 16 KB messages cost the server 0.09 s per MB sent, refused HTTP requests 0.32 s | reject |
| 33 | blind | A query's text is unbounded, since a comment is no token, and mercurius keeps the text of the last 1,024 to 2,048 queries | high | Reproduced on the real app: a query with a 1 MB comment left 980 KB behind, or 1,956 KB with one Chinese character in it. One anonymous caller inside the limit of 120 a minute could so hold up to 4 GB in 17 minutes. Without a comment, 1,000 tokens left 251 KB, or 567 KB when refused. Older than this change, but this change says that it limits a query's size | patch: `cache: false`, and then 1 KB |
| 34 | blind | A fragment that uses itself is told "at most 300 fields" | low | The approved matrix says so, and the count is endless. A caller meets it only by writing such a fragment | reject |
| 35 | blind | The message does not say that an inline fragment counts too | low | Approved wording. No client has a reason to wrap single fields | reject |
| 36 | blind | The socket's log line names no request | low | True: it could not be traced to a caller | patch |
| 37 | blind | ARCHITECTURE 5.5 still lists three bounds on a socket | low | True. 5.4.1 has the fourth. The wording of `docs/genesis` is the owner's | asked, and approved |
| 38 | blind | The 5.4.1 bullet holds too much, and AGENTS.md still says "the same four bounds" | low | The owner chose the place and the words. The four are what any new public route inherits, and a query's size is GraphQL's alone | reject |
| 39 | blind | No test shows that a refused `GET` or `HEAD` uses up the limit | false | carried from #5 | reject |
| 40 | blind | The raw socket helper could misread the close code | false | Those sockets never initialise, so the server's first frame is its close frame. Nothing can come before it | reject |
| 41 | blind | Without the limit, the 38-level test would hang, not fail | medium | True: validation would run for hours and block the test process | patch: 20 levels, a quarter of a second |
| 42 | blind | The page's name and the walk through fragments exist twice | low | The name is now shared. The two walks treat a cycle differently on purpose | patch (name) |
| 43 | blind | "A fragment is counted once per document" is not exact | low | True: it is walked once more as a definition | patch (comment) |
| 44 | edge | Long comments fill the cache | high | Same as #33 | patch |
| 45 | edge | Deep nesting over the socket | low | Same as #31 | reject |
| 46 | edge | The JSON text `null` on the socket is logged at `error` with a stack | medium | Reproduced, without signing in: one line, and mercurius closes the socket. Older than this change (story 4.7) | defer |
| 47 | edge | So is a `subscribe` for a field that does not exist, once per message, and the socket stays open | medium | Reproduced, without signing in: 20 messages, 20 lines at level 50. Older than this change. Refusing it earlier would change the socket's answer, which the intent leaves alone | defer, with #46 |
| 48 | gaps | No test holds "any other socket error stays at `error`" | medium | True: the three socket tests raise only errors whose code starts `WS_ERR_` | patch: a unit test |
| 49 | gaps | `null` on the socket | medium | Same as #46 | defer |
| 50 | gaps | The hundred-alias test now stops at the token limit, so it no longer tests the one-page rule | low | True | patch: 30 aliases, the most that fit, and the rule's own message |

## Verification

**Commands:**
- `pnpm run check` -- expected: passes.
- `pnpm run test`, with `.env` moved aside -- expected: passes.
- `pnpm run test:integration`, then `pnpm run test:e2e` -- expected: both pass.

**Sabotage, by the orchestrator:** each must fail a named test: the no-`path` condition removed; the query, JSON and method checks removed one at a time; the upgrade exemption removed. Second pass: the token limit removed, and raised to 10,000; `isRequestRefusal` loosened to any 4xx, and to any `ECONNRESET`; the hang-up left out of it. Third pass: the field limit removed, and raised to 1,000; a fragment counted once; a cycle counted as 0; an unused fragment skipped; the page's limit removed, and the page not seen through a fragment; the message cap removed; `@fastify/websocket`'s listener left in place; every socket error logged at `info`. After the third review: mercurius's cache on; the socket's log line without its request; any other socket error dropped; the size check left out, with 20 levels of fragments; the one-page rule left out.
