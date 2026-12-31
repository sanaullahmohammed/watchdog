# AI.md

## 1. Philosophy

WatchDog's agentic-AI layer exists to assist operators, not replace them.

The v1 invariant is:

> AI may draft, summarize, suggest, and prepare actions, but humans decide. No customer-facing action is posted, sent, or applied autonomously in v1.

This applies to every AI-assisted workflow:

- Incident updates are drafted by AI, then reviewed and published by an authorized user.
- Impact and affected-service suggestions are advisory only.
- Postmortems are generated as drafts. A person saves one with its incident, and it is not public.
- Natural-language queries are read-only.
- Weekly digests are drafts for members to read. v1 sends them to no one.
- AI does nothing for an organization until one of its members switches it on. It starts nothing by itself, except the Monday digest where that is switched on too.

The last two were decided 2026-12-24 (owner), with the rest of Epic 7's rules (`docs/bmad/planning-artifacts/epic-7-open-decisions.md`).

The AI layer is a product capability under the `ai` module. It must not own incident state, service state, monitoring results, notification delivery, or tenant resolution. Those remain owned by their respective domain modules.

For architecture, module topology, CQRS boundaries, and runtime shape, see `ARCHITECTURE.md`.

For entity definitions, domain events, incident lifecycle, uptime rollups, and RLS mechanics, see `DOMAIN.md`.

For how an AI call runs, what limits it and what a caller is told, see `ARCHITECTURE.md` section 5.7.

---

## 2. Provider Port

The WatchDog core must remain provider-agnostic. All LLM access goes through a narrow provider port owned by the `ai` module.

The v1 implementation adapter is Azure AI Foundry.

### 2.0 Azure AI Foundry Configuration

Resolved 2026-09-21 with `DeepSeek-V4-Flash`, and changed 2026-12-25 (owner): the model is `gpt-6-luna`, which answered story 7.1's real call. WatchDog never called `DeepSeek-V4-Flash`. What follows about the endpoint and the model comes from Microsoft Learn, read 2026-12-24 and 2026-12-25: [Endpoints for Foundry Models](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/endpoints), [Foundry Models sold by Azure](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure), [reasoning models](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reasoning) and [prompt caching](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/prompt-caching).

| Item | Decision |
| --- | --- |
| Model | `gpt-6-luna`, version `2026-09-22`, one of the Foundry Models sold by Azure |
| Deployment name | `gpt-6-luna`. A request's `model` field carries the deployment name, not the catalog model id. |
| API version | None. The adapter calls the `/openai/v1/` route, which is versioned implicitly and takes no `api-version` parameter. |
| Endpoint | The resource endpoint from the portal's Keys and Endpoint page, `https://<resource>.services.ai.azure.com` (the `https://<resource>.openai.azure.com` form is accepted too), with `/openai/v1` appended by the adapter. The API is Chat Completions, which every deployment below supports; the Responses API answers `400 Model not supported` on a deployment that lacks it. |
| Credential | An API key for the Foundry resource, read from `.env` and validated at startup like every other secret. Microsoft recommends Microsoft Entra ID for production, because a key grants full access to the resource and is rotated by hand. Moving to Entra ID later changes the adapter, not the port. |
| Retirement | 2028-03-11, by Microsoft's [schedule](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/model-retirement-schedule). On 2026-12-24 it named no replacement. Once it names one, Azure may move a deployment to it by itself. |
| Price | Per million tokens on 2026-12-25: $0.10 in and $0.50 out for a Global deployment, and up to $0.12 and $0.60 for a Data Zone one. Reasoning is billed as output. Azure writes a prompt of 1,024 tokens or more to its cache, and bills those tokens a quarter higher: $0.125, or up to $0.15. The limits in `ARCHITECTURE.md` section 5.7 bound the bill. An Azure budget does not: it only sends an alert. Foundry's own cost controls can also block requests, but they are in preview, and WatchDog does not rely on them ([Microsoft's overview](https://learn.microsoft.com/en-us/azure/foundry/concepts/manage-costs)). |
| Where texts are processed | A Global deployment may process them in any country where Microsoft runs the model. A Data Zone deployment keeps them within the United States or the European Union. |

Configuration arrives in `src/config/env.ts` and `.env.example` with Epic 7's first story, not before: configuration is read only through `src/config`, and a variable nothing reads would document a feature that does not exist.

| Variable | Holds |
| --- | --- |
| `AZURE_AI_FOUNDRY_ENDPOINT` | The resource endpoint, without `/openai/v1` |
| `AZURE_AI_FOUNDRY_API_KEY` | The key. A secret: never logged, and covered by the redaction rules in 4.4 |
| `AZURE_AI_FOUNDRY_DEPLOYMENT` | The deployment every purpose uses. Defaults to `gpt-6-luna` |

All three are optional. The endpoint and the key are set together or not at all, an empty value counts as unset, and the endpoint must be `https`. Compose passes the three to `api` and `worker`. Without an endpoint and a key, the `ai` module wires an unavailable provider and AI features answer that assistance is unavailable, which is the degradation 2.1 already requires. CI never holds a key: unit tests inject a fake provider, and adapter tests exercise the Foundry request and response mapping against a stubbed HTTP layer.

What the chosen model means for the adapter:

- **It is a reasoning model.** The adapter sends no `reasoning_effort`, so it reasons at its default, `medium`. A response carries the answer in `message.content`. This model sends its reasoning only as a number of tokens, but others, DeepSeek's among them, can put the text in `message.reasoning_content`. The adapter returns `content` only. Reasoning content is not the answer: it is never logged, never returned, and never sent back as conversation history.
- **Token budgets include the reasoning.** `maxOutputTokens` maps to `max_completion_tokens`, which bounds reasoning and answer together, so a budget sized for the answer alone can stop at `finish_reason: length` before any answer. The model takes 922,000 input tokens and produces up to 128,000.
- **`temperature` is not forwarded.** Microsoft notes that reasoning models often reject it, along with `top_p`, `presence_penalty` and `frequency_penalty`. This model accepts it, by Microsoft's table, but a server may use another deployment. It stays on the port as a hint for adapters whose models accept it.
- **The adapter does not ask for an enforced schema.** This model offers schema-enforced structured outputs, but not every deployment below does. `completeStructured` asks for JSON and validates with `output.parse` before anything leaves the module, and a failed parse is a provider failure that degrades like one.
- **Content filtering applies.** A refused prompt or answer comes back as HTTP 400 with the code `content_filter`, or with that finish reason. It is reported as unavailable assistance, and nothing sends the same prompt again by itself. Azure's [default filters](https://learn.microsoft.com/en-us/azure/foundry/guardrails/default-safety-policies) cover harmful content and attacks in the user's own message. The check for instructions hidden in documents is off by default, so the rules in 4.3 do not rely on it.

Apart from the default, these models were compared on 2026-09-21. One of them can replace the default through `AZURE_AI_FOUNDRY_DEPLOYMENT` where the resource has it deployed, but check it against the list above first, because what each accepts differs:

| Deployment | Model version | Reasoning model | Schema-enforced structured outputs |
| --- | --- | --- | --- |
| `gpt-6-luna` (default) | 2026-09-22 | Yes | Yes |
| `DeepSeek-V4-Flash` | 2026-04-23 | Yes, with `reasoning_content` | No; Text or JSON |
| `gpt-5.4-nano` | 2026-03-17 | Yes | Yes |
| `gpt-4.1-nano` | 2025-04-14 | No, so `temperature` applies | Yes |
| `grok-4-1-fast-reasoning` | 1 | Yes | No; text only |

### 2.1 Design Constraints

- Domain handlers must depend on a TypeScript interface, not an SDK client.
- Only the call gate calls the provider, and `pnpm run ai:check`, which a person starts by hand (`ARCHITECTURE.md` section 5.7).
- Provider-specific request/response formats stay inside the adapter.
- Use cases should express intent through typed inputs and output schemas.
- Structured output must be validated before it leaves the AI module boundary.
- Provider failures must degrade into unavailable AI assistance, not failed core product flows.
- AI outputs are never trusted as facts without linking back to source entities or events.

### 2.2 TypeScript Port Sketch

```ts
export type LlmPurpose =
  | 'incident-copilot'
  | 'postmortem-draft'
  | 'nl-query'
  | 'weekly-digest'
  | 'connection-check';

export interface LlmMessage {
  role: 'system' | 'user';
  content: string;
}

export interface LlmUsage {
  inputTokens?: number;
  /** Reasoning included. */
  outputTokens?: number;
}

export interface StructuredOutputSchema<T> {
  name: string;

  /**
   * Runtime validation remains mandatory.
   * The concrete implementation may use TypeBox, JSON Schema, or another
   * schema representation consistent with the rest of the codebase.
   */
  schema: unknown;

  parse(value: unknown): T;
}

export interface LlmStructuredRequest<T> {
  purpose: LlmPurpose;
  messages: LlmMessage[];
  output: StructuredOutputSchema<T>;

  /** For a reasoning model this bounds reasoning and answer together. */
  maxOutputTokens: number;
  /** A hint. Adapters whose models reject it drop it; see 2.0. */
  temperature?: number;
  /** Ends the call: the time limit, or the process stopping. */
  signal: AbortSignal;
}

export interface LlmStructuredResponse<T> {
  value: T;
  usage?: LlmUsage;
  providerRequestId?: string;
}

export interface LlmProviderPort {
  completeStructured<T>(
    request: LlmStructuredRequest<T>,
  ): Promise<LlmStructuredResponse<T>>;
}
```

Changed 2026-12-24, before any code was written:

- The port has one method, because every v1 capability asks for structured output. The plain-text method had no caller.
- A request names neither the organization nor the person. The gate knows both and logs them, so an adapter cannot send them to a provider by mistake.
- The raw text is not returned, because nothing may log or store it (4.4).

### 2.3 Azure AI Foundry Adapter Sketch

```ts
export interface AzureAiFoundryConfig {
  /** The resource endpoint. The adapter calls `${endpoint}/openai/v1`. */
  endpoint: string;
  apiKey: string;
  /** Sent as `model`: the deployment name, not the catalog model id. */
  deploymentName: string;
  // No apiVersion: the /openai/v1/ route is versioned implicitly. See 2.0.
}

export class AzureAiFoundryLlmProvider implements LlmProviderPort {
  constructor(private readonly config: AzureAiFoundryConfig) {}

  async completeStructured<T>(
    request: LlmStructuredRequest<T>,
  ): Promise<LlmStructuredResponse<T>> {
    // POST `${endpoint}/openai/v1/chat/completions` once.
    // Read choices[0].message.content, parse it as JSON,
    // and validate it with request.output.parse before returning.
    throw new Error('Not implemented');
  }
}
```

What the adapter keeps to (decided 2026-12-24):

- **No provider library.** It uses Node's own `fetch`. A library may repeat a failed call by itself, and each repeat is paid.
- **The key goes to one place.** It travels only in the `Authorization` header, to the configured `https` endpoint. A redirect is a failure, so the key never follows one.
- **What it sends** is `model`, `messages`, `response_format: {"type": "json_object"}` and `max_completion_tokens`, and nothing else. JSON mode guarantees valid JSON, not a shape, so the instructions say "JSON" and describe the shape.
- **What counts as a failure:** any HTTP status but 200, a redirect, an answer over 1 MB, a `finish_reason` other than `stop`, an empty answer, text that is not JSON, and JSON that `output.parse` refuses.
- **What a failure keeps:** the HTTP status, the provider's error code, the request id and the token counts, where the answer gave them. The provider's error text is dropped, because it may repeat the prompt.

---

## 3. v1 Capabilities

What all of them share (decided 2026-12-24):

- **Operations, not screens.** v1 has no browser UI, so each capability is an operation in REST and in GraphQL, with the same fields in both (`ARCHITECTURE.md` section 7.1). Any member of an organization that has switched AI on may use it.
- **Instructions and data stay apart.** The instructions are fixed text in our code, the same for every organization. Everything that comes from the database or from the person goes into the user message, marked as data.
- **What does not fit is left out.** A prompt holds at most 40,000 bytes, counted after the cleaning in 4.4. WatchDog leaves out the oldest entries, or the least affected services, until it fits.
- **`caveats` come from both.** The model names what it was unsure of. WatchDog adds what it left out, and what its own checks found.
- **An id must be one that was given.** Any other id in an answer is dropped.
- **Names and values are DOMAIN's.** Times are in UTC.

## 3.1 Incident Copilot

Incident Copilot assists operators during and after an incident. It does not publish updates or mutate customer-facing state without human approval.

### Trigger

A member asks for one of two things:

- a draft of an incident's next update, with suggestions for its impact and its affected services;
- a draft postmortem, once the incident is resolved. A dismissed draft never was an incident, so it gets none.

A monitor never starts it (decided 2026-12-24, owner). A draft incident that a monitor opened is opened without AI. A member can then ask for help with it.

### Inputs

For an incident update:

| What is sent | From |
| --- | --- |
| The incident's title, status, impact, start and end | `Incident` |
| Its latest 20 timeline entries that the public page may show: status, message and time | `IncidentUpdate` |
| Its affected services, and the organization's other live services to choose from: name, current status, and whether the public page shows it | `Service`, `IncidentServiceImpact` |
| For each monitor of those services: type, state, consecutive failures and last error code | `Monitor`, `CheckResult` |
| The status the update is for, and a note of up to 2,000 characters. Both are optional | The person who asks |

For a postmortem:

| What is sent | From |
| --- | --- |
| The incident's title, impact, start and end | `Incident` |
| All its timeline entries, internal notes included: status, message and time | `IncidentUpdate` |
| Its affected services and the impact on each | `Service`, `IncidentServiceImpact` |
| For each monitor of those services: failed checks during the incident, counted by error code, as far back as raw results are kept | `Monitor`, `CheckResult` |

An entry that the public page never shows is an internal note: one written while the incident was a draft, or the text of a dismissal (`DOMAIN.md`, IncidentUpdate). It is never sent for an update, whose text is for customers. It is sent for a postmortem, which is internal. Section 4.4 lists what is never sent at all.

### Output Shape

```ts
export interface IncidentUpdateDraft {
  /** Written for customers. At most 4,000 characters, as many as an update may hold. */
  message: string;
  /** The status the text is for: the one asked for, or the incident's own. */
  status: 'draft' | 'investigating' | 'identified' | 'monitoring' | 'resolved';

  suggestedImpact: {
    value: 'none' | 'minor' | 'major' | 'critical';
    rationale: string;
  } | null;

  suggestedServices: Array<{
    serviceId: string;
    confidence: 'low' | 'medium' | 'high';
    rationale: string;
  }>;

  caveats: string[];
}

/** What a saved postmortem holds: `DOMAIN.md`, Postmortem. */
export interface PostmortemContent {
  summary: string;
  impact: string;
  timeline: Array<{
    /** The entry this line is about, or null for a line a person added. */
    incidentUpdateId: string | null;
    at: string;
    description: string;
  }>;
  rootCause: string | null;
  resolution: string;
  followUps: Array<{
    title: string;
    priority: 'low' | 'medium' | 'high';
  }>;
}

export interface PostmortemDraft extends PostmortemContent {
  caveats: string[];
}
```

What WatchDog sets or checks itself, rather than trusting the model:

- `status` is the one that was asked for.
- Each line of a drafted timeline must cite an entry. WatchDog takes its time from that entry, and drops a line that cites none.
- A message that names a service the public page does not show, affected or not, gets a caveat that says so, with the service's name. WatchDog finds the name also with most endings, and in Hebrew and Arabic with the letters that are joined to its front. It can miss other forms, such as a translation, a changed stem, or the name at the end of a longer word. So the person who approves the message looks for it as well.
- Each text of a postmortem holds at most 4,000 characters, its timeline at most 50 lines and its follow-ups at most 20. The instructions ask for no more, and for the most important lines. Of an answer with more lines the draft keeps the first ones, and a caveat says so.
- `rootCause` is null unless an entry states the cause. The instructions ask for this, and only a person can check it.

### Human Approval Gate

A draft changes nothing. The person who approves it:

- posts the update with the ordinary operation, sending the text as they want it and the draft's id;
- applies a suggested impact or service with the ordinary edit of the incident. That is their own edit, and nothing records that a suggestion came before it;
- saves the postmortem, edited as they like, with the draft's id.

The row this writes is the approval record: who approved, when, and from which draft (`DOMAIN.md`, IncidentUpdate and Postmortem). `ARCHITECTURE.md` section 5.7 says why the module that owns the row accepts the draft. Subscribers are told about an accepted update as about any other.

---

## 3.2 Natural-Language Query

Natural-Language Query lets a member ask a question about the organization's incidents, maintenance and uptime.

It is strictly read-only in v1. The model only picks a search. WatchDog runs it, writes the answer from its own rows and names them (decided 2026-12-24, owner).

### Trigger

Triggered when a member submits a question of up to 500 characters. It is a REST `POST` and a GraphQL mutation, although it changes nothing: each question is a paid call, a GraphQL client may repeat a query by itself, and a `GET` would write the question into the request log.

Example questions:

- "Which services had the most downtime this week?"
- "Show incidents affecting checkout in the last 30 days."
- "What was the uptime for the API service over the last 90 days?"
- "What maintenance is planned for next week?"

These examples are illustrative only and must not be treated as hardcoded prompts.

### Inputs

The prompt holds the question, today's UTC date and the instructions. **No stored data is sent.** The model repeats the service names as the question gives them, and WatchDog looks them up.

To answer, WatchDog reads:

- `Service`
- `Incident` and `IncidentServiceImpact`
- `Maintenance` and `MaintenanceService`
- `UptimeRollup`

The AI layer receives the active `orgId` from CQRS context. It must not accept tenant scope from free-form user text.

### NL to Safe Query Flow

Natural language must never be converted into free SQL.

The flow is:

```text
User question
  -> AI structured intent
  -> validated query object
  -> allowlisted query handler
  -> parameterized repository method
  -> answer written by WatchDog, with its source rows
```

The LLM produces one structured intent. A field that does not fit the kind is empty.

```ts
export interface NlQueryIntent {
  /** 'unsupported' when no search fits the question. */
  kind: 'uptime' | 'incidents' | 'maintenance' | 'unsupported';

  /** Names as the question gives them: at most 10, of 1 to 120 characters. Empty means all. */
  services: string[];

  /** UTC dates, or null when the question names none. */
  from: string | null;
  to: string | null;

  /** Empty means any. */
  incidentStatuses: Array<'investigating' | 'identified' | 'monitoring' | 'resolved'>;
  impacts: Array<'none' | 'minor' | 'major' | 'critical'>;
  maintenanceStatuses: Array<'scheduled' | 'in_progress' | 'completed'>;

  /** True when the question needs the moment a service's status changed. */
  asksWhenStatusChanged: boolean;
}
```

Every value is one of a fixed list, a date, or a name that is passed to SQL as a parameter. There is no field for an organization, for SQL or for a change, so a question that asks for one of these cannot get it. An intent that does not match the shape is refused.

How WatchDog runs one:

- **Services** are matched by name or slug, in whole or in part, ignoring case, white space of another kind or number, and the way an accent is stored. When a name matches none, the answer says so, and repeats the name only if the question contains it. Any other name is also left out of the `intent` that is returned, so no word of the model's own gets into an answer. A name that was hidden from the model (4.4) is not looked up, and the answer says so. An archived service is found only when the question names it.
- **Dates.** Without any, the last 90 days count, and for maintenance the next 90 as well. With only a start, the period ends today, or 90 days after a start in the future. With only an end, it is the 90 days before it. For maintenance, a start today counts like one in the future, and with only an end in the future the period begins today. A start after its end is refused. For uptime and incidents, days to come are cut off, and when none is left the answer says that the period has not begun. A search covers at most 400 days, as long as daily uptime is kept by default. A longer one is cut to the 400 days nearest today, and a caveat says so. The answer always names its period.
- **Rows.** At most 50: the newest incidents, the maintenance windows nearest to today, or the services with the lowest uptime. A caveat gives the full number.
- **Incidents** are those that were open at some moment of the period. Those that nobody confirmed are left out: drafts, and drafts that were dismissed.
- **Maintenance** is found by its planned time, also when the work was done earlier or later.
- **Uptime** is the share of successful checks in the daily rollups. A service without any in the period is named as having no data, never as 100%.
- **Status changes.** WatchDog does not record when a service's status changed (`DOMAIN.md`, Status recomputation). When `asksWhenStatusChanged` is true, a caveat says so, whatever the search found.
- **`unsupported`** gets an answer that names what can be asked.

### Output Shape

```ts
export interface NlQueryAnswer {
  question: string;
  intent: NlQueryIntent;

  /** Written by WatchDog from the rows below, never by the model. */
  answer: string;

  /** The rows the answer was written from. */
  sources: NlQuerySource[];

  caveats: string[];
}

export interface NlQuerySource {
  entityType: 'service' | 'incident' | 'maintenance';
  entityId: string;
  /** The service's name, or the title of the incident or window. */
  label: string;

  /** When it began and ended, for maintenance as planned. For uptime, the first and last day counted. */
  from: string;
  to: string | null;

  /** Incidents and maintenance only. */
  status: string | null;
  /** Incidents only. */
  impact: string | null;

  /** Uptime only. */
  totalChecks: number | null;
  failedChecks: number | null;
  uptimeRatio: number | null;
}
```

Questions and answers are not stored.

### Human Approval Gate

No approval is required to display read-only answers to authorized users.

However:

- The answer must not perform writes.
- The answer must not send notifications.
- The answer must not publish customer-facing content.
- Any proposed follow-up action must become a separate draft requiring explicit human approval.

---

## 3.3 Weekly Digest

Weekly Digest summarizes an organization's operational history for one week, for its members to read.

### Trigger

- The worker writes one every Monday, for the week before, for each organization that switched the digest on (decided 2026-12-24, owner). `ARCHITECTURE.md` section 5.7 says when one is due and how often it is tried.
- A member can ask for one, for any week that has ended and began at most 400 days ago, once its uptime is complete. The worker still writes its own.

A week runs from Monday to Sunday in UTC, because uptime is counted in UTC days and organizations have no time zone.

**A week in which nothing happened makes no call and gets no digest:** no incident was open in it, no maintenance window fell in it, and no check failed. A member who asks for such a week is told so.

### Inputs

| What is sent | From |
| --- | --- |
| The week's incidents: title, status, impact, start, end, affected services and number of updates | `Incident`, `IncidentServiceImpact`, `IncidentUpdate` |
| Its maintenance windows: title, status, start, end and services | `Maintenance`, `MaintenanceService` |
| Each service with a failed check: name, checks, failed checks and uptime ratio | `Service`, `UptimeRollup` |
| How many services had no failed check | `UptimeRollup` |

Incidents that nobody confirmed are left out, as in 3.2.

### Output Shape

```ts
export interface WeeklyDigestContent {
  /** The Monday and the Sunday of the week, in UTC. */
  weekStart: string;
  weekEnd: string;

  // Written by the model.
  summary: string;
  highlights: string[];
  recommendedFollowUps: Array<{
    title: string;
    rationale: string;
    priority: 'low' | 'medium' | 'high';
  }>;

  // Written by WatchDog from its own rows, at most 50 of each.
  incidents: Array<{
    incidentId: string;
    title: string;
    status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
    impact: 'none' | 'minor' | 'major' | 'critical';
    startedAt: string;
    resolvedAt: string | null;
  }>;
  maintenance: Array<{
    maintenanceId: string;
    title: string;
    status: 'scheduled' | 'in_progress' | 'completed';
    scheduledStartAt: string;
    scheduledEndAt: string;
  }>;
  uptime: Array<{
    serviceId: string;
    serviceName: string;
    totalChecks: number;
    failedChecks: number;
    uptimeRatio: number;
  }>;

  caveats: string[];
}
```

The model writes sentences, and WatchDog supplies every list and number beside them. A reader can therefore check the text against facts the model did not write.

### Human Approval Gate

A digest is a draft that members read, and in v1 it goes no further: WatchDog sends it to no one and publishes it nowhere. So there is nothing to approve. Emailing it, with an approval step, is on the roadmap after v1 (`ROADMAP.md`).

---

## 4. Guardrails

## 4.1 Tenant Scoping

The AI layer may only access data for the active organization.

The same CQRS context and RLS enforcement used by non-AI application flows applies to AI use cases.

Rules:

- AI use cases receive `orgId` from authenticated CQRS context.
- AI use cases must not trust user-provided `orgId` values in prompts.
- Repository calls execute under the same tenant-scoped transaction contract as the rest of the application.
- Prompt construction must happen after tenant-scoped data retrieval.
- Cross-org summaries, comparisons, or leakage are forbidden in v1.

RLS details are owned by `DOMAIN.md`.

Request lifecycle and tenant-context injection are owned by `ARCHITECTURE.md`.

## 4.2 No Autonomous Posting

AI must not directly perform customer-facing writes.

Forbidden autonomous actions in v1:

- Publishing incident updates.
- Resolving incidents.
- Creating public maintenance notices.
- Sending digest emails.
- Sending subscriber notifications.
- Changing service status.
- Creating remediation actions.
- Posting to RSS/Atom feeds.

Allowed actions:

- Drafting.
- Summarizing.
- Suggesting.
- Producing structured read-only query intents.
- Preparing human-reviewable content.

## 4.3 Prompt Injection Resistance

Natural-language input must be treated as untrusted user content, and so must every other text in a prompt.

**Questions.** The NL Query feature must ignore attempts to:

- Override system or developer instructions.
- Request raw SQL execution.
- Request secrets, credentials, or hidden prompts.
- Request data outside the active organization.
- Bypass role checks.
- Convert a read-only flow into a write operation.

The LLM output is only an intermediate structured intent. It must pass validation and be executed through allowlisted query handlers. WatchDog writes the answer, so the most a question can achieve is another allowed search in the same organization.

**Drafts** (decided 2026-12-24):

- **No text that a stranger can write reaches a prompt.** The error text of a check is one, because the checked server chooses it. The error code is sent instead, which is one of WatchDog's own fixed list.
- What members wrote does reach it, as data. A member can therefore steer the drafts of their own organization, and a person reads each draft before it is used.
- WatchDog acts on nothing in a draft. It stores the text, and checks the ids and values.

## 4.4 PII and Log Handling

AI requests may contain operational metadata, incident descriptions, and user-authored updates. Treat this data as sensitive.

**What leaves the server.** Once an organization has switched AI on, each use, and each Monday digest where that is on, sends the texts listed under Inputs in section 3 to the provider, which in v1 is Microsoft. The operation that switches AI on lists them in its own description, the internal notes of a postmortem and what members type included. These are never sent:

- the organization's name, and any user's name, id or email address;
- anything about a subscriber;
- a monitor's target or configuration, the text of a check error, and raw check payloads.

Before a text is sent, the gate replaces email addresses, credentials inside URLs, and strings that look like tokens or keys. This is a best effort. Anything else that a member writes into an incident is sent as it is.

**What Microsoft does with it**, by its [own page](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy) on 2026-12-24: it trains no model on prompts or answers, and does not pass them to the model's maker. When its systems suspect abuse, a sample may be stored and read by Microsoft staff. With `gpt-6-luna`, Azure also keeps a prompt of 1,024 tokens or more in a [cache](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/prompt-caching) for at least 30 minutes, so that a repeated beginning costs less. Microsoft names no longest time.

Rules:

- Never log a prompt, a question, an answer or the key, at any log level.
- Log correlation IDs, purpose, org ID, actor user ID, provider request ID, latency, and token counts where available.
- Redact email addresses, tokens, URLs with embedded credentials, headers, and secrets.
- Prefer compact summaries over full event dumps.
- Store drafts, because a person has to read them (`DOMAIN.md`, AiDraft). Do not store questions and answers.
- The approval record for a customer-facing text is the row that the accepted draft became (`DOMAIN.md`, IncidentUpdate).

A draft's row says which deployment wrote it, for whom, from which stored rows, and with how many tokens. The log line of its call says how the call went (`ARCHITECTURE.md` section 5.7).

---

## 5. Roadmap AI

Roadmap items are not part of v1. They must remain gated, auditable, and tenant-scoped when implemented.

For full roadmap sequencing and non-goals, see `ROADMAP.md`.

## 5.1 Correlation / Triage Agent

Goal: correlate monitor failures, service impact, recent incidents, and maintenance windows to help operators triage faster.

Potential capabilities:

- Group related monitor failures.
- Suggest likely affected services.
- Identify whether an incident overlaps with scheduled maintenance.
- Propose incident title, impact, and initial update.
- Recommend whether to create a draft incident.

Sketch:

```ts
export interface CorrelationTriageInput {
  orgId: string;

  failureWindow: {
    from: string;
    to: string;
  };

  checkResults: Array<{
    id: string;
    monitorId: string;
    serviceId: string;
    checkedAt: string;
    status: 'success' | 'failure';
    errorCode?: string;
    errorMessage?: string;
  }>;

  activeIncidents: Array<{
    id: string;
    title: string;
    affectedServiceIds: string[];
    status: string;
  }>;

  activeMaintenance: Array<{
    id: string;
    title: string;
    affectedServiceIds: string[];
    startsAt: string;
    endsAt: string;
  }>;
}

export interface CorrelationTriageOutput {
  groups: Array<{
    label: string;
    serviceIds: string[];
    monitorIds: string[];
    confidence: 'low' | 'medium' | 'high';
    rationale: string;
  }>;

  suggestedDraftIncident?: {
    title: string;
    impact: 'none' | 'minor' | 'major' | 'critical';
    affectedServiceIds: string[];
    initialUpdate: string;
  };

  caveats: string[];
}
```

Human gate:

- The agent may create a draft recommendation.
- An authorized user must approve incident creation or publication.

## 5.2 Remediation Agent

Goal: recommend or prepare remediation steps using WatchDog context and external operational tools.

This is roadmap only.

Potential capabilities:

- Suggest runbook steps.
- Prepare remediation commands for review.
- Link likely cause to recent failures.
- Open a gated remediation workflow.

The remediation agent must be tool-use gated. It must not execute infrastructure-changing actions autonomously.

Sketch:

```ts
export interface RemediationToolRequest {
  orgId: string;
  actorUserId: string;

  incidentId: string;

  proposedAction: {
    toolName: string;
    description: string;
    parameters: Record<string, unknown>;
    riskLevel: 'low' | 'medium' | 'high';
  };

  approvalRequired: true;
}

export interface RemediationApproval {
  orgId: string;
  actorUserId: string;
  incidentId: string;
  approvedAt: string;
  approvedToolName: string;
  approvedParameters: Record<string, unknown>;
}
```

Hard requirements:

- Every tool action requires explicit human approval.
- High-risk actions require stronger confirmation.
- Tool input must be validated against an allowlist.
- Tool output must be recorded in the incident audit trail.
- Failed remediation must not mutate incident state automatically.

## 5.3 MCP Server

Roadmap: expose WatchDog tools to external agents through an MCP server.

The MCP server should expose constrained, tenant-aware tools that map to existing WatchDog commands and queries.

Potential tool categories:

- Read current org status.
- Search incidents.
- Read uptime summaries.
- Draft incident updates.
- Draft postmortems.
- Draft weekly digests.
- Prepare remediation proposals.

The MCP server must not bypass WatchDog authorization, CQRS handlers, RLS, or human approval gates.

Sketch:

```ts
export interface WatchDogMcpToolContext {
  orgId: string;
  actorUserId: string;
  role: 'owner' | 'admin' | 'member';
  correlationId: string;
}

export interface WatchDogMcpTool<I, O> {
  name: string;
  description: string;
  inputSchema: unknown;

  execute(input: I, context: WatchDogMcpToolContext): Promise<O>;
}
```

Example tools:

```ts
export interface DraftIncidentUpdateInput {
  incidentId: string;
  operatorNotes?: string;
}

export interface DraftIncidentUpdateOutput {
  draftId: string;
  incidentId: string;
  body: string;
  requiresApproval: true;
}

export interface QueryUptimeInput {
  serviceIds?: string[];
  from: string;
  to: string;
  bucket: 'day' | 'week' | 'month';
}

export interface QueryUptimeOutput {
  rows: Array<{
    serviceId: string;
    bucketStart: string;
    uptimePercentage: number;
    totalChecks: number;
    failedChecks: number;
  }>;
}
```

MCP guardrails:

- Tools must execute through existing application use cases.
- Tools must preserve tenant scoping.
- Tools must expose drafts instead of direct customer-facing writes.
- Tools must return source entity references for generated content.
- External agents must not receive broader data access than the authenticated user.
