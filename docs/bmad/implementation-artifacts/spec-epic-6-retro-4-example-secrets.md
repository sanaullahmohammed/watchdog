---
title: 'Refuse the example secrets outside this machine'
type: 'bugfix'
created: '2026-12-24'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
context: []
baseline_commit: 'ae915335ea2c1f2a294f007a25a288aefac28899'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** WatchDog starts with the example secrets printed in this repository if an operator forgets to set their own, so anyone could sign unsubscribe links or sessions (`deferred-work.md`, story 6.4). A check for `NODE_ENV=production` would protect no one, because Compose sets `development`.

**Approach:** Two parts, because each covers what the other misses. `api` and `worker` refuse to start with an example secret when their address is not this machine. And Compose opens its ports to the same machine only, because its address stays `localhost` even on a public server.

## Boundaries & Constraints

**Always:**
- The example secrets are the values of `BETTER_AUTH_SECRET`, `NOTIFICATION_LINK_SECRET` and the password in `DATABASE_URL` as this repository prints them.
- "This machine" is `localhost`, `127.0.0.1` or `[::1]`, on any port. Both `BETTER_AUTH_URL` and the resolved `PUBLIC_BASE_URL` count.
- The error names the variables and never quotes a value.
- A new example secret in `.env.example` or `docker-compose.yml` fails a test until the check knows it.
- `ARCHITECTURE.md` section 8 changes first, with exactly these two bullets after the one about `WATCHDOG_APP_PASSWORD`:
  - "Every published port is bound to `127.0.0.1`, so only the machine the stack runs on can reach it (decided 2026-12-24, owner). The passwords and secrets this file falls back to are printed in the repository."
  - "`api` and `worker` refuse to start with one of the repository's example secrets when `BETTER_AUTH_URL` or `PUBLIC_BASE_URL` names another host than `localhost`, `127.0.0.1` or `[::1]` (decided 2026-12-24, owner; `src/config/example-secrets.ts`). The secrets are `BETTER_AUTH_SECRET`, `NOTIFICATION_LINK_SECRET` and the password in `DATABASE_URL`. The error names the variables and never quotes a value."

**Never:**
- No refusal while both addresses are local: the first start after cloning keeps working.
- No check in `auth-env.ts`, which the Better Auth CLI loads on its own.
- No new setting, and no way to switch the check off.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Fresh clone | Example secrets, local addresses | Starts | N/A |
| Own secrets | Public address | Starts | N/A |
| Forgotten secret | One example secret, public `PUBLIC_BASE_URL` or `BETTER_AUTH_URL` | Does not start | Names the secret's and the address's variable |
| Several forgotten | All three examples, public address | Does not start | Names all three at once |
| Other spellings of local | `http://127.0.0.1:3100`, `http://[::1]:3000`, `http://LOCALHOST` | Local | N/A |
| Look-alikes | `http://localhost.example.com`, `http://127.0.0.1.example.com` | Not local | As a forgotten secret |
| Compose on a public server, unchanged | Example secrets, `localhost` | Starts, and no port answers from outside | N/A |

</frozen-after-approval>

## Code Map

- `src/config/env.ts` -- calls `assertWorkerIntervals(env)` and its siblings after loading, then `resolveEmailSettings(env)`, which returns `publicBaseUrl`. The new call goes after it.
- `src/config/worker-intervals.ts` and its spec -- the pattern to copy: a pure function that throws, naming variables.
- `src/config/notification-link-secret.integration.test.ts` -- starts a process to load the config; dotenv does not override a variable already set.
- `docker-compose.yml` -- ports at lines 19, 33, 34 and 74. `docker-compose.backplane.yml` already publishes `127.0.0.1:3100:3000`.
- `.env.example` -- the example values. `POSTGRES_PASSWORD` and `DBMATE_DATABASE_URL` belong to the owner role, which `api` and `worker` never see.
- `src/shared/testing/mailpit.ts` and `SMTP_HOST` use `localhost`, which can resolve to `::1` first; a port on `127.0.0.1` answers only IPv4.

## Tasks & Acceptance

**Execution:**
- [x] `docs/genesis/ARCHITECTURE.md` -- the two bullets above.
- [x] `src/config/example-secrets.ts` -- the values and `assertNoExampleSecrets`.
- [x] `src/config/example-secrets.spec.ts` -- the matrix; every example in `.env.example` and `docker-compose.yml` is known, the owner's aside; every published port starts with `127.0.0.1:`.
- [x] `src/config/env.ts` -- the call. An integration test starts the real config both ways.
- [x] `docker-compose.yml` -- the four ports.
- [x] `README.md`, `.env.example` -- one sentence each: what to set before using another address.
- [x] `docs/bmad/implementation-artifacts/deferred-work.md` -- remove the entry this closes.

**Acceptance Criteria:**
- Given the new ports, when the email and database suites run against them, then they pass: `localhost` still reaches both.
- Given the `watchdog-backplane` stack, when `pnpm run test:compose` runs, then it passes with the example secrets.

## Implementation Notes

**Decisions**
- "The example secrets" are the values in `.env.example` and `docker-compose.yml`. The test values in `.github/workflows/ci.yml` are printed too but are not refused: no setup falls back to them.
- The database password is read from the URL's authority as postgres.js reads it (percent-decoded, a host list allowed). `PGPASSWORD` and a URL with no password are not looked at.
- An address that does not parse as a URL counts as not local.
- The check gets the variables as they are set. An unset `PUBLIC_BASE_URL` is `BETTER_AUTH_URL`'s origin, so `BETTER_AUTH_URL` decides alone, and the error names only what the operator set. What is refused is the same as with the resolved value.
- One set of examples is checked for all three variables, so an example under another name is refused too.
- The README has five sentences instead of one, and the deferred entry is marked RESOLVED instead of removed (Review Triage Log #1, #4, #9 and #10).
- The spec's scan treats a name holding `SECRET`, `PASSWORD`, `TOKEN` or `_KEY`, or any URL with a password, as a secret. A secret under another kind of name would not be found. There is no YAML dependency, so the files are read as text; the port and secret counts keep the scan from passing on nothing.
- The port test covers `docker-compose.backplane.yml` too.

**Sabotage.** 30 breaks in throwaway copies, one at a time, each caught by the test meant for it: 12 in the check itself, 3 in what `env.ts` passes on, 4 for findings #7, #17 and #21 and an empty `PUBLIC_BASE_URL`, 7 ports opened, and 4 example secrets added or changed.

**In Docker**, in Compose projects of their own, removed afterwards:
- `docker compose config` shows `127.0.0.1` on every published port of both files.
- The built image, with the example secrets and a public `PUBLIC_BASE_URL`: `api` and `worker` both exit 1, name the three secrets and quote none. With a local address, or with own secrets, both get past the check.
- A fresh stack answers on `localhost` and refuses the machine's network address, for Postgres, SMTP and the inbox. The stack from before this change answers there.
- Where `localhost` means `::1` first (simulated), nodemailer and postgres.js go on to `127.0.0.1`.
- The README's advice on passwords: with a new `WATCHDOG_APP_PASSWORD` on an existing volume, the new password is refused and the old one works. After `alter role` it is the other way round.
- `pnpm run test:compose`: 2 of 2. `api` and `worker` were healthy with the example secrets and `localhost`.

**Runs**, on the finished code: unit 558 of 558 without `.env`, integration 953 of 953, end to end 12 of 12, `pnpm run check` and `pnpm run auth:schema:check`. On the closed ports again: integration 953 of 953, end to end 12 of 12. All on the first try.

## Spec Change Log

## Review Triage Log

Three reviewers (Opus 5.6): blind hunter, edge cases, verification gaps.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | blind | Under Compose, a public address in `.env` never triggers the refusal, although the README says so | medium | Real. `docker-compose.yml` fixes both addresses, on master too, and the frozen Approach relies on that. The README and `.env.example` promised too much. | patch: both texts now say that Compose sets the addresses itself. defer: passing them through is a new entry for Epic 8 |
| 2 | blind | `worker` gets no `BETTER_AUTH_URL` in Compose, so it starts while `api` refuses | low | Real, on master too. The refusal of `api` leads to `.env`, which gives both the same secrets. | with #1 |
| 3 | blind | A local or forgotten address passes, even with `NODE_ENV=production` and `HOST=0.0.0.0` | medium | Real, and decided: "No refusal while both addresses are local" is in the frozen block. Compose closes its ports for this case; a server without Compose is not covered. | reject: the intent excludes it. Recorded as accepted in `deferred-work.md` |
| 4 | blind | The deferred entry was deleted, although it asked for more than was built | low | Real. The file marks closed entries as RESOLVED and names what stays open. | patch: the entry is back, marked RESOLVED, with the accepted rest |
| 5 | blind | Deleting the entry leaves a stale pointer in the section on story 6.4 | low | Real for that pointer. The retrospective's line numbers are of its date, and `sprint-status.yaml` follows with item 6. | with #4 |
| 6 | blind | `BETTER_AUTH_URL=localhost:3000`, without a scheme, is called "another host than localhost" | low | Real, only when `PUBLIC_BASE_URL` is set too. Otherwise an earlier check names the address. | patch: the message now asks for an address "on this machine, such as http://localhost:3000", true in both cases |
| 7 | blind | The error names `PUBLIC_BASE_URL` when only `BETTER_AUTH_URL` is set | low | Real, and it is the usual case: `.env.example` has `PUBLIC_BASE_URL` commented out. | patch: an unset one is not named. What is refused stays the same |
| 8 | blind | A password from `PGPASSWORD` is not seen, although the comment says "as postgres.js reads it" | low | Real for the comment. The approved words are "the password in `DATABASE_URL`", and nothing here sets `PGPASSWORD`. | patch: the comment says "from the URL" |
| 9 | blind | The README does not mention the owner role's example password | medium | Real. Who follows it keeps a printed password on a role that bypasses row-level security. | patch: `POSTGRES_PASSWORD` is in the list |
| 10 | blind | A password such as `ab/cd` breaks `DATABASE_URL`, because Compose does not escape it | medium | Real: `new URL` throws, and the error does not mention the password. | patch: the README names the characters to use |
| 11 | blind | CI's test secrets and the seed's password are accepted | low | True, but no one gets them by forgetting. They must be copied, or the seed run, on purpose. | reject |
| 12 | blind | The test does not look for secrets in `docker-compose.backplane.yml` | low | True. It is a test stack on a local port, and the frozen block names the two files to watch. | reject |
| 13 | edge | Same as #3 | medium | See #3. | reject, with #3 |
| 14 | edge | Same as #1 | medium | See #1. | with #1 |
| 15 | edge | Same as #2 | low | See #2. | with #1 |
| 16 | edge | Same as #8 | low | See #8. | with #8 |
| 17 | edge | An example set under another name is accepted, such as the link secret as `BETTER_AUTH_SECRET` | low | Real, reproduced. | patch: one set of examples, checked for all three. It is also shorter |
| 18 | edge | Same as #6, and an empty `BETTER_AUTH_URL` | low | See #6. The new message is true for an empty one too. | with #6 |
| 19 | edge | Same as #10 | medium | See #10. | with #10 |
| 20 | edge | Claim: the two parts "each cover what the other misses" | low | Neither covers a server without Compose whose addresses are local. See #3. | reject, with #3 |
| 21 | gap | The host-list test also passes when reading the password crashes | medium | Pre-verified. With `new URL` as the reader all 24 tests passed, and an own password with a host list then stopped the boot. | patch: only the refusal's own message counts as a refusal, and an own password with a host list must be accepted |
| 22 | gap | Same as #1 | medium | See #1. | with #1 |
| 23 | gap | Same as #2 | low | See #2. | with #1 |

## Verification

**Commands:**
- `docker compose config`, from the main folder -- expected: `host_ip: 127.0.0.1` on every published port.
- `pnpm run check`, `pnpm run test:unit` without `.env`, `pnpm run test:integration`, `pnpm run test:e2e`, `pnpm run test:compose` -- expected: all pass.
- Sabotage, one at a time: each secret left out of the check, each address left out, look-alikes accepted, one port opened again, the call removed from `env.ts` -- expected: each fails the test meant for it.
