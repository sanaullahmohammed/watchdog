# Epic 7 Context: AI assistance

<!-- Compiled from planning artifacts. Edit freely. Regenerate with compile-epic-context if planning docs change. -->

## Goal

Members get drafts of incident updates, postmortems and weekly digests, suggested impact and services, and answers to plain-language questions. AI only drafts and suggests; a person approves everything customers see (FR22–FR25).

## Stories

- 7.1 Provider port and Azure adapter
- 7.2 Switch AI on
- 7.3 One gate for every call
- 7.4 Draft an incident update
- 7.5 Suggest impact and services
- 7.6 Post a drafted update
- 7.7 Draft a postmortem
- 7.8 Save and read a postmortem
- 7.9 Read drafts again
- 7.10 Ask about uptime
- 7.11 Ask about incidents and maintenance
- 7.12 Weekly digest on request
- 7.13 Monday digest
- 7.14 Delete old drafts and counts

## Requirements & Constraints

- Off per organization until any member switches it on; the Monday digest has its own switch, on only while AI is on. Nothing else starts AI.
- REST and GraphQL, same fields; no UI.
- Never sent: organization name; user names, ids, emails; subscriber data; monitor target or configuration; check error text or payloads (codes only). No text a stranger can write reaches a prompt.
- Instructions are fixed system-message text; stored or typed text goes in the user message, marked as data. Ids not given are dropped. Every list, number and answer comes from WatchDog's rows. No SQL from questions; questions and answers are not stored.
- Never log a prompt, question, answer, key or provider error text.
- Digests are never emailed or published; postmortems are members-only.
- Tests use the fake provider; CI holds no key. `pnpm run ai:check` is the only real call, run by a person. Only `src/api.ts` and `src/worker.ts` ask for the real provider; test-spawned api/worker processes get an empty endpoint and key.
- Break each promise, see its test fail, record it.

## Technical Decisions

**Provider.** Port method `completeStructured` only. Azure adapter: Node `fetch` (no library, no retry), `POST <endpoint>/openai/v1/chat/completions`, bearer key, body exactly `model`, `messages`, `response_format` (`json_object`), `max_completion_tokens`. Never returns `reasoning_content`. Failures keep only status, provider code, request id, and the token counts where the answer gave them (owner, 2026-12-24). Settings `AZURE_AI_FOUNDRY_ENDPOINT` (https), `_API_KEY` (both or neither; empty is unset), `_DEPLOYMENT` (default `gpt-6-luna`), via `src/config` and Compose; backplane stack gets empty values.

**Gate** (only caller of the provider, spec-enforced), in order: unconfigured → 503; organization off → 409 (read each call); clean emails, URL credentials, tokens/keys; prompt >40,000 UTF-8 bytes, >8,000 output tokens, or inside a tenant transaction → 500, logged `error`; count; send with no transaction open; one log line. Clean before trimming to fit.

**Limits.** `AI_DAILY_CALLS_PER_PERSON` 20, `AI_DAILY_CALLS_PER_ORGANIZATION` 40, `AI_DAILY_CALLS_TOTAL` 100 (each ≥1); `AI_CALL_TIMEOUT_MS` 45,000. UTC day; all three counts raised atomically or none; failed calls stay counted. The Monday digest counts as `worker` (half of total, rounded up) instead of a person.

**Caller answers.** 503 "AI assistance is not available" (unconfigured, provider failure, timeout, filtered, unusable); 409 not switched on, nothing to draft, or week uptime incomplete (not counted); 429 names the limit and midnight UTC, REST adds `Retry-After`. One AI mutation per GraphQL operation. On shutdown the api aborts waiting calls; the worker waits for its call.

**Tables** (`ai` owns): `ai_settings`; `ai_drafts` (kind `incident_update`, `postmortem`, `weekly_digest`; unique `(id, incident_id, org_id)`; no `UPDATE` grant); `ai_usage` (scope `person`, `worker`, `organization`, `server`; **no `org_id`, no RLS**); `ai_digest_progress`. All but `ai_usage` have forced RLS.

**Approval.** The `incident` module accepts drafts: optional `aiDraftId` on post update, transition and save postmortem, stored as unique `ai_draft_id` in the same transaction. Needs a person and non-blank text (400). Unknown, other-org or just-deleted draft 404; used, other incident or kind 409. `postmortems` is `incident`-owned, append-only, newest by `sequence`, only for confirmed `resolved` incidents, emits no event.

**Events** (admin-only, not bridged, ids only, after commit): `ai.incident_update_drafted`, `ai.postmortem_drafted`, `ai.weekly_digest_drafted`, `ai.nl_query_answered`.

**Caps.** Update message ≤4,000 chars, latest 20 public entries, note ≤2,000. Postmortem texts ≤4,000, ≤50 timeline lines, ≤20 follow-ups. Question ≤500 chars, ≤10 service names, 50 source rows, 400 days, default 90. Digest: UTC Monday–Sunday, ended, began ≤400 days ago, lists ≤50, empty week makes no call.

**Monday digest.** Fourth worker loop, `AI_PASS_INTERVAL_MS` 60,000 (below `WORKER_PASS_OVERDUE_MS`; with AI configured, interval plus timeout leaves ≥10 s below it). Due: switched on before the latest week ended, uptime refreshed through Sunday, one hour past week end. One call per pass, ≤5 s beside it, oldest organizations first, resuming. ≤3 tries (≥1 h, then ≥1 day apart); content filter ends the week at once; digest and progress commit together.

**Retention.** `AI_DRAFT_RETENTION_DAYS` 90: the AI pass deletes unnamed drafts, all digests and old usage rows, even without a provider; accepted drafts stay.

**Cross-module reads** go on `foreign-table-allowlist.spec.ts` first; `ai` reads incident, service, monitoring, maintenance and postmortem tables, `incident` reads `ai_drafts`.

## Cross-Story Dependencies

- Stories depend only on earlier ones. The owner's real `ai:check` run (2026-12-25) is recorded in spec 7.1. It changed the model to `gpt-6-luna` and kept the 45 s timeout.
- 7.2 and 7.3 underlie every capability; 7.4 creates `ai_drafts`; 7.5 extends its single call; 7.6 changes existing `incident` commands; 7.8 reuses 7.6's acceptance rules.
- Worker tests run the AI pass scoped with `{ orgIds }`. No end-to-end story.
