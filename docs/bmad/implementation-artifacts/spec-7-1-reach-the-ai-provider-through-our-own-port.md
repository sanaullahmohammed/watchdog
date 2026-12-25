---
title: 'Story 7.1: Reach the AI provider through our own port'
type: 'feature'
created: '2026-12-24'
status: 'done'
baseline_commit: '419193783c4bad627cae049001244ccd29534756'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/docs/bmad/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Every AI feature of Epic 7 needs a language model, and WatchDog cannot reach one yet. A call costs money and carries the owner's key. So the way to the model comes first, and one real call proves it before anything else is built on it (FR25, decision D9).

**Approach:** A new `ai` module holds one interface of our own. Behind it is an adapter for Azure AI Foundry, and a stand-in that answers "AI assistance is not available" on a server without a key. Only the api and the worker ask for the real one, so no test can make a paid call. `pnpm run ai:check`, which only the owner starts, makes the one real call.

## Boundaries & Constraints

**Always:**
- The port is the one in AI.md 2.2, as written. The adapter keeps to AI.md 2.3: one `POST` to `<endpoint>/openai/v1/chat/completions`, the key only in the `Authorization` header, and a body of `model`, `messages`, `response_format` and `max_completion_tokens`. A message goes out as its `role` and `content` only.
- One request, whatever comes back. Node's own `fetch` sends a text a second time when the answer is 421, so the body goes out as a stream, which cannot be sent twice.
- Every failure is one kind of error, `LlmProviderError`. It says what failed, and holds the HTTP status, a code, the request id and the token counts, where known. The code is the provider's `error.code`, the `finish_reason` that ended the answer, or Node's own code for a broken connection. A code or an id that does not look like one, or that contains the key, is left out. The error never has a `cause`, because an error of `fetch` can quote the key.
- The endpoint and the key are set together or not at all, and an empty value counts as unset. The endpoint is an `https` address with nothing after it but one optional slash: the portal's project address, or one that already ends in `/openai/v1`, would fail at every call. So would a key with a space, a line break or a character outside plain ASCII. A refusal names the variable, never its value.
- `AI_CALL_TIMEOUT_MS` is a whole number from 1 to 300,000, by default 45,000. Node gives up by itself after 300 seconds.
- An app holds the unavailable provider unless `buildApp` is asked for the real one. Only `src/api.ts` and `src/worker.ts` ask. A test that starts one of them in a process of its own passes its environment through one helper, which empties the endpoint and the key.
- `ai:check` makes one call, about an incident made up in the code. It prints the deployment, the seconds, the tokens in and out, the request id, and whether the answer had the shape that was asked for. A failed call prints its tokens too, where the answer gave them. It never prints the key, the endpoint, the question or the answer. It ends with an error unless the shape was right.

**Never:**
- No retry, no provider library, no redirect followed.
- No gate, limit, switch, text cleaning or log line for a call: those are stories 7.2 and 7.3. No migration, route, GraphQL or event.
- Nobody but the owner starts `ai:check`: no agent, test, hook or CI job. A sabotage or a rehearsal runs in a copy of the project without `.env`, with a made-up key.
- No change to `docs/genesis/` without the owner.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Good answer | 200, `finish_reason: stop`, JSON in `content`, `reasoning_content` beside it | The parsed value, the token counts and the request id. The reasoning is nowhere in the result | N/A |
| A hint the model rejects | The request gives a `temperature` | The body still has its four fields only | N/A |
| Refused | 201, 204, 400, 401, 404, 421, 429, 500, 503 | One request | `http-status`, with the status, `error.code` and the id |
| Redirect | 301, 302, 303, 307, 308 to a second server | One request, and the second server received nothing | `http-status` |
| Very long answer | 1,000,000 bytes; one byte more; one that never ends | The first is read. The others are refused, and the last is cut off | `too-large` |
| Stopped early | `finish_reason` is `length`, `content_filter` or missing | One request | `finish-reason`, with the reason as the code |
| Nothing in it | No `choices`, or a `content` that is missing, `null`, empty or blank | One request | `empty` |
| Not JSON | The body is HTML, or `content` is a sentence | One request | `not-json` |
| Wrong shape | `output.parse` throws an error that quotes the answer | One request | `wrong-shape`, without the answer |
| Connection trouble | Refused; hung up before or in the middle of the answer; a body that cannot be unpacked | At most one request | `network`, with Node's code if there is one |
| Ended by the signal | Aborted before the call, while it waits, or in the middle of the answer | No request in the first case, one in the others | `aborted` |
| Talkative provider | `error.message` repeats the prompt and the key, and so do `error.code` and the id | Neither is in the error, its stack, or a log line written as the api or the worker writes one | As its kind |
| No AI on this server | The settings are absent, or empty | The api and the worker start | A call throws a 503, "AI assistance is not available" |
| Wrong settings | One of the two is missing; `http://`; a path, a query or a login in the address; not an address; a key with a space | The api and the worker do not start | Names the variable, never the value |
| A key on a developer's machine | A made-up endpoint and key, in the environment and in `.env` | App built as tests build it: unavailable. Asked for the real one: the adapter. Asked for, through the helper: unavailable | N/A |
| The check | Right shape; wrong shape; a failed call; no settings | Exit code 0; 1; 1; 1. One call each, and none without settings | Says what failed, with the tokens where known, or names the missing settings |

</frozen-after-approval>

## Code Map

**Contracts to read:** AI.md 2.0 to 2.3 (the port and the adapter), AI.md 3.1 `IncidentUpdateDraft` (the shape the check asks for), ARCHITECTURE 5.7 last paragraph, ARCHITECTURE 8 (the bullet on the `AZURE_AI_FOUNDRY_*` settings).

**Patterns to reuse:**
- `src/config/notification-env.ts` -- properties in a file of their own, `unsetIfEmpty`, a bare-origin check, and a pure `resolveEmailSettings(raw)` whose errors name variables only. `src/config/env.ts` spreads the properties (`:42`), calls the resolver (`:125`) and exports grouped settings.
- `src/server/build-app.ts:25-28` -- `listen`, the option the new one sits beside. `build-app.ts:57` is the only caller of `createServer` (`src/server/index.ts:114`), which is the only caller of `di` (`:318`). The option passes through both.
- `src/server/di/index.ts:24` -- `emailSender`, registered by hand.
- `src/modules/notification/index.ts` -- the `Dependencies` declaration. The `ai` module needs no action creator yet.
- `src/modules/notification/infrastructure/smtp-email-sender.ts` -- an adapter that takes its settings as arguments and imports no config. `ERROR_CODE` (`:43`) is the pattern for Node's codes.
- `src/shared/exceptions/exceptions.ts` -- `TooManyRequestsException` is the pattern for the 503.
- `src/server/error-logging.ts` `logFailure` and `src/shared/db/sql-debug.ts` `scrubbedLoggerOptions` -- how the api and the worker log an error. Our error's own fields are printed, so do not name one `statusCode`, `severity` or `cause`.
- `src/shared/testing/`: `logs.ts`, `smtp-stub.ts` (`closedPort`), `source-scan.ts` (`parseSource`; its `sourceFiles` skips tests), `worker-process.ts` (a file that is safe to import and does its work only as main).

**Places that start the api or the worker in a test:** `src/shared/testing/worker-process.ts:26` and `:58`; `src/shared/realtime/notify-listener.integration.test.ts:365` and `:458`; `src/shared/db/runtime-role.integration.test.ts:49`; `src/modules/status-page/public-status-stream.integration.test.ts:251`; `src/config/subscribe-limits`, `allowed-cidrs` and `notification-link-secret` `.integration.test.ts:16-17`.

**Two specs that read Compose as text:** `src/config/compose-shared-settings.spec.ts` has `given(service, variable)`, for `docker-compose.yml` only. `src/config/example-secrets.spec.ts:181` takes the fallback of every `${NAME:-fallback}` with a secret's name as an example secret. An empty fallback prints none, so only an empty one is skipped.

**Proven by probe on 2026-12-24, Node 24.12 and 24.24:**
- A text body is sent twice on a 421. A stream with `duplex: 'half'` is sent once for each of the statuses above, and once when the server drops a connection that an earlier call left open. An explicit `content-length` is kept, so nothing is sent in chunks.
- 407 is the one status `fetch` hides: it throws `fetch failed`, so it is a `network` failure. Only a proxy answers with it.
- `redirect: 'manual'` gives the real 3xx status.
- `fetch` reports a broken connection as `fetch failed` or `terminated`, with the code on `cause` (`ECONNREFUSED`, `UND_ERR_SOCKET`, `Z_DATA_ERROR`). A key with a line break is quoted in its message.
- An app can be built, made ready and closed with no database, also from a temporary folder with a `.env` of its own (`TSX_TSCONFIG_PATH` points at ours). The process environment wins over `.env`, an empty value too. Build a second app before the first closes.

**Not to change:** the code of any other module (only the tests listed above), `src/config/auth-env.ts`, migrations.

## Tasks & Acceptance

**Execution:**
- [x] `src/modules/ai/domain/llm-provider.port.ts` -- the port of AI.md 2.2, and `LlmProviderError` with `failure` (the kinds in the matrix), `status?`, `code?`, `requestId?` and `usage?`. The messages are our own fixed texts.
- [x] `src/shared/exceptions/exceptions.ts` -- `ServiceUnavailableException`, 503.
- [x] `src/modules/ai/infrastructure/azure-ai-foundry-provider.ts` -- `AzureAiFoundryLlmProvider`, as in Design Notes. Its settings are a `#private` field, so printing the object shows no key.
- [x] `src/modules/ai/infrastructure/unavailable-provider.ts` (+ `.spec.ts`) -- `UnavailableLlmProvider`.
- [x] `src/shared/testing/llm-stub.ts` -- a local HTTP server that keeps each request (method, path, headers, body) and answers as a test tells it.
- [x] `src/modules/ai/infrastructure/azure-ai-foundry-provider.spec.ts` -- every row of the matrix up to "Talkative provider", against the stub. Each asserts the whole error (`failure`, `status`, `code`, `requestId`, `usage`, no `cause`) and the number of requests.
- [x] `src/config/ai-env.ts` (+ `.spec.ts`), `src/config/env.ts` -- the four settings, a pure `resolveAiSettings(raw)`, and `env.ai` = `{ foundry?: { endpoint, apiKey, deploymentName }, callTimeoutMs }`. The spec also loads the real `env.ts` in a child process, from a temporary folder with its own `.env`: it loads without the settings and with empty ones, and stops on each wrong one.
- [x] `src/server/build-app.ts`, `src/server/index.ts`, `src/server/di/index.ts`, `src/modules/ai/index.ts`, `src/api.ts`, `src/worker.ts` -- `realAiProvider`, off by default, and `llmProvider` in the container.
- [x] `src/shared/testing/llm.ts` (+ `.spec.ts`) -- the fake provider. It keeps every request, hands what the test answers to `output.parse`, and fails as the adapter does when that throws or the signal ends.
- [x] `src/shared/testing/child-env.ts` -- `withoutAiKey(env)`, used in every place listed above.
- [x] `src/server/real-ai-provider.spec.ts` -- the row "A key on a developer's machine", in child processes; and four source checks, which name the file at fault: only `src/api.ts` and `src/worker.ts` ask for the real provider, and both do; only the wiring, `src/ai-check.ts` and the adapter's own spec import the adapter; in a test or a test helper that names `src/index`, `startApi` or `startWorker`, every child process gets its `env` from `withoutAiKey`, and only `worker-process.ts` calls one of the two itself; nothing but the one script in `package.json` runs `ai:check` or `src/ai-check.ts` (the other scripts, workflows, hooks, Docker files and tests).
- [x] `src/ai-check.ts` (+ `.spec.ts`), `package.json` -- `runAiCheck({ foundry, callTimeoutMs, createProvider, print })` and a `main` that runs only when the file is started. It loads `@/config` inside `main`, so a wrong setting prints as one plain line.
- [x] `docker-compose.yml`, `docker-compose.backplane.yml`, `.env.example`, both Compose specs -- all four settings to `api` and `worker`, with 45000 as the default time. The backplane file sets the three `AZURE_AI_FOUNDRY_*` to `''` for both.
- [x] `README.md` -- the script, and the `ai` folder. `AGENTS.md` -- that `ai:check` is paid and the owner's alone; that `docker compose config` prints the key; the helper; the 421 trap.

**Acceptance Criteria:**
- Given `.env` moved aside, when `pnpm run test` runs, then it passes.
- Given a made-up key, and an `https` server on this machine as the endpoint, when the unit, integration and end-to-end suites run, then that server receives no connection. And an adapter with the same settings does reach it, so the proof is not empty.
- Given made-up values in the shell, when `docker compose config` reads both stacks in a copy without `.env`, then the normal stack gives them to `api` and `worker` only, and the backplane stack gives both empty ones.
- Given the owner's run of `pnpm run ai:check`, when the story is finished, then Implementation Notes hold its date, seconds and tokens, and AI.md 2.0 and the 45 seconds are confirmed, or corrected with the owner.
- Given each promise of this spec, when it is broken on purpose, then its test fails, and Implementation Notes say which break was caught (Constraint 11).

## Implementation Notes

Decisions the spec left open:

- The endpoint is kept as its origin, so a capital in the host or a `:443` is accepted and normalized.
- `x-request-id` is also used when `apim-request-id` is there but does not look like an id.
- A failure after the answer began holds status 200 and the request id. A refusal whose body cannot be read, even because the signal ended, stays `http-status`.
- The default deployment is set in `resolveAiSettings`, not in the schema, because Compose passes an empty value.
- The check accepts extra fields in a draft. It validates with `assertMatchesSchema`.
- `child-env.ts` also holds `runFromOwnFolder`, which `ai-env.spec.ts` and `real-ai-provider.spec.ts` share.
- The source checks also refuse the option's name outside the api, the worker and the wiring.

Surprises:

- `real-ai-provider.spec.ts` leaves itself out of its own source checks. It asks for the real provider in a child without the helper, to prove that the helper is what stops it.
- Ending the call was not enough to test `AI_CALL_TIMEOUT_MS`: tripling the limit still passed. The spec now checks the number given to `AbortSignal.timeout`.

Breaks tried on 2026-12-24, in a copy without `.env`. Each made its spec fail.

- Adapter: body sent as bytes; temperature or the whole message sent; key in the body; redirect followed; any 2xx taken; a second request; cap off by one or gone; `finish_reason` not read; blank content taken; `parse` error passed on; a `cause`; key or odd text kept in a code or id; provider's error text kept; settings not private; abort read as network; no signal; `x-request-id` not read; bad token count kept.
- Unavailable and fake: another message; the fake not ending with the signal.
- Settings: one of the two allowed; `http`, a path or a login allowed; a space in the key; a refusal quoting the key; no default deployment; no longest time; another default time; `env.ts` not resolving.
- Real provider: asked by default; option ignored; api or worker not asking; a test or helper asking; a test importing the adapter; each kind of spawn without the helper; a test calling `startWorker`; the helper dropping the variables instead of emptying them.
- `ai:check`: run by a script, CI, the hook or a test; imported by the api; exit 0 on a wrong shape or a failure; key, endpoint, question, answer or a foreign error printed; two calls; a call without settings; fewer output tokens; another time limit; no tokens on a wrong shape; `main` on import.
- Compose: worker without the key; `migrate` with it; backplane not emptying it; a key as a fallback.
- Closed afterwards: `x-request-id` taken first; `promisify(execFile)`, `require`, `import()` or a namespace taken apart, in a test that names an entrypoint.
- After review: a Node code cut at 32; a refusal read without the cap or outside its `try`; a bad first id hiding the second; the fake without the id; a hung child; and, in any test that mentions `child_process`, a spawn without the helper or another import form.
- Token counts on a failure: counts not read, dropped, or given to a refusal; `ai:check` not printing them, or printing them when there are none; the fake without them.

A second round, on the final code: 137 breaks in copies without `.env`, all caught. They include every place that starts a process without the helper, one by one.

Checked on the final code, 2026-12-25, with `gpt-6-luna` as the default:

- `pnpm run check`; 694 unit tests, and the same 694 in a copy without `.env`; 974 integration tests; 12 end-to-end scenarios; `test:compose`; `auth:schema:check`. All pass. The unit suite takes 13.5 seconds, 11.2 before this story.
- A made-up key, with an `https` server on this machine as the endpoint: the unit, integration and end-to-end suites opened no connection to it. An adapter with the same settings did reach it.
- `/proc/<pid>/environ` during the integration suite: the 10 processes started from `src/index.ts`, the 12 scoped workers and the 15 healthchecks held an empty endpoint and key.
- `docker compose config` with made-up values: the normal stack gives them to `api` and `worker` only, and the backplane stack gives both empty ones. Its running containers held empty ones too.
- `src/ai-check.ts`, started in such a copy against an `https` stand-in: a right shape exits 0. A wrong shape, a 401, a `length` stop, a time limit, no settings, `http` and a missing key exit 1. One request each, or none without usable settings. The key, the endpoint, the question and the answer were never printed.

The real call: made by the owner on 2026-12-25 with `pnpm run ai:check`, once.

| Deployment | Seconds | Tokens in | Tokens out | Request id | The shape asked for |
|---|---|---|---|---|---|
| `gpt-6-luna`, Global or Data Zone not known | 4.2 | 313 | 367 | `ef539133-c606-40f9-8235-b34620ff726e` | yes |

- It proves the route, the key in the `Authorization` header, JSON mode with this model, the token counts, and that one of the two request id headers is there. It cost about $0.0002.
- The owner decided on 2026-12-24 that `gpt-6-luna` replaces `DeepSeek-V4-Flash` as the default if the call works, and on 2026-12-25 that the 45 seconds stay (D12 and D13 in `epic-7-open-decisions.md`). The default in the code changed. So did AI.md 2.0 and 4.4, ARCHITECTURE 5.7 and `epics.md`, in 19 places, with words the owner approved from a was/is-now file.
- At the call's speed, 87 tokens per second, 45 seconds are enough for about 3,900 tokens. The gate allows 8,000.
- Read on 2026-12-24, in Microsoft's [model list](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure), [reasoning page](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning) and [retirement schedule](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/model-retirement-schedule), and [OpenAI's page](https://developers.openai.com/api/docs/models/gpt-6-luna): version 2026-09-22, generally available, retires 2028-03-11. It takes Chat Completions and structured outputs, 922,000 tokens in and 128,000 out, and reasons at `medium` unless told otherwise. Neither maker's page says by name that it takes JSON mode. The call shows that it does.
- Price per million tokens on 2026-12-24, from [Azure's price list](https://prices.azure.com/api/retail/prices): $0.10 in and $0.50 out for a Global deployment, $0.11 to $0.12 and $0.55 to $0.60 for a Data Zone one.
- Microsoft names [two forms of the address](https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle) for `/openai/v1`: `services.ai.azure.com` and `openai.azure.com`. A third form, `cognitiveservices.azure.com`, is not among them, so the owner was advised to use the first.

## Spec Change Log

- 2026-12-24, review pass 1, findings 1, 2, 18 and 19 (intent gap). The approved text let a failed call report its status, code and id only, so the tokens of a call that was paid for and then failed were lost, and ARCHITECTURE 5.7 wants them in the log line of every call. **The owner decided that a failed call reports its tokens too.** Changed: two sentences and one row of the frozen block, two tasks, and, with the owner's approval of the words, one sentence in AI.md 2.3 and one line of the story in `epics.md`. The code was kept, not derived again, because the decision only adds a field. Keep: only numbers are added, and no text of the provider.

## Review Triage Log

Pass 1, three reviewers (Opus 5.6): blind hunter, edge cases, verification gaps.

| # | From | Finding | Verdict | Evidence | Route |
|---|---|---|---|---|---|
| 1 | blind | Token counts are lost on a failed call that was paid for | medium | Real. `usageOf` runs only for a good answer, so `finish-reason`, `empty`, `not-json` and `wrong-shape` lose counts that were read. ARCHITECTURE 5.7 wants the token counts in the log line of every call, but the epic's words are that the error holds the status, the code and the id "and nothing else from the provider". Two readings. | intent_gap: the owner decides |
| 2 | blind | `ai:check` prints no tokens when the model stops early | medium | Real, and the same cause. At 8,000 tokens the owner would pay for the largest call and see no count, and the story could not record one. | with #1 |
| 3 | blind | The pattern for Node's codes drops codes of more than 32 characters | low | Real. `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` has 33 and is dropped (probe). It is what a proxy that opens TLS gives. | patch: 64. defer: `smtp-email-sender.ts:43` has the same limit, from story 6.2 |
| 4 | blind | A server without AI will log its expected 503 at `error`, with a stack | low | Real once a route uses the port. Nothing calls it yet, and the gate of story 7.3 refuses such a call before the provider is reached. | defer: story 7.3 decides how that refusal is logged |
| 5 | blind | Nothing at boot says whether AI is on | low | True, and new behaviour that no document asks for. A half-set pair stops the boot, and a call says that AI assistance is not available. | reject |
| 6 | blind | `AZURE_AI_FOUNDRY_DEPLOYMENT` is not checked: a blank or a space around the name is accepted | low | Real, but `.env` files are trimmed, so it takes quotes or a shell. The call then fails with the provider's own code, which the check prints. | reject: unlikely, and the fix adds a rule |
| 7 | blind | An empty `AI_CALL_TIMEOUT_MS` stops the boot, although `.env.example` says that empty counts as unset | low | Real (probe: `must be integer`). The sentence meant the endpoint and the key. | patch: the sentence says so |
| 8 | blind | The longest time allowed equals Node's own limit, so the two race | false | Measured on 2026-12-24: `fetch` gives up after 300.8 seconds, and the signal ends the call at 300.0. The frozen block sets the number. | reject |
| 9 | blind | The rehearsal rule in `AGENTS.md` does not work as written: the check needs the other settings too | low | Real. It stops with a plain line that names the missing variable. | patch: it names `MADE_UP_SETTINGS` |
| 10 | blind | No test runs `main` in `src/ai-check.ts` | low | True. The epic says "no test and no CI job runs it", so the intent excludes such a test. The rehearsal ran it in 8 cases, with the exit codes and lines of the matrix. | reject |
| 11 | blind | The comment that config's refusals never quote a value is false | low | Real: `allowed-cidrs.ts:61`, `notification-env.ts` and `worker-intervals.ts` quote theirs. None quotes a secret. | patch: the comment |
| 12 | blind | The fake provider differs from the adapter | low | Real for `wrong-shape`, which lacks the request id. The rest is as planned: it keeps every request it was given, and what a test answers is the test's own. | patch: the request id |
| 13 | blind | The guard looks only at test files that name `src/index`, `startApi` or `startWorker` | medium | Real. A test that starts `dist/index.js` or `join('src', 'index.ts')` passes it, although the epic says that a spec fails on a test that starts one without the helper. | patch: it looks at every test that uses `child_process`, with three exceptions |
| 14 | blind | A refusal whose body stalls is not bounded and not tested | low | Bounded by the call's own signal. A limit of its own would be one more rule for an optional code. Not tested: see #30. | reject the limit; the test with #30 |
| 15 | blind | `runFromOwnFolder` handles its own failures poorly | low | Real. A child that is killed for hanging gives `code: null`, and the "stops on" cases accept that. | patch: `spawn`'s own `timeout`, and exit code 1 is expected |
| 16 | blind | The unit suite starts about 23 more processes | medium | Real, and worse than claimed: 11.2 seconds before the story and 29.2 with it, twice measured, at every commit. | patch: one child process for each kind of refusal, and the two app builds at the same time |
| 17 | edge | Node's codes of more than 32 characters are dropped | low | As #3. | with #3 |
| 18 | edge | A 200 that fails loses its token counts | medium | As #1. | with #1 |
| 19 | edge | The check shows no tokens for a paid call that failed | medium | As #2. | with #1 |
| 20 | edge | A provider's code such as `constructor` would confuse the REST error handler | low | Real in `error-handler.ts:34`, for any error with such a code, and older than this story. Azure sends no such code, and the gate of story 7.3 catches this error before a route does. | reject: unlikely |
| 21 | edge | A byte order mark at the start of the answer makes it `not-json` | low | Real (probe), but JSON on a network must not have one (RFC 8259, 8.1), and nothing shows that Azure sends one. | reject: unlikely |
| 22 | edge | The deployment's name may be blank or have spaces | low | As #6. | reject |
| 23 | edge | `AI_CALL_TIMEOUT_MS=` stops the boot | low | As #7. | with #7 |
| 24 | edge | The check may print a setting's value, against its comment | low | As #11. | with #11 |
| 25 | edge | A test that starts the server in another way is not looked at | medium | As #13. | with #13 |
| 26 | edge | A test that hands the script's name to another file's helper passes with nothing checked | medium | Real: with no use of `child_process` in the file, there is nothing to check. | with #13: the helper's file is looked at |
| 27 | edge | A second `env`, or a spread after it, would win over the helper's | low | Real for a test written that way. None is. | reject: unlikely, and the fix adds a rule |
| 28 | edge | The 60-second timer stays when a child cannot start | low | As #15. | with #15 |
| 29 | edge | The fake's `wrong-shape` lacks the request id | low | As #12. | with #12 |
| 30 | gaps | The cap and the failure handling on a refusal's body are untested | medium | Filed with its evidence: reading the body without the cap, or outside the `try`, passes every test. | patch: three cases |
| 31 | gaps | No test runs `main` in `src/ai-check.ts` | low | As #10. | reject |
| 32 | gaps | The step from a bad `apim-request-id` to `x-request-id` is untested | low | Filed with its evidence. | patch: one case |
| 33 | gaps | The comment on config's refusals is false | low | As #11. | with #11 |

## Design Notes

**The request.** `messages` and the rest are built before the `try`; the headers inside it, because a bad header throws.

```ts
const body = Buffer.from(JSON.stringify(payload));
const response = await fetch(`${endpoint}/openai/v1/chat/completions`, {
  method: 'POST',
  redirect: 'manual',
  signal: request.signal,
  headers: { authorization, 'content-type': 'application/json', 'content-length': String(body.byteLength) },
  body: new Blob([body]).stream(), // a text would be sent again on a 421
  duplex: 'half',
});
```

**The answer.** Status first: anything but 200 is `http-status`, and its body is read only for `error.code`, as far as that works. Then the size, counted on the unpacked bytes as they arrive; past the cap the stream is cancelled. Then JSON, `choices[0]`, `finish_reason`, `content`, JSON again, `output.parse`. A caught error is `aborted` if the signal has ended, otherwise `network`. A body that is not used is cancelled.

**What may be kept.** A provider's code: `/^[A-Za-z0-9_.-]{1,64}$/`. A request id: the same characters, up to 128. Node's codes: the shape of `ERROR_CODE`, but up to 64 characters, because `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` has 33. Token counts: whole numbers from 0, otherwise left out.

**The request id.** Microsoft does not document its header. Its support asks for `apim-request-id`, and `x-request-id` is the second choice. The check prints the id, and the real call printed one.

**The check.** It asks for `IncidentUpdateDraft` with 8,000 output tokens, the most the gate will allow, so its time says something about the 45 seconds. `AI_CALL_TIMEOUT_MS` ends it, as it will end the gate's calls. Its `parse` accepts any JSON and notes whether the shape was right, so the tokens are printed for a wrong shape too. Seconds come from `performance.now()`, because the clock on the owner's machine steps backwards. Its spec empties the endpoint and the key in its own process and only then imports the file: if `main` ever ran on import, no paid call would follow.

## Verification

**Commands:**
- `pnpm run check`, `pnpm run test` (also with `.env` moved aside), `pnpm run test:integration`, `pnpm run test:e2e`, `pnpm run auth:schema:check`, and `pnpm run test:compose` on the `watchdog-backplane` stack -- expected: all pass.

**Manual checks:**
- Every sabotage, in a copy without `.env`.
- The start of `src/ai-check.ts`, which no test runs, once in such a copy, with a made-up key and an `https` server on this machine.
- `/proc/<pid>/environ` of an api and a worker that the integration suites start, with a made-up key in the shell: no key.
