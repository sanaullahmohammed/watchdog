---
title: 'Epic 6 close-out PR 8 — an hourly cap on subscribe requests per organization'
type: 'feature'
created: '2026-12-23'
status: 'done'
baseline_commit: '7ab52d60139ecbfedf8968f59b4b632afa25e891'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The subscribe form is bounded per client IP (5 requests an hour) and per address (one email every 10 minutes), but not overall. A caller on many IPs can make the server email any number of strangers, which hurts the sender's reputation. Source: deferred-work.md, "From Story 6.3".

**Approach:** Each organization takes at most 200 subscribe requests an hour, adjustable. Past that, the form answers 429 "try again later" until the hour ends (owner, 2026-12-23).

## Boundaries & Constraints

**Always:**
- The cap is checked after the address is found valid and the organization is found, and before anything about the address is read. So the answer never depends on whether the address is subscribed.
- Every request that gets that far counts, even one that sends no email. If only emails counted, a caller who had used all but one place could tell from the next answer whether an address is subscribed, which DOMAIN rules out.
- An hour starts at an organization's first counted request, and the first request after it ends starts another. A refused request does not extend it. Organizations never share a count.
- The per-IP limit still runs first.
- The first refusal of each hour logs one `warn` that names the organization and never an address.

**Never:**
- No migration and no new dependency. The count is in memory, per api process, as the public stream's caps are: a restart starts a new hour, and two api processes each count their own.
- No server-wide cap: a page under attack must not close every other organization's form. So one limit stays open, and is accepted here: sign-up is open, and someone who creates many organizations gets a cap for each.
- No change to the 202, the per-IP limit, the per-address throttle, confirm, unsubscribe, or the emails people already subscribed receive.

**Approved wording (owner, 2026-12-23)** for ARCHITECTURE:
- 5.4.1, the subscriber routes' paragraph, right after "and boot refuses a subscribe limit looser than the page's.":
  > Each organization also has an hourly cap on subscribe requests (section 5.6).
- 5.6, "The subscribe route", a bullet right after "It applies DOMAIN's per-address throttle.":
  > Each organization takes at most `SUBSCRIBE_MAX_PER_ORG_PER_HOUR` of these requests an hour (default 200), so callers on many IPs cannot make its form email strangers without end (decided 2026-12-23, owner). Past it, every request for that organization answers 429, whatever the address. A request counts even when it sends no email; otherwise the last free place would show whether an address is subscribed. The count is in memory, per api process, as the stream's caps are. No cap spans organizations, so an attack on one page never closes another's form; someone who creates many organizations gets a cap for each.

## I/O & Edge-Case Matrix

| Scenario | Counted this hour | Answer |
|----------|-------------------|--------|
| Under the cap | fewer than the cap | 202, as today |
| A confirmed address takes the last place | one below the cap | 202 and no email; the next request, for any address, is 429 |
| New address, at the cap | the cap | 429 `Too many subscribe requests, try again later`, with the public headers; no row, no email, no event |
| Confirmed or throttled address, at the cap | the cap | the same 429; only `correlationId` differs |
| Another organization | the cap, for the first | 202 |
| Bad address, or unknown slug | the cap | 400, or the uniform 404, as today; neither counts |
| An hour after the first counted request | the cap | 202 |
| The setting is 0, negative or a fraction | | boot fails, naming it |

</frozen-after-approval>

## Code Map

- `src/modules/notification/commands/create-subscriber/create-subscriber.handler.ts:51-56` -- address, slug, organization, then the transaction. The cap goes between the organization lookup and the token. The factory runs once per app, so a cap created there counts per app.
- `src/modules/status-page/queries/open-public-status-stream/public-stream-admission.ts` and its spec -- the pattern to copy: a small synchronous factory with a unit spec. Being synchronous is what stops two requests taking the last place. Modules may not import each other, so the new one lives in this slice.
- `open-public-status-stream.public.route.ts:129-134` -- a cap refusing with `TooManyRequestsException`, with no `Retry-After`.
- `create-subscriber.public.route.ts` -- no change. Its `onSend` already puts the public headers on every answer.
- Only an organization that exists gets an entry, so the map is bounded by the number of organizations.
- `src/config/notification-env.ts:33-50`, `src/config/env.ts:172-180`, `.env.example:93-102` -- the subscribe settings. `notification-env.spec.ts:190-240` has the tables of defaults, minimums and fractions.
- `src/modules/notification/create-subscriber.integration.test.ts` -- reuse `subscribe` (a new IP per request), `seed`, `rowFor`, `mailTo` and `captureLogs`. `:530-556` builds an app of its own. `src/server/realtime/organization-events-access.integration.test.ts:265-279` lowers an `env` value for one test and restores it.

## Tasks & Acceptance

**Execution:**
- [x] `src/config/notification-env.ts` and its spec, `src/config/env.ts`, `.env.example` -- `SUBSCRIBE_MAX_PER_ORG_PER_HOUR`, an integer, default 200, minimum 1, read as `env.subscribe.maxPerOrgPerHour`. `notification-env-mapping.integration.test.ts` proves it reaches that field: the subscribe suite lowers the field itself, so a wrong mapping would pass it.
- [x] `src/modules/notification/commands/create-subscriber/subscribe-admission.ts` and its spec -- the cap, with the clock passed in -- the hour, the separate counts and the first refusal are tested without waiting.
- [x] `create-subscriber.handler.ts` -- take a place or refuse, and log the first refusal.
- [x] `create-subscriber.integration.test.ts` -- the matrix's rows at a lowered cap, in an app of its own.
- [x] `docs/genesis/ARCHITECTURE.md` 5.4.1 and 5.6 -- the approved sentences.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- mark the budget entry under "From Story 6.3" RESOLVED. The cap also bounds the sends in flight, which the entry names. Say what stays open: a caller who creates many organizations gets a cap for each.

**Acceptance Criteria:**
- Given an organization at its cap, when a subscribed address and an unknown one are each submitted, then the two answers differ only in `correlationId`.
- Given the log at `info`, when the cap refuses several requests, then exactly one `warn` names the organization, and no line holds an address.
- Given the existing subscribe suites, when they run, then they pass unedited.

## Implementation Notes

- The handler passes `performance.now()` as the clock: it is monotonic, so a wall clock that steps cannot move an hour's end. The cap is read from `env` once per app.
- The integration tests are a nested suite in `create-subscriber.integration.test.ts`, each with an app of its own. No existing test in that file changed.
- `notification-env-mapping.integration.test.ts`: the spawn helper now takes an expression and variables, so the retention test was rewritten around it; its assertion is unchanged. The new boot test covers the matrix's 0, negative and fraction row.
- The unit run was made with `.env` in place (the session may not move it).

## Spec Change Log

## Review Triage Log

Three layers, one pass, all on Opus 5.6 (2026-12-23). The gaps layer found no gap in the tests.

| # | Layer | Finding | Verdict | Evidence | Route |
|---|-------|---------|---------|----------|-------|
| 1 | blind, edge, gaps | The cap's 429 has no `Retry-After`, and the per-IP limiter's `x-ratelimit-*` headers beside it speak of another bucket | low | True, and as planned: the stream's caps answer the same way (Code Map). The end of the hour is known here, but a command throws no HTTP header, and passing one through both layers is more than "try again later" needs | reject |
| 2 | blind | About 40 IPs can close one organization's form for an hour, and no document says so | medium | Put to the owner before the build, and accepted. The deferred entry now records it | patch (note) |
| 3 | blind | Boot accepts a cap at or below the per-IP limit | low | An operator's own choice; the default is 40 times the per-IP limit | reject |
| 4 | blind, edge | A fixed hour lets almost twice the cap through around its end | low | True of the hour the frozen block defines, and of the per-IP limiter's. The code's comment now says so | patch (comment) |
| 5 | blind | "Bounds the sends in flight" is too strong | low | True: only each organization's | patch (note) |
| 6 | blind | Nothing tests requests racing for the last place | medium | True, and AGENTS.md asks for it. Added: CAP + 3 requests sent at once. A pause put between the check and the count fails it | patch (test) |
| 7 | blind | In ARCHITECTURE 5.4.1, "Its answer" now seems to speak of the organization | low | True. It now reads "The route's answer"; the approved sentence is untouched | patch (one word) |
| 8 | blind | The 429 lacks `no-store` | low | So do the route's 400, 404 and per-IP 429, as before. Nothing caches an answer to a `POST` unasked | reject |
| 9 | blind | The `warn` names neither the cap nor when the form reopens | low | The frozen block fixes what it names. Each refusal also has its own `info` line | reject |
| 10 | blind | The map is not bounded as its comment says | low | True for deleted organizations. Comment corrected | patch (comment) |
| 11 | blind | A request that fails in the database uses up a place | low | "Every request that gets that far counts" (frozen). With the database down, the organization lookup before it fails first | reject |
| 12 | blind | The setting does not reach the Compose api | low | True of every optional setting: the Compose file passes none. Older than this change | reject |
| 13 | blind | Two header comments are out of date | low | True | patch (comments) |

Orchestrator: before the review, one test looked for `@example.`, which no address in its suite contains, so it could not fail; it now looks for the suite's own domain. 18 breaks, each in a copy of the tree, were all caught by the test meant for them.

Full suites, the last two integration runs and the last e2e run after the rebase onto #162: unit 501 of 501 without `.env`, e2e 12 of 12. Integration: one of four full runs passed whole, and the other three each failed one test in `send-queued-email.integration.test.ts`, which this change does not touch. Alone, that file passed six of eight runs. No test failed twice. Both failures that were timed came during a backward jump of this machine's clock, which makes one of about 340 ms every 29 seconds. An email queued a moment earlier was then not due yet, so one was missing each time, and none was ever sent twice. On the final code, each of the 899 tests passed in at least one full run.

The deferred entry from Story 5.13 about the notification cursor was finished by story 6.6 and never marked. It is marked here.

## Verification

**Commands:**
- `pnpm run check` -- expected: passes.
- `pnpm run test`, with `.env` moved aside -- expected: passes.
- `pnpm run test:integration`, then `pnpm run test:e2e` -- expected: both pass.

**Sabotage, by the orchestrator:** each must fail a named test: count only requests that send an email; check the cap after the row is written; share one count between organizations; never start a new hour; let a refusal extend the hour; log every refusal at `warn`.
