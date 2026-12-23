---
title: 'Epic 6 close-out PR 5 — honour every valid If-None-Match on the public page and feed'
type: 'bugfix'
created: '2026-12-23'
status: 'done'
baseline_commit: '55213fec50c7cb11f7b1c222a40915530f47910c'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The public page and the Atom feed answer 304 only when `If-None-Match` is exactly their `ETag`. RFC 9110 13.1.2 also allows a list of tags and `*`, and requires weak comparison. A proxy that compresses, such as nginx with gzip, turns `"x"` into `W/"x"`, so every poller behind it downloads the whole body each time, although nothing changed. Source: deferred-work.md, "From Story 6.8".

**Approach:** One shared function compares the header as the RFC says, and both routes call it. The tags, the other headers and the 404 and 429 answers stay as they are.

## Boundaries & Constraints

**Always:**
- Both routes use the one function, for GET and HEAD.
- A 304 keeps what it has today: the current `ETag`, `Cache-Control`, the public headers, no body and no `Content-Length`.
- The slug is looked up before the comparison, so a missing page is a 404 whatever the header says, `*` included.

**Never:**
- No new dependency, and no change to how either tag is built, to `max-age`, to the rate limit, to the preflight or to the SSE stream.
- No support for a proxy that rewrites the inside of a tag, such as Apache's `"x-gzip"`. That is a different tag under the RFC, and Apache has its own setting for it.
- No `Last-Modified`, and `If-Modified-Since` is not read (owner, 2026-12-23). No honest date exists: some changes move no timestamp, so a date could call a changed page unchanged.

**Approved wording (owner, 2026-12-23)** for ARCHITECTURE 5.4.1, "Cache validators", added right after "answers 304 with no body and no `Content-Length`.":

> A match is RFC 9110's: the header may list several tags or be `*`, and tags are compared weakly, so one that a compressing proxy marked `W/` still matches. Neither the page nor the Atom feed sends `Last-Modified` or reads `If-Modified-Since` (decided 2026-12-23, owner). Some changes move no timestamp, such as deleting a window or the uptime bars rolling over at midnight UTC, so a date could call a changed page unchanged.

## I/O & Edge-Case Matrix

`X` is the current tag's content. Every row holds for GET and HEAD, on the page and on the feed.

| Scenario | `If-None-Match` | Answer |
|----------|-----------------|--------|
| Exact tag | `"X"` | 304, as today |
| Weakened by a proxy | `W/"X"` | 304 |
| List, any position, with or without spaces | `"other", W/"X"` and `"X","other"` | 304 |
| Header sent twice (Node joins the two with `, `) | `"other"` and `"X"` | 304 |
| Wildcard | `*` | 304 |
| Another tag, strong, weak or listed | `"other"`, `W/"other"`, `"a", "b"` | 200 with the body |
| Not our tag | `X` unquoted, `"Xy"`, `w/"X"`, empty | 200 with the body |
| Missing or malformed slug | `*` | the uniform 404, as today |

</frozen-after-approval>

## Code Map

- `src/shared/api/public-surface.ts` -- `publicHeaders`, imported by both routes. It imports nothing, so a unit spec can load it without `.env`. The new function goes here.
- `src/modules/status-page/queries/get-public-status-page/get-public-status-page.public.route.ts:94` -- the page's exact comparison. The handler has already answered 404 by then, and the limiter 429. `onSend` already strips a 304 for GET and HEAD.
- `src/modules/notification/queries/get-atom-feed/get-atom-feed.public.route.ts:64` -- the feed's copy of the same line.
- `publicPageETag` (`public-status-page.etag.ts`) and `atomFeedETag` (`atom-feed.ts:32`) -- a quoted base64url SHA-256, never weak and never holding a comma, so splitting the header on commas is safe for our tags. Do not change them: the SSE `id` is the page's tag.
- `src/modules/status-page/public-surface-bounds.integration.test.ts:83-203` and `src/modules/notification/atom-feed.integration.test.ts:462-513` -- today's exact-match tests, with `fetchPage`, `headPage`, `get` and `assertPublicHeaders` to reuse.
- `src/modules/status-page/dtos/public-status-page.etag.spec.ts` -- the unit spec style to copy.
- Why no honest `Last-Modified` exists:
  - Page: the 90-day window moves with `now()` (`public-status.repository.ts:176-180`), `writeLastKnownStatus` leaves `updated_at` alone, and a resolved incident or a deleted window takes its timestamp with it.
  - Feed: `<updated>` is the newest entry's time (`atom-feed.ts:64`). A title edit does not move it, and hiding a service or deleting a window moves it back.
  - A maximum over all rows would reveal edits to drafts and hidden services.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/api/public-surface.ts` -- add `matchesETag(ifNoneMatch: string | undefined, etag: string): boolean` -- one rule for every public route.
- [x] `src/shared/api/public-surface.spec.ts` -- new unit spec, every matrix row but the last -- the edge cases, without a server.
- [x] The two routes -- replace the exact comparison with `matchesETag`.
- [x] The two integration files -- one test each: a weak tag, a list and `*` answer 304 for GET and HEAD, with the headers a 304 has today; `*` on a missing slug answers the uniform 404.
- [x] `docs/genesis/ARCHITECTURE.md` 5.4.1 -- the approved sentences.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- mark the "From Story 6.8" entry RESOLVED, naming the tests. Add two entries under "Aimed at Epic 8" (owner, 2026-12-23): `.github/workflows/codeql-analysis.yml` runs only for `main`, while the default branch is `master`, so CodeQL never runs; and `src/server/plugins/swagger.ts:11` still titles the API docs "fastify-boilerplate".

**Acceptance Criteria:**
- Given either route's comparison put back to `===`, when the integration suite runs, then that route's new test fails.
- Given the `W/` handling, the comma split or the `*` case removed from `matchesETag`, when the unit spec runs, then it fails.
- Given the existing revalidation tests, when the suites run, then they pass unedited.

## Implementation Notes

- A Sonnet 5.6 worker implemented this. The orchestrator read the whole diff and repeated every check below itself.
- Sabotages, each caught by a named test and then restored:
  - no `W/` handling: "matches the tag weakened by a proxy" and "a list, the tag last";
  - no comma split: the four list rows;
  - no `*` case: "matches the wildcard";
  - both routes back to `===`: the new test in each integration file, and nothing else.
- Node 24.12 joins a repeated `If-None-Match` as `"a", W/"b"`, checked over a real socket.
- `pnpm run check`: pass, with 11 Biome warnings that were there before. Unit tests with `.env` moved aside: 496/496. `pnpm run test:integration`: 883/883. `pnpm run test:e2e`: 12/12 scenarios. Nothing needed a rerun.
- The numbers and sabotages above are from the final code. The integration and e2e suites had also passed in full before the review patches.
- After the review, the same worker made the five patches in the triage log. They touch tests, one comment and one deferred-work wording, not behaviour. The Apache note is a new entry under "Aimed at Epic 8".

## Spec Change Log

## Review Triage Log

Three layers, one pass, all on Opus 5.6 (2026-12-23). The verification-gap layer found no gaps.

| # | Layer | Finding | Verdict | Evidence | Route |
|---|-------|---------|---------|----------|-------|
| 1 | blind | The HEAD half of the missing-page body comparison proves nothing | low | A HEAD body is always `''`. The neighbouring HEAD 404 test compares `content-length` instead | patch |
| 2 | blind | The plain 404 it compares with is never checked, nor that the miss sends no tag | low | Only `miss.statusCode` is asserted. One assertion each closes it | patch (with #1) |
| 3 | blind | "the header sent twice, as Node joins it" is only a list row | low | The row passes a literal string. The joining itself was checked by hand over a socket | patch |
| 4 | blind | `*` inside a list is not pinned | low | It answers 200 with the body, the safe side, but no row holds it | patch |
| 5 | blind | The comment explains comma splitting for our tag only | low | `"a,X,b"` is cut into three pieces, and none equals `"X"`. The comment does not say so | patch |
| 6 | blind | The page's tag is called strong, though two bodies with the same tag differ in `generatedAt` | low | True under RFC 9110 8.8.1, and older than this change. Strong comparison matters only for ranges and `If-Match`, which neither route supports, and the frozen Never forbids changing the tag | reject |
| 7 | blind | ARCHITECTURE does not say that a proxy which rewrites the tag itself still gets a 200 | low | Same cause as #13. A `"X-gzip"` unit row pins the behaviour, and the note for operators goes with #13 | patch (row), defer (note) |
| 8 | blind | The `Last-Modified` reason fits the page better than the feed | low | Its first example, a deleted window, holds for the feed too. The sentence is the owner's approved wording | reject |
| 9 | blind | The patch cites a spec file it does not contain | false | The spec was left out of the review diff on purpose. It is committed with the change | reject |
| 10 | blind | "Found while updating the README" cannot be traced | low | The README change is on its own branch. Naming it is a direct correction | patch |
| 11 | blind | The two integration tests are near copies | low | True, as are the older revalidation tests in the same two files. A shared helper for two callers is more than a direct correction | reject |
| 12 | blind | A failure in `assertPublicHeaders` does not name the case | low | It still names the line and the header. The fix adds a parameter to a helper that each file defines | reject |
| 13 | edge | Behind Apache's `mod_deflate`, which turns `"x"` into `"x-gzip"`, a poller never gets a 304 | medium | Real: Apache documents that its default, `DeflateAlterETag AddSuffix`, prevents 304 answers. The frozen Never excludes it, because Apache's own `NoChange` setting fixes it | defer (note for operators) |

## Verification

**Commands:**
- `pnpm run check` -- expected: pass
- `pnpm run test` with `.env` moved aside -- expected: pass
- `pnpm run test:integration` -- expected: pass
- `pnpm run test:e2e` -- expected: 12 scenarios pass
