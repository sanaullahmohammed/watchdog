---
title: 'Epic 7: A wrong GraphQL request gets a short answer'
type: 'bugfix'
created: '2026-12-29'
status: 'done'
route: 'dispatch'
baseline_commit: 'eef5e0500210db94bddca0806cabf978eb481fae'
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** GraphQL repeats what a caller sent, and nothing bounds that. It writes the caller's text into each of 50 to 100 mistakes, so 1 MB comes back as up to 98 MB. It repeats an alias, the name that a caller may give a field, for every item of a list, so a right query of 1 MB comes back as 221 MB. Twenty callers who never read their answers filled 3.5 GB of memory, and on a small server one request ends the process. A wrong query with very many line breaks stops the process for everybody, 45 seconds for 1 MB. And the text reaches the log: 750 KB from one refused `subscribe` of 15 KB, 3 MB from one request of 1 MB. None of this needs an account.

**Approach:** Answer only the first of several mistakes in the variables, refuse a null where none is allowed before the operation runs, cut each long message of GraphQL's own in the middle, allow a query 1,000 lines and 1,000 characters of aliases, and log a caller's mistakes without GraphQL's messages. A right request within these limits, and a request with one short mistake, get the answer they get today, but for such a null. The owner put the lines, the aliases, the socket's log and, after the reviews, the null into this pull request (2026-12-29).

## Boundaries & Constraints

**Always:**
- **What a client notices**, with a session and without:

  | A client sends | Was | Is now |
  |---|---|---|
  | One wrong variable | The mistake | The same, word for word, with the same status |
  | Several wrong variables | 200, and every mistake, up to 50 | 400, and the first mistake only |
  | A long wrong value or name | A message with the whole text, often twice | A message with its beginning and its end, and ` [...] ` between them |
  | A query that is wrong itself | Its mistakes | The same, each long message cut |
  | A variable that is null where null is not allowed, which GraphQL notices only while it runs the operation | 500 `Internal Server Error`. In a question about the schema 200, and one such entry for each item of a list. If the null stands only in a part that is not run, the result | 400, and one mistake, before anything runs: `Variable "$id" of non-null type "ID!" must not be null.` |
  | A query of more than 1,000 lines | Its result | 400: `query may have at most 1000 lines` |
  | A query whose aliases have more than 1,000 characters together | Its result | 400: `query may use at most 1000 characters for aliases, counting a fragment each time it is used` |

- **The first mistake** in the variables is the one that GraphQL lists first today. Only the variables of the operation that runs count, the one that `operationName` names. If the query itself is wrong, nobody looks at its variables, as today.
- **The cut.** A message has up to two parts: which value is wrong and where, and then GraphQL's reason. A part of more than 500 characters keeps its first 250 and its last 250, with ` [...] ` between them. So the place and the reason stay readable, and a message has at most 1,014 characters. The cut leaves no half of a surrogate pair, because a strict JSON reader would then refuse the whole answer.
- **Which messages are cut:** all of GraphQL's own about a request, also those about the query, about an unknown `operationName` and about an argument. The application's messages (`ExceptionBase`, `ErrorWithProps`) and Fastify's refusals stay as they are, however long.
- **The log.** A refused request writes one line at `info`, with a fixed text and never GraphQL's message, also when it holds many mistakes. A refused `subscribe` writes `GraphQL refused a subscription` and the number of mistakes, still at `error`. A failure of ours stays as today: masked, and logged each time with its message and its stack, also when GraphQL words it (a text where a number belongs) and also in the socket's list.
- **1,000 lines.** Blank lines, comments and the lines inside a text count, `\r\n` is one line break, and a line break at the very end begins one more line. The 1,000 tokens that a query may have still fit, each on a line of its own, if no line break follows the last one.
- **1,000 characters of aliases** are counted like the 300 fields: over the whole operation, however deep, and a fragment's each time it is used. A query that breaks several limits reads the first of: the lines, the page's fields, the fields, the aliases.

**The words** for ARCHITECTURE 5.4.1, after the four bullets:

> **GraphQL repeats only a little of what a caller sends** (decided 2026-12-29, owner), with a session or without. GraphQL copies the caller's text into its own messages, and an alias into every item of a list, so over HTTP these are bounded:
>
> - Of several wrong variables, only the first mistake is answered. A variable that is null where null is not allowed is refused before the operation runs, because GraphQL would refuse it again for every item of a list (`src/server/graphql-variables-check.ts`).
> - A long message of GraphQL's own keeps its beginning and its end, about 1,000 characters at most (`src/server/graphql-error-formatter.ts`).
> - The aliases of a query have at most 1,000 characters together, counting a fragment each time it is used, and a query has at most 1,000 lines, blank ones included. Past either, it answers 400 (`src/server/graphql-query-size.ts`).
>
> Before, up to 100 mistakes each repeated the whole input, so 1 MB came back as 98 MB, and one long alias made 221 MB of it. Twenty callers who never read their answers filled 3.5 GB of memory. GraphQL also counts the lines from the start for every place that it names, so one wrong query of 1 MB held the process for 45 seconds. One null variable in a query of 2 KB was refused 16,720 times, which held it for 2.4 seconds. A `subscribe` on the socket has none of these limits: one message there holds at most 16 KB, and its answer names only the first mistake. The log holds nothing that GraphQL quotes from a caller: its refusal is one line with a fixed text, also that of a `subscribe`.

**Never:**
- No change to a right request within the limits, to REST, or to what a caller reads on the socket in answer to a `subscribe`. An event that the socket sends follows the same rules as an answer over HTTP.
- No change to the level or the number of the log lines for a refused `subscribe`, and no limit on how many a socket may send. That is Epic 8's entry in `deferred-work.md`, which gets the new numbers.
- No limit on the size of an answer to a right query, which stored data can make large. A new entry for Epic 8 holds what was measured.
- No measurement of time or memory in the test suite, and no ready-made attack in the repository or the pull request, which are public.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| One mistake | An unknown field; a missing variable, with `variables` sent as `{}`, sent as `null`, and not sent | The body and the status of today, word for word | 400; 200 where `variables` was not sent |
| Two short mistakes | Two unknown fields; two missing variables, with `variables` sent as `{}`, sent as `null`, and not sent | Exactly one mistake, the one listed first today, with its `locations` | 400 |
| A flood | 1 MB: one long text and 60 unknown fields, on a mutation (`createIncident`) and on a query (`incidents(filter:)`), without a session and signed in | One mistake, which names the first unknown field, in less than 4 KB | 400 |
| A long value in the wrong place | An object with a text of 3,000 letters where a text belongs | The message still holds `at "input.title"` and `String cannot represent a non string value` | 400 |
| An emoji at the cut | The same with emoji, once as it is and once with a letter before and a letter after them, so that each of the four cuts falls inside one in one of the two | Both messages are well formed | 400 |
| Several operations | A's variables are wrong twice, B runs | B's result | N/A |
| | B's variables are wrong twice, B runs | B's first mistake | 400 |
| | No `operationName`; an unknown one of 900 KB, with `variables` and without | The status and the reason of today, the long name cut | As today |
| The query is wrong too | An unknown field in the query, and two wrong variables | Only the query's mistake, as today | 400 |
| Long names in the query | Several unknown fields with names of 3,000 letters; a syntax error at such a name | As many mistakes as today, each at most 1,014 characters, with its `locations` | As today |
| Lines | 1,000 lines; 1,000 lines that end in `\r\n`; 1,001 lines; 1,001 lines with 301 fields | The result; the result; refused; refused for its lines | 400 for the last two |
| Aliases | 1,000 characters in two aliases, one inside the other's field; 1,001; 501 in a fragment that is used twice; 1,001 with 301 fields | The result; refused; refused; refused for its fields | 400 for the last three |
| A null where none may be | A variable that has a default and is sent as null: for an argument; for a field of an input object, beside a long text; in a fragment, for two directives on the fields of every type, asked through `__schema` | Exactly one mistake, `Variable "$id" of non-null type "ID!" must not be null.`, with the place of the variable. Nothing is run | 400 |
| | A null where null is allowed, beside a variable that is not sent and has a default | The result | N/A |
| A failure of ours | The service repository hands over a text for `displayOrder`; an object for the `description` of two services | As today: one masked mistake; two. Each is logged at `error` with GraphQL's message and a stack | 500; 200 |
| A long refusal of ours | A postmortem with 20 blank descriptions from line 30 on, whose refusal has more than 500 characters | Word for word as today | 400 |
| The log | Each refusal of a caller's mistake above | One `info` line, without the caller's text and without a stack | N/A |
| The socket | A `subscribe` without a session, with a long text and 60 unknown fields | The answer of today, and one line at `error` that holds the number of mistakes and none of the caller's text | N/A |
| | An event for a signed-in subscriber whose query gives a directive a variable that is null | GraphQL's mistake, and one `info` line | N/A |

</frozen-after-approval>

## Code Map

- `src/server/index.ts` (202, 206, 246) -- `validationRules` may be a function that gets `{ variables, operationName }` for each request. mercurius refuses that only with its cache on, and ours is off. The comment above `parseOptions` explains the size limits. The `preValidation` hook calls `graphqlQuerySizeRefusal`, over HTTP only: a `subscribe` is never validated.
- `src/server/graphql-ai-call-limit.ts`, `src/server/graphql-selection-limit.ts` -- the form of a rule and its header comment.
- `node_modules/mercurius/index.js` (485 to 545) -- all rules run in one `validate`, then `buildExecutionContext` checks the variables, only when they were sent, and collects up to 50 mistakes. No option changes that number.
- `graphql` -- `getOperationAST(document, name)` finds the operation that runs. `getVariableValues(schema, definitions, variables, { maxErrors: 1 })` returns one error for one mistake, and for more the first and `Too many errors processing variables`, which is not for the caller. It takes no `null`: hand on `variables ?? {}`.
- `src/server/graphql-error-formatter.ts` (54 to 68) -- where GraphQL's own errors pass through, for answers over HTTP and for the socket's events. They arrive in three ways:
  - A validation error is one wrapper, whose `errors` holds the members that mercurius answers with. A member may also be Fastify's (`isRequestValidation`).
  - Others have no `originalError`.
  - A refused argument has a `path`, and its original is a `GraphQLError` whose `nodes` hold a value of the query (`isValueNode`). Today it counts as our failure. Over HTTP the rule now refuses the null before the run, so only an event on the socket brings one here. A failure of ours that GraphQL words has an original of the same class, but it points at a field or at nothing (`node_modules/graphql/execution/values.js` 192 to 261 against `execute.js` 687 and `type/scalars.js`). So the class alone does not tell them apart.
- A message about a variable ends in `originalError.message`, which is the reason. For a refused argument the two are the same text, so it is one part.
- `context.getRecursiveVariableUsages(operation)` lists every use of a variable, also in fragments, with the type that its place asks for. GraphQL's own rules have asked for it already, so it is there.
- `src/server/graphql-query-size.ts` -- the size limits. `document.loc?.endToken.line` is the number of lines, already counted by the parser. `size` walks the selections once and remembers each fragment, so the aliases are summed there, beside the count.
- `src/shared/db/sql-debug.ts` (280) -- `scrubLogArguments` lets a bare list through as it is. `mercurius/lib/subscription-connection.js:334` logs a refused `subscribe` as one, and it is the only place that does. A member with a `path` came out of our resolver, so it is a failure of ours. GraphQL's verdict on the caller's query or variables has none.
- `src/shared/testing/logs.ts`, `src/shared/testing/graphql.ts` -- the helpers to extend. `logsOf` in `src/server/error-logging.integration.test.ts` (34) returns the log lines of one request. `withBroken` in the formatter's suite shows how a repository is replaced for one request.
- `src/server/realtime/organization-events.integration.test.ts` -- `countAdminSubscriptions`, `eventually` and `settle` show when a subscription is live and send it an event.
- `src/shared/validation/typebox-guard.ts` -- a command's refusal can name up to 10 fields, so it can be longer than 500 characters.
- Do not change: what `isValidation`, `statusOf` and the masking decide for everything else; `maxTokens`; the socket's answers. These must pass as they are: `src/server/graphql-error-formatter.integration.test.ts`, `src/modules/ai/ai-settings.integration.test.ts`, `src/modules/incident/post-drafted-update.integration.test.ts`, `src/modules/incident/postmortem.integration.test.ts` (its largest content is the largest right request), `src/modules/service/service-input-validation.integration.test.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `src/server/graphql-variables-check.ts` (new), `src/server/index.ts` -- the rule `firstWrongVariable`, last in the list. See Design Notes. Added after the reviews: it refuses a null where none is allowed.
- [x] `src/server/graphql-error-formatter.ts` -- the cut, for each of the three ways above; a refused argument, which only an event still brings, passes through; the fixed text `Graphql validation error`, which is the wrapper's own, in the log for the two others; the header comment. See Design Notes for how a long error is replaced.
- [x] `src/server/graphql-query-size.ts` -- `MAX_LINES`, checked before the fields are counted, and `MAX_ALIAS_LETTERS`, checked after them; the header comment.
- [x] `src/shared/db/sql-debug.ts` -- a bare list of `GraphQLError`s without a `path` becomes `{ errors: <number> }` with the message `GraphQL refused a subscription`.
- [x] `src/shared/testing/logs.ts`, `src/shared/testing/graphql.ts`, `src/server/error-logging.integration.test.ts` -- move `logsOf` to the first, with the app and the captured logs as arguments, and use it from there; `gqlResponse` takes an `operationName`.
- [x] `src/server/graphql-long-error-answers.integration.test.ts` (new) -- every row of the matrix but the socket's. It has an app of its own: a caller without a session may send 120 requests a minute, and the formatter's suite already sends 63. Expected bodies are literal, taken from the code before the change.
- [x] `src/server/graphql-variables-check.spec.ts` (new, after the second review) -- the one kind of place that our schema does not have: an argument that allows no null and has a default.
- [x] `src/server/graphql-query-size.spec.ts` -- the lines, with a comment and a text over several lines, and the aliases.
- [x] `src/shared/db/sql-debug.spec.ts` -- a list with the errors that `subscribe` of `graphql` really returns for wrong variables, and a list with a failure of ours that GraphQL words, which stays.
- [x] `src/server/realtime/organization-events.integration.test.ts` -- the socket's two rows.
- [x] `docs/genesis/ARCHITECTURE.md` (5.4.1) -- the words above, exactly.
- [x] `AGENTS.md` -- in the bullet on what a client sees: GraphQL's own errors pass with only the first of several wrong variables, long messages are cut, and the log gets a fixed text. In the bullet on the anonymous surface: the 1,000 lines and the 1,000 characters of aliases beside the 1,000 tokens.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- the entry on GraphQL's repeated input is resolved by this. The entry on the socket's `error` lines gets what stays: the level, the number of lines, and up to 18 ms of work for one message. Three new entries for Epic 8: a `subscription` sent over HTTP is answered with 500, the answer to a right query has no limit, and a caller's `request-id` may be 15,000 characters long.

**Acceptance Criteria** (by hand, with the scripts in the owner's notes; the figures before and after go into the Implementation Notes and the pull request):
- Given callers who each send 1 MB with many mistakes in the variables and never read the answer, 20 without a session and 20 signed in before the change, and 20 and 100 of each kind after it, when the memory is watched, then it grows by less than 0.2 GB for 20 and less than 0.6 GB for 100. (100 before the change would need more memory than the computer has.)
- Given the same with mistakes in the query that each quote one long name, 10 callers before and 100 after, then the memory grows by less than 0.6 GB, and a server whose Node may use only 200 MB for its objects survives 100 of them. Today one ends it.
- Given the same with a right query and one long alias, 5 callers before and 20 after, then the memory grows by less than 0.2 GB.
- Given the request of 1 MB with very many line breaks, when it is sent, then it is refused in less than a second and another caller does not wait.
- Given the longest right postmortem over GraphQL, when it is saved, then it is stored as sent, and the new check costs no time that can be measured.
- Given a query of 2 KB with one null that GraphQL would refuse for every item of a list, alone and behind a comment of 1 MB, when it is sent, then it is refused in less than 0.1 seconds. (Added after the reviews.)

## Implementation Notes

Built from this plan by Claude Sonnet 5.6 (high). The check for a null and the patches of the two rounds of review are the orchestrator's. `prototype` in the Design Notes means a trial version that was written before; the built version gave the same answers to 7,500 random requests, and the old code gave the same to the 716 right ones among them.

**Measured by hand** through the real server on one computer (2026-12-29). "Never read" means callers who send 1 MB each and do not read the answer; the memory is that of the process, before them and at most. After the change it is the higher of two runs, one of them on the final code.

| | Before | After |
|---|---|---|
| 1 MB of wrong variables | 49.5 to 98 MB back | at most 3.5 KB |
| 20 callers without a session never read it | 365 to 3,523 MB of memory | 378 to 469 MB; 100 callers 372 to 690 MB |
| 20 signed-in callers never read it | 367 to 3,472 MB | 380 to 485 MB; 100 callers 381 to 663 MB |
| Mistakes in the query that each quote one long name, never read | 10 callers 360 to 3,602 MB | 100 callers 393 to 874 MB |
| A right query with one alias of 1 MB, never read | 221 MB back; 5 callers 361 to 3,730 MB | refused; 20 callers 372 to 436 MB |
| A server whose Node may use 200 MB for its objects | one such request of any of the three kinds ends it | it survives 100 of each kind, with 455 MB at most |
| 1 MB with very many line breaks | 45.6 s, and another caller waits 45.1 s | refused at once, nobody waits |
| 2 KB with a null that is refused for every item | 2.4 s, and 4.6 s behind a comment of 1 MB | 0.01 s, both |
| A refused `subscribe` of 15 KB | 750 KB of log | one line of 0.1 KB |
| The longest right postmortem | 8.2 ms | 8.5 ms, of which the new check is 0.17 ms |

The last row is for an incident that does not exist, so that nothing is written: the middle of five runs of 101 requests each, which vary between 7.7 and 9.3 ms. `postmortem.integration.test.ts` saves the longest content and reads it back as sent.

**Checks on the finished code**, 2026-12-29, on the branch's own database: `check`; 1,007 unit tests, with and without `.env`; 1,301 integration tests in 84 files, of which the new suite has 35; 12 end-to-end scenarios; `auth:schema:check`; `test:compose`. All 67 deliberate breaks are caught, each by the test that was named for it before.

## Spec Change Log

- **1 (2026-12-29), after the three reviews, by the owner's decision.**
  - Found by: two of the three reviewers (rows 1 and 12 of the Review Triage Log). A null that GraphQL refuses while it runs was answered and logged once, but still built once for every item of a list.
  - Changed in the approved part: the approach, one row of the table of what a client notices, two points and one sentence of the words for ARCHITECTURE 5.4.1, and the rows of the matrix about such a null. The owner approved the new answer (400, before anything runs), its side effect (a null in a part that is not run is refused too) and the exact words. Changed below it: the tasks, one acceptance criterion, the Design Notes and the list of deliberate breaks.
  - Avoids: 2 KB without an account that hold the process for 1.4 seconds, 2.7 with a comment of 1 MB, 120 times a minute.
  - KEEP: everything else, as built. The code was not reverted: the rule got one more check, and the formatter lost its filter for the first refused argument.
  - A second edge-case review of the changed code (rows 17 to 22) found a way past the new check, which is closed.

## Review Triage Log

Three reviewers in parallel (Claude Sonnet 5.6, high): blind (rows 1 to 11), edge cases (12 to 15), missing tests (16).

| # | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|
| 1 | One small query without a session still holds the process: a null variable is refused again for every item while the operation runs, and only then dropped | high | Measured through the real server: 2 KB, 16,720 mistakes, 1.4 s; behind a comment of 1 MB 2.7 s. Before this change 2.4 s and 4.6 s | intent_gap: the owner decided to repair it here. Spec Change Log 1 |
| 2 | With `variables` left out, one missing variable answers 200, two answer 400, and no document says so | low | True, and the approved table and matrix say so: one mistake keeps its answer and status, several get 400. The pull request tells clients | rejected: approved behaviour |
| 3 | Of several refused arguments only the first is answered, so other nulls have no explanation | low | True for the first version. With the repair of row 1 nothing runs, so no null is answered | closed by row 1 |
| 4 | A refused `subscribe` is the caller's mistake and logged at `error` | medium | True, and older than this change. The approved plan leaves the level alone | defer: the existing Epic 8 entry in `deferred-work.md` on the socket's `error` lines |
| 5 | `scrubLogArguments` replaces any bare list of `GraphQLError`s, and drops a message that was given with it | low | Only mercurius logs such a list, without a message. The dropped message is a direct correction | patch: a given message is kept, with a test |
| 6 | If a subscription takes arguments one day, a refused one has a `path`, and the list with the caller's text is logged | false | `organizationEvents` takes no arguments, and a refused directive has no `path` there | rejected; one sentence added to the comment, for whoever adds an argument |
| 7 | The fixed log text has no number of mistakes, place or name to diagnose with | low | A choice of the approved plan. The line has the request's id, and the client got the mistake | rejected: approved behaviour |
| 8 | The rule and the formatter have no unit tests, and nothing checks that the rule stays last | low | Every promise has a deliberate break that a test in CI catches. The rule looks when the whole document has been visited. Only a later rule that reports at that moment too could escape it, and the project has none | rejected |
| 9 | No test for a syntax error, which quotes the caller as well | low | True. It takes the same way as the others, tried by hand in 61 places | patch: its answer and its log line are tested |
| 10 | Every right request with variables is checked once more, and nothing measures it | low | Measured: 0.17 ms for the longest right postmortem, 20 ms for 28,800 items in 1 MB, which mercurius and GraphQL check twice already | rejected |
| 11 | A cut error loses `extensions` | false | No error of GraphQL's own has any, no scalar or rule here sets one, and the application's errors are not cut | rejected |
| 12 | A null is refused for every item, also behind a comment of 1 MB | high | The same defect as row 1 | with row 1 |
| 13 | A refused argument of a `subscribe` carries a `path` | false | The same as row 6 | with row 6 |
| 14 | `deferred-work.md` is said to be changed, and is not | false | The reviewers' diff leaves out `docs/bmad`. The entries are in the file | rejected |
| 15 | "A request with one short mistake gets the answer it gets today" is not true for a null that was a 500 | low | True. The table has the row, the sentence has no exception | the pull request's text names it |
| 16 | On the socket an unknown `operationName` is answered with an internal JavaScript message | low | Reproduced without a session. Older than this change, which leaves the socket's answers alone | defer: a new Epic 8 entry in `deferred-work.md` |

A second edge-case review, of the code after Spec Change 1 (Claude Sonnet 5.6, high):

| # | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|
| 17 | `$__proto__` with a default gets past the check for a null, and GraphQL refuses it for every item | high | Reproduced without a session: 2 KB, 16,720 mistakes answered and as many log lines, 1.9 s | patch: the rule asks, like GraphQL, whether the variable has a value. 5 ms now. Compared with GraphQL on 75,000 random queries, see Design Notes |
| 18 | A null in a part that is not run is refused, which worked before | low | True, and what the owner approved with Spec Change 1 | rejected: approved behaviour, in the pull request's text |
| 19 | A long mistake of an event loses its `path` | low | True: a `subscribe` is not validated, so a directive may hold a long text | patch: the `path` is kept, with a test |
| 20 | An event whose directive has no argument is logged as our failure | low | Reproduced: one line at `error` with a stack for each event, nothing of the caller's in it, only for a signed-in subscriber. The Design Notes leave it so | defer: added to the Epic 8 entry on the socket's `error` lines, whose repair is to validate a `subscribe` |
| 21 | "A request with one short mistake gets the answer it gets today" is not true for a null | low | True since Spec Change 1 | patch: the sentence names the exception |
| 22 | "A caller's mistakes are logged without GraphQL's messages" is not true for row 20 | low | The same as row 20 | with row 20 |

## Design Notes

**Why a rule.** mercurius offers no setting for the number of mistakes in variables and exports none of its error classes. A rule reports into mercurius's own wrapper, so status, form and log are those of any other mistake. A `preValidation` hook would have to copy an error code of mercurius, and it runs before the query is checked, so it would hide the query's own mistake behind one of a variable.

**One mistake is left to mercurius**, so the answer cannot differ from today, also in the odd case of one missing variable without `variables`, which is answered with 200. The rule reports from two mistakes on.

**A wrong query is left alone.** All rules of a request share one `context`, made for that request, and none is told what the others found. So this one listens to `reportError`, and as the last rule it knows at the end of the document whether there was a mistake:

```ts
let documentIsWrong = false;
const report = context.reportError.bind(context);
context.reportError = (error) => { documentIsWrong = true; report(error); };
```

**A long error is replaced by a new short one, in its place, one by one.** Changing its message is not enough: the stack of the old error keeps the whole text in memory, so 101 errors about one name of 1 MB kept 103 MB alive. With a new error in the wrapper's list instead of each old one it was 3 MB. The two ends of a cut text are copied (`Buffer.from(part).toString()`), because a slice keeps the text it was cut from; the copy also turns half a surrogate pair into U+FFFD. No test can notice the memory that would be kept, so the code says why.

**Both halves are needed.** The first mistake alone can still hold 1 MB twice, and a query's own mistakes are repeated too. The cut alone would still build up to 50 copies of the input for each request.

**Why a null is refused before the run.** A variable with a default may stand where null is not allowed, and may still be sent as null. GraphQL then refuses it while it runs, again for every item of a list. Of our own fields none is such a list, but the schema's are: a query of 2 KB made 16,720 mistakes. The first version answered and logged only the first of them, but the process still built them all, 1.4 seconds for 2 KB. Now the rule compares each use of a variable with the type of its place. GraphQL has the same words for a variable whose own type allows no null, so a client reads what it knows. A null in a part that is not run is refused too, because nobody can tell before the run. Like GraphQL, the rule first asks whether the variable has a value at all: `$__proto__` has none, even with a default, because JavaScript loses it. On 75,000 random queries over a schema with every kind of place, the rule refused each one that GraphQL refused while it ran, and no other but those with a skipped part or a `$__proto__` inside an object.

**An event still refuses an argument while it runs**, because mercurius validates no `subscribe`. It holds one mistake at most: our one subscription has neither lists nor arguments. A long one is cut and keeps its `path`.

**Why the socket's answer stays.** mercurius answers a wrong `subscribe` with its first mistake only, so 15 KB sent bring 15 KB back. It logs the whole list, which is what changes here.

**Why lines and not bytes.** GraphQL finds the line and column of each place by looking for line breaks from the start. Only line breaks make that slow: 0.1 MB of spaces or one long comment costs nothing that can be measured.

**The limits were attacked first** (story rule 13), through the real server and without a session. The dearest wrong query that they still allow takes 0.2 s, with a comment of 1 MB before it, and gets 0.13 MB back. Of 24 kinds of request without a session, none holds the process longer. The dearest right one about the schema has 4 KB and gets 7.2 MB, by asking for 290 fields. That is the limit on fields and older than this change. A member with the longest postmortem gets 58 MB the same way. The aliases may have 1,000 characters together, not each: 290 of 100 characters would still make 8 MB of 33 KB.

**A required argument that is left out** points at the field, not at a value. Over HTTP GraphQL's own rules refuse it first. In a `subscribe`, which is not validated, it stays a masked failure at `error` for each event, as today, and its message holds nothing of the caller's.

A prototype with all of this passed the suites above and those of `src/server` and `src/shared/api`.

## Verification

**Commands** (against a database of the branch's own, `watchdog_gql`):
- `pnpm run check`, `pnpm run test`, and `pnpm run test` with `.env` moved aside -- expected: no error.
- `pnpm run test:integration`, `pnpm run test:e2e`, `pnpm run auth:schema:check`, `pnpm run test:compose` -- expected: all pass.

**Deliberate breaks** (story rule 11). For each, name the test that fails:
- messages not cut; the end cut off, not the middle; only the first message cut; the two parts cut as one; half a surrogate pair left, at the first piece and at the last; an application's message cut; a syntax error not cut; `locations` lost; the `path` of an event's mistake lost
- the rule removed; made for callers without a session only; the `Too many errors` message shown; the second mistake shown; reported from the first mistake on; a wrong query's variables checked too; the variables of the first operation checked, not of the one that runs; `null` not taken as no variables
- the line limit removed; at 999 and at 1,001; checked after the count of the fields
- the alias limit removed; at 999 and at 1,001; for each alias alone, not for all together; a nested alias not counted; a fragment's aliases counted once; checked before the fields
- the caller's text in the log, over HTTP in each of the three ways and on the socket; the socket's level changed; the number of mistakes left out
- a null where none may be not refused before the run; not seen inside a fragment; shown once for each use; with the wrong place; refused also where null is allowed, or where the variable was not sent and has a default; a variable whose value JavaScript loses let through; the default of the place not counted for a variable that is left out, or counted for a null
- a refused argument of an event still answered as our failure; only the first failure of ours shown or logged; a failure of ours taken for a refused argument, and in the socket's list for GraphQL's verdict; the verdict of a real `subscribe` taken for a failure of ours; another list, or a message given with the list, replaced
- a right request refused
