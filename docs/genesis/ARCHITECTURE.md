# ARCHITECTURE.md

WatchDog is a backend-first, self-hosted, multi-tenant status page platform built on the selected Fastify boilerplate constraints: TypeScript on Node 24+, Fastify 5, Awilix DI, Pino logging, CQRS, raw SQL through `postgres.js`, DBMate migrations, REST, GraphQL, SSE, and a single Docker Compose topology.

This document owns runtime architecture, CQRS/DDD/vertical-slice mapping, the two-entrypoint model, the in-process bus vs Postgres `LISTEN/NOTIFY` backplane, real-time fanout, auth-as-plugin integration, RLS enforcement mechanics, Compose topology, and CI shape. Domain entities, state machines, status-resolution rules, monitoring persistence, retention, and canonical event names are owned by [DOMAIN.md](./DOMAIN.md).

A sentence that names a story of Epic 8 (8.1 to 8.21) is decided, and the code follows with that story. Until then, the points that the story names say what the code does (`docs/bmad/planning-artifacts/epic-8-open-decisions.md`).

---

## 1. Architectural stance

WatchDog uses Clean Architecture, DDD, CQRS, and vertical slices because the product is naturally split into cohesive business capabilities that must remain extractable: service catalog, incidents, maintenance, monitoring, notifications, public status-page reads, and AI-assisted workflows.

The core rule is framework-agnostic business logic. Domain models, use-case handlers, repository ports, and domain events live below Fastify, Mercurius, SSE, PostgreSQL, and Better Auth. HTTP routes and GraphQL resolvers are adapters that translate protocol input into commands or queries; they do not own business decisions.

CQRS is the boundary between protocol adapters and use cases:

- Commands mutate state and emit domain events.
- Queries compose read models and return protocol-neutral DTOs.
- Planned CQRS middleware will inject authenticated user, active organization, role and request metadata. Today protocol adapters resolve organization context explicitly; tenant repositories receive a transaction with its RLS context set.
- Cross-module request-response interactions go through command/query buses.
- Cross-module fire-and-forget reactions go through the event bus.

Vertical slices live under `src/modules/<feature>/` and keep commands, queries, domain logic, database adapters, and DTOs close to the feature. Direct imports between modules are forbidden; module boundaries are crossed through buses or emitted events. This preserves the option to extract modules later without untangling framework or persistence dependencies.

```text
src/modules/<feature>/
  commands/
  queries/
  domain/
  database/
  dtos/
```

The data layer is raw SQL through `postgres.js` inside repository adapters that implement repository ports. There is no ORM. DBMate is the single migration source of truth.

---

## 2. Module topology

Event names below reference the canonical event catalog in [DOMAIN.md](./DOMAIN.md) by name only.

| Module | Responsibility | Key commands / queries | Emitted events |
|---|---|---|---|
| `organization` | Active-organization resolution, org slug lookup, org switcher data, and membership/role context through Better Auth-owned organization plugin tables. Org/team/membership mutations happen inside Better Auth; WatchDog does not own their DDL or domain events. If default WatchDog rows are later needed after org creation, use a Better Auth after-hook that calls a command directly instead of emitting a WatchDog domain event. | `ResolveOrganizationBySlugQuery`, `ListMyOrganizationsQuery`, `ResolveActiveOrganizationContextQuery`, `SwitchActiveOrganizationCommand` | None |
| `service` | Services/components, service groups, public ordering, archive/restore lifecycle, manual status override, status recomputation orchestration. | `CreateServiceCommand`, `UpdateServiceCommand`, `ArchiveServiceCommand`, `RestoreServiceCommand`, `SetManualStatusOverrideCommand`, `ClearManualStatusOverrideCommand`, `CreateServiceGroupCommand`, `UpdateServiceGroupCommand`, `DeleteServiceGroupCommand`, `ListServicesQuery`, `GetServiceQuery` | `service.created`, `service.updated`, `service.archived`, `service.restored`, `service.status_changed`, `service.manual_override_set`, `service.manual_override_cleared`, `service_group.created`, `service_group.updated`, `service_group.deleted` |
| `incident` | Incident aggregate, append-only updates, affected-service impact, lifecycle transitions, monitor-triggered draft creation and reconciliation, draft confirmation/dismissal, postmortems, and accepting the AI drafts of both (section 5.7). | `CreateIncidentCommand`, `TransitionIncidentCommand` (every move on the ladder, including confirming and dismissing a draft, and resolving), `UpdateIncidentCommand`, `PostIncidentUpdateCommand`, `CreateDraftFromMonitorCommand`, `SavePostmortemCommand`, `ListIncidentsQuery`, `GetIncidentTimelineQuery`, `GetPostmortemQuery` | `incident.created`, `incident.draft_created`, `incident.confirmed`, `incident.updated`, `incident.update_posted`, `incident.state_changed`, `incident.resolved`, `incident.dismissed` |
| `maintenance` | Scheduled maintenance windows, affected services, idempotent worker-driven lifecycle transitions. | `CreateMaintenanceCommand`, `UpdateMaintenanceCommand`, `DeleteMaintenanceCommand`, `StartDueMaintenanceCommand`, `CompleteDueMaintenanceCommand`, `ListMaintenanceQuery`, `GetMaintenanceQuery` | `maintenance.created`, `maintenance.updated`, `maintenance.started`, `maintenance.completed`, `maintenance.deleted` |
| `monitoring` | Synthetic monitor configuration, worker check execution, check result persistence, consecutive-failure tracking, derived monitor state and threshold events, uptime rollup refresh, partition maintenance. The incident module owns draft creation. | `CreateMonitorCommand`, `UpdateMonitorCommand`, `DeleteMonitorCommand` (deferred past v1), `QueueDueMonitorChecksCommand`, `RunDueMonitorChecksCommand`, `RecordCheckResultCommand`, `RefreshUptimeRollupsCommand`, `MaintainCheckResultPartitionsCommand`, `ListMonitorsQuery`, `ListMonitorsAtThresholdQuery`, `GetMonitorResultsQuery` (deferred past v1) | `monitor.created`, `monitor.updated`, `monitor.deleted` (deferred past v1), `monitor.check_succeeded`, `monitor.check_failed`, `monitor.state_changed`, `monitor.recovered`, `monitor.threshold_breached`, `monitor.ssl_expiry_warning`, `uptime.rollup_refreshed` |
| `notification` | Public subscribers, confirmation/unsubscribe flow, email dispatch via Mailpit, Atom feed generation (Atom only, decided 2026-10-21), durable-history-driven delivery through a ledger. In v1 no event wakes the worker's pass: it polls. | `CreateSubscriberCommand`, `ConfirmSubscriberCommand`, `UnsubscribeCommand`, `QueueEmailNotificationCommand`, `SendQueuedEmailCommand`, `PruneNotificationsCommand`, `GetAtomFeedQuery` | `subscriber.created`, `subscriber.confirmed`, `subscriber.unsubscribed`, `notification.email_queued`, `notification.email_sent`, `notification.email_failed` |
| `ai` | Provider port, the gate every AI call goes through (section 5.7), an organization's AI settings, incident copilot, postmortem draft, questions about incidents, maintenance and uptime, weekly digest draft. It only drafts: the module that owns a thing accepts the draft. All customer-facing actions stay human-in-the-loop. | `UpdateAiSettingsCommand`, `DraftIncidentUpdateCommand`, `DraftPostmortemCommand`, `DraftWeeklyDigestCommand`, `WriteDueWeeklyDigestCommand`, `AnswerQuestionCommand`, `PruneAiDraftsCommand`, `GetAiSettingsQuery`, `ListAiDraftsQuery`, `GetAiDraftQuery` | `ai.incident_update_drafted`, `ai.postmortem_drafted`, `ai.weekly_digest_drafted`, `ai.nl_query_answered` |
| `status-page` | Public per-org read side, status page payload composition, 90-day uptime payload, public SSE stream. | `GetPublicStatusPageQuery` (the 90-day uptime is read inside it), `OpenPublicStatusEventStreamQuery` | None; consumes bridged events and read models. |
| `auth` | Not a domain module. Better Auth Fastify plugin plus explicit session/organization-context resolution outside the CQRS bus; centralized CQRS context middleware is planned. |

Decided 2026-10-09 (owner): v1 ships no monitor delete and no raw-result history read. An operator disables a monitor instead (DOMAIN, Monitor). Results are still persisted and rolled up, and `ListMonitorsQuery` is the read that lets a client reopen a monitor's configuration. `DeleteMonitorCommand`, `GetMonitorResultsQuery` and `monitor.deleted` stay in the table, marked deferred, so the planned capability is not silently dropped. `GetSession`, `RequireSession`, `ResolveRequestActor`, `ResolveActiveOrgRole` | None owned by WatchDog architecture. |

---

## 3. Request lifecycle

All REST and GraphQL entrypoints converge on the same CQRS handlers.

**Current implementation:** each authenticated route and resolver calls `resolveOrganizationContext` from `src/server/auth/organization-context.ts` and places the resolved `orgId` on the command or query payload. Public reads resolve the organization by slug. Handlers validate their inputs, and `withTenantTransaction` validates the organization id before setting the transaction-local GUC. Centralized CQRS context middleware is not implemented.

Decided 2026-10-09 (owner): v1 resolves organization context in each route and resolver, and `authenticated-surface.spec.ts` fails the build on any operation that skips it. Central middleware is a later consolidation, not a v1 requirement.

**Target design:** the middleware chain below and `RequestContext` sketch describe the intended consolidation, not the current runtime wiring.

```text
Route / Resolver
  -> request schema validation
  -> Better Auth session read
  -> pre-tenant org lookup when needed
  -> CQRS middleware
       - auth context
       - active org resolution
       - resolved org id shape validation
       - role resolution
       - command/query context injection
  -> Handler
  -> Domain model / domain service
  -> Repository port
  -> Repository adapter
       - postgres.js transaction
       - SET LOCAL app.current_org_id = '<resolved-org-id>'
       - raw SQL under RLS
  -> commit
  -> after-commit event publication
```

Protocol adapters are thin:

```text
REST route or GraphQL resolver
  parses input
  calls commandBus.execute(...) or queryBus.execute(...)
  maps result/error to protocol response
```

In the target design, tenant-context injection is explicit and mandatory. CQRS middleware resolves `session -> user -> active organization -> role` through Better Auth-owned user, organization, membership, team, invitation, and role data. After active-org resolution and before any repository sets `app.current_org_id`, the middleware validates the resolved org id against the Better Auth id format, not a UUID regex. A malformed org id is rejected with a 4xx response so a resolution bug fails loudly instead of surfacing as an empty tenant.

The planned middleware would inject a command/query context similar to:

```ts
type RequestContext = {
  requestId: string;
  userId: string | null;
  orgId: string;
  orgRole: 'owner' | 'admin' | 'member';
  isPublicRead: boolean;
};
```

Public status-page reads resolve `/status/:orgSlug` through the pre-tenant path before a GUC exists. Authenticated admin requests resolve the active organization from the session and Better Auth organization plugin membership data. After `orgId` is resolved and validated, all WatchDog tenant-scoped repository operations set `app.current_org_id` inside the transaction.

Illustrative target-context repository shape, not the implemented helper signature. The current `src/shared/db/tenant-transaction.ts` exports `withTenantTransaction(orgId, work, options)` and passes a `TenantTransaction` to each repository call. Its options support read-only, repeatable-read composition where one snapshot is required.

```ts
type TxContext = {
  sql: import('postgres').Sql;
  orgId: string;
};

function assertValidBetterAuthOrgId(orgId: string): void {
  // Use the Better Auth id contract pinned by the committed schema/migration.
  // Reject empty, malformed, or unexpected ids before RLS is reached.
}

async function withTenantTransaction<T>(
  sql: import('postgres').Sql,
  ctx: RequestContext,
  work: (tx: TxContext) => Promise<T>,
): Promise<T> {
  assertValidBetterAuthOrgId(ctx.orgId);

  return sql.begin(async tx => {
    await tx`select set_config('app.current_org_id', ${ctx.orgId}, true)`;
    return work({ sql: tx, orgId: ctx.orgId });
  });
}
```

Handlers should not accept arbitrary `orgId` from user input. The effective organization always comes from request context.

---

## 4. Two-entrypoint runtime

WatchDog builds one Docker image and runs two commands from it:

| Entrypoint | Runs | Primary responsibilities |
|---|---|---|
| `api` | Fastify HTTP server | REST API, GraphQL API, Swagger, Better Auth plugin, public status page reads, public SSE, admin GraphQL subscriptions, Postgres `LISTEN` subscriber for client fanout, AI drafts and answers that a person asks for. |
| `worker` | Worker process | Synthetic monitor scheduler/executor, maintenance state transitions, uptime rollup refresh, check-result partition maintenance, old rollup pruning, email dispatch, background notification workflows, the Monday AI digest, Postgres `LISTEN` subscriber for worker-side cross-process reactions when needed. |

**Shutdown.** Decided 2026-10-09 (owner). On SIGTERM or SIGINT, `api` and `worker` stop taking new work, finish in-flight work and event handlers, and close their database pools before terminating. The API's `graceful-server` exits the process after those steps, and that is permitted; a forced exit must never substitute for cleanup. The worker needs no exit, because once its loops stop and its pools close nothing keeps the process alive. Section 6.0 gives the worker's order and section 7 the pools. The worker's shutdown path is tested against the real worker in a child process; story 8.12 adds the same test for the api.

The image is shared so dependency graph, configuration, migrations, and module code remain identical. Runtime behavior is selected by command, for example:

```text
# development
tsx src/index.ts api
tsx src/index.ts worker

# production, after `pnpm run build`
node ./dist/index.js api
node ./dist/index.js worker
```

Resolved: the project keeps the boilerplate's `tsx` (development) and `tsc` + `resolve-tspaths` (production) toolchain rather than Node 24 native type-stripping. Native stripping cannot resolve the `@/*` tsconfig path alias at runtime and forbids `enum`, which `src/config/env.ts` uses for `NodeEnv` and `LogLevel`. The Dockerfile therefore carries a build stage.

The in-process event bus cannot be the cross-process backplane because `api` and `worker` are separate OS processes. A domain event emitted in the worker after a monitor threshold breach cannot reach SSE clients connected to the API process through memory. Worker-side notifications instead discover API-originated changes from durable history on their scheduled pass (section 5.6); cross-process events may wake that pass early but are not required for delivery.

Therefore:

- In-process bus remains for same-process handlers.
- Postgres `LISTEN/NOTIFY` is the cross-process and client-fanout backplane.
- Selected events are bridged for cross-process fanout, SSE, GraphQL subscriptions and public status updates. Notification events are optional wake-ups, never the source of delivery work.
- The worker owns retention: detach and drop expired `check_results` partitions using `CHECK_RESULTS_RETENTION_DAYS`, prune old `uptime_rollups` using `ROLLUP_RETENTION_DAYS`, and, in its notification pass, prune old deliveries and subscribers using `NOTIFICATION_RETENTION_DAYS` and `SUBSCRIBER_PENDING_GRACE_DAYS` (section 5.6). Its AI pass prunes unused AI drafts and old call counts using `AI_DRAFT_RETENTION_DAYS` (section 5.7).

---

## 5. Eventing and real-time

### 5.1 Bus split

| Mechanism | Scope | Use cases | Non-use cases |
|---|---|---|---|
| In-process event bus | Same process only | Local domain reactions, same-command follow-up handlers, decoupled module reactions inside `api` or inside `worker`. | API-to-worker communication, worker-to-API communication, SSE fanout, GraphQL subscription fanout. |
| Postgres `LISTEN/NOTIFY` | Cross-process | API/worker coordination, public SSE, admin GraphQL subscriptions, optional notification-pass wake-ups. | Durable job queue, large payload transport, event store. |

The in-process bus delivers one event to **every** handler registered for its type, and treats an event with no handler as a no-op. Both matter and neither was true of the boilerplate's implementation, which kept a single handler per type and threw on an unsubscribed event.

Several reactions to one event is the design here, not an edge case: the NOTIFY bridge fans an event out to clients while a module recomputes derived state from the same event. A map to one handler would let the second registration silently replace the first. And a domain event with no in-process subscriber is normal rather than an error, since most of the catalog exists to be bridged or simply to be part of the record.

**Handlers are isolated from each other and from the emitter.** Events are emitted after the emitting command commits, so no handler can undo that work, and a handler's failure must not pretend it did. The bus catches a synchronous throw or a rejected promise per handler, reports it to its `onHandlerError` (the app logs it), and still runs the handlers after it. The emitting request keeps its success response. The bus does not retry, so a handler whose work matters owns its own recovery. For status recomputation, that is the reconciliation pass the Epic 2 retrospective proposes. Before this rule, one throwing listener skipped every listener after it and turned a committed change into a 500 (retrospective R-4). The bus also tracks the promises async handlers return, so closing the app drains them: shutdown waits for handler work in flight rather than ending the connection pool underneath it.

The command and query buses hold exactly one handler per type, and registering a second throws at boot, so a copied slice that reuses a type fails loudly instead of silently replacing another handler.

Each app instance owns its command, query and event buses and its DI container, so its handlers bind to its own buses, and closing one app disposes only its own container. The Better Auth instance, its `authPool` and the postgres.js pool stay process-wide and are shared by every app in the process. The `LISTEN` connection does not: an app built to listen (the api's, section 5.4) opens its own, named `watchdog-listener:<pid>`, and closes it in its own `onClose`.

`NOTIFY` payloads are intentionally small. Subscribers re-query read models by `orgId`, `aggregateType`, and `aggregateId` under the appropriate tenant context.

### 5.2 Fanout path

```mermaid
flowchart LR
  A[Command handler commits transaction] --> B[Domain event emitted]
  B --> C[In-process event bus]
  C --> D[NOTIFY bridge handler]
  D --> E[(Postgres channel: watchdog_events)]
  E --> F[LISTEN subscriber in api]
  E -.->|when needed| G[LISTEN subscriber in worker]
  F --> H[Public SSE fanout]
  F --> I[Admin GraphQL subscription fanout]
  G --> J[Notification / background reactions]
```

For public surfaces, the fanout layer gates visibility using the authoritative public set from [DOMAIN.md](./DOMAIN.md). Incident events are public only after name whitelisting and only when the incident is not `draft`; the decision is based on the current read model.

### 5.3 NOTIFY bridge sketch

```ts
type DomainEventName =
  | 'service.status_changed'
  | 'service.created'
  | 'service.updated'
  | 'service.archived'
  | 'service.restored'
  | 'service.manual_override_set'
  | 'service.manual_override_cleared'
  | 'service_group.created'
  | 'service_group.updated'
  | 'service_group.deleted'
  | 'incident.created'
  | 'incident.draft_created'
  | 'incident.confirmed'
  | 'incident.updated'
  | 'incident.update_posted'
  | 'incident.state_changed'
  | 'incident.resolved'
  | 'incident.dismissed'
  | 'maintenance.created'
  | 'maintenance.updated'
  | 'maintenance.started'
  | 'maintenance.completed'
  | 'maintenance.deleted'
  | 'monitor.recovered'
  | 'monitor.threshold_breached'
  | 'monitor.ssl_expiry_warning'
  | 'uptime.rollup_refreshed';

type DomainEvent = {
  name: DomainEventName;
  orgId: string;
  aggregateType: string;
  aggregateId: string;
  occurredAt: Date;
};

const NOTIFY_CHANNEL = 'watchdog_events';

const EVENTS_TO_BRIDGE = new Set<DomainEventName>([
  'service.status_changed',
  'service.created',
  'service.updated',
  'service.archived',
  'service.restored',
  'service.manual_override_set',
  'service.manual_override_cleared',
  'service_group.created',
  'service_group.updated',
  'service_group.deleted',
  'incident.created',
  'incident.draft_created',
  'incident.confirmed',
  'incident.updated',
  'incident.update_posted',
  'incident.state_changed',
  'incident.resolved',
  'incident.dismissed',
  'maintenance.created',
  'maintenance.updated',
  'maintenance.started',
  'maintenance.completed',
  'maintenance.deleted',
  'monitor.recovered',
  'monitor.threshold_breached',
  'monitor.ssl_expiry_warning',
  'uptime.rollup_refreshed',
]);

export async function bridgeDomainEventToNotify(
  sql: import('postgres').Sql,
  event: DomainEvent,
): Promise<void> {
  if (!EVENTS_TO_BRIDGE.has(event.name)) {
    return;
  }

  // Built by the application and sent as one parameter, as DOMAIN's
  // LISTEN/NOTIFY channel sketch specifies.
  const payload = {
    eventName: event.name,
    orgId: event.orgId,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    occurredAt: event.occurredAt.toISOString(),
    version: 1,
  };

  await sql`select pg_notify(${NOTIFY_CHANNEL}, ${JSON.stringify(payload)})`;
}
```

The handler for append-only incident timeline updates keys on `incident.update_posted`. No PascalCase event names are used.

**As built (story 4.3).**
- The bridge is `src/shared/realtime/notify-bridge.ts`, and the payload is built by `toRealtimeEvent` in `src/shared/realtime/realtime-event.ts`.
- `occurredAt` is the bus's emit-time `meta.timestamp`.
- `uptime.rollup_refreshed` covers the whole organization, so it carries `aggregateType: 'organization'` and `aggregateId` equal to `orgId` (DOMAIN, LISTEN/NOTIFY channel sketch).

### 5.4 LISTEN subscriber sketch

**The pre-Epic 4 design sketch, kept for its reasoning.** The visibility gate is deliberately left abstract: Epic 4 must apply DOMAIN's full public-status-page visibility rule inside `withTenantTransaction`, not copy a draft-only query on the global connection.

The "As built" paragraph after the sketch describes what Epic 4 implemented, and where it differs from the sketch, the as-built text is the contract:
- The listener is a dedicated client, not `sql.listen` on the shared pool.
- A re-listen is detected by counting `onlisten` calls (`src/shared/realtime/notify-listener.ts`), and it sends a `resync`.
- The gate is the composed page, not a per-event visibility query.

```ts
type WatchdogNotifyPayload = {
  eventName: string;
  orgId: string;
  aggregateType: string;
  aggregateId: string;
  occurredAt: string;
  version: 1;
};

type RealtimeHub = {
  publishPublic(payload: WatchdogNotifyPayload): Promise<void>;
  publishAdmin(payload: WatchdogNotifyPayload): Promise<void>;
};

const PUBLIC_EVENT_NAMES = new Set<string>([
  'service.status_changed',
  'service.created',
  'service.updated',
  'service.archived',
  'service.restored',
  'service_group.created',
  'service_group.updated',
  'service_group.deleted',
  'incident.created',
  'incident.confirmed',
  'incident.updated',
  'incident.update_posted',
  'incident.resolved',
  'maintenance.created',
  'maintenance.updated',
  'maintenance.started',
  'maintenance.completed',
  'maintenance.deleted',
]);

export async function startWatchdogEventsListener(
  sql: import('postgres').Sql,
  realtimeHub: RealtimeHub,
): Promise<void> {
  await sql.listen('watchdog_events', async rawPayload => {
    const payload = JSON.parse(rawPayload) as WatchdogNotifyPayload;

    await realtimeHub.publishAdmin(payload);

    if (await isPubliclyVisibleEvent(sql, payload)) {
      await realtimeHub.publishPublic(payload);
    }
  });
}

declare function isPubliclyVisibleEvent(
  sql: import('postgres').Sql,
  payload: WatchdogNotifyPayload,
): Promise<boolean>;
```

**As built (story 4.4).** Only the api listens; `buildApp` listens only when asked, the api's entrypoint asks, and the worker opens no `LISTEN` connection. The listener holds a dedicated postgres.js client of its own, named `watchdog-listener:<pid>` in `pg_stat_activity`, rather than the shared pool, so `app.close()` can end it before the entrypoint closes the pool: closing first sends every hub subscriber `closed`, then unlistens and ends that client. Each notification is validated before it reaches the in-memory hub, which delivers to the organization's admin subscribers, and to its public subscribers only when the name is in `PUBLIC_EVENT_NAMES`. A notification that is not JSON, has a `version` other than 1, names an event outside the bridged set, or carries an invalid `orgId` is dropped and logged at `warn`, and the listener keeps running. postgres.js re-listens on its own after the connection is lost; every re-listen after the first is logged at `warn` and sends every subscriber, admin and public, a `resync`, because notifications sent while it was down are gone.

The public event-name whitelist is necessary but not sufficient. The gate must also enforce DOMAIN's Public status page rule: drafts are private, services must be public and unarchived, and incidents/windows naming only hidden services must not expose their data or affected-service ids. Tenant-scoped reads run inside `withTenantTransaction`; an absent row is not permission to publish. Epic 4 must define privacy-safe invalidation for deletion, archive and visibility changes, rather than assuming every event can be judged from a row that still exists. `aggregateType` never bypasses the whitelist. Draft dismissal emits `incident.dismissed` only, never `incident.resolved`.

**Decided 2026-10-18 (owner): the public stream sends the page, so the gate is the page itself.** A public SSE client receives the same document `/status/:orgSlug` returns: once when the stream opens, and again whenever that document changes. A bridged event whose name is on the public whitelist does not publish anything by itself; it makes the api compose the organization's public page again, through the same query and the same visibility rule (`src/shared/domain/public-page.ts`, moved there by story 6.5), and push the page to each open stream whose last page carried a different `ETag`. That applies DOMAIN's whole Public status page rule by construction, and it is the privacy-safe invalidation the paragraph above asks for: making a service private, archiving it or deleting a window pushes a page without it, while a change to a draft or to a hidden service changes no page and sends nothing. An admin-only event never triggers a composition, so it cannot reach a public client even as timing. Compositions are coalesced per organization and run only while the organization has an open stream. The uptime bars are not live: `uptime.rollup_refreshed` is admin-only, so new rollups reach a stream with its next push or refresh, or when it reopens.

A lost `NOTIFY` (section 5.1) leaves a stream showing the last page it was sent until the next public change or the next refresh. **The refresh** (decided 2026-12-31, owner; story 8.9): every `PUBLIC_STREAM_REFRESH_SECONDS` (default 300) the api composes the page of each organization with an open stream again, and sends it to the streams whose last page had another `ETag`. A composition that fails is tried once more after 5 seconds, and then waits for the next refresh. When the organization no longer exists, its streams end, and a reopened one gets the page's miss. A refresh and a reconnect compose at most 2 pages at the same time, so they hold at most 2 of the 10 database connections. A refresh that comes due during a round is skipped. A reconnect during a round starts one full round after it, so no page misses what happened while the connection was down. When the api's `LISTEN` connection is re-established, every open stream is recomposed and every admin subscription is told to re-read, because notifications sent while it was down are gone. No stream replays history, so none keeps a cursor; `Last-Event-ID` is ignored.

### 5.4.1 What bounds the anonymous surface

Decided 2026-09-21 by the Epic 3 retrospective (R-5, R-15), after the first anonymous route arrived with no bound of any kind. Epic 4's `/status/:orgSlug/events` inherits all four, and an SSE connection is long-lived, so each matters more there.

- **One page per GraphQL operation.** A mercurius validation rule (`src/server/graphql-public-page-limit.ts`) counts selections of `publicStatusPage`, aliases and fragments included, and refuses a second. One 6 KB request aliasing it a hundred times ran a hundred page compositions against a pool of ten connections. REST needs no equivalent: one request is one page. A query is limited in size too (decided 2026-12-23, owner): at most 1,000 tokens, words and punctuation alike, and at most 300 selected fields, counting a fragment and its fields each time it is used. A query for the public page may select at most 60, since the whole page is 45. Past any of these, it answers 400. Without the first, one anonymous 559 KB query repeating a single field kept the process busy for 27 seconds, and deep nesting overflowed the parser. Without the second, 3 KB of nested fragments would take about 16 hours to validate, or ask for 930 million dates from a page of five services. Full introspection, the largest query the schema needs, is 184 tokens and 240 fields; the whole public page is 72 and 45. A long list belongs in variables, which are not counted. A query sent as JSON, which mercurius would accept as a parsed document, is refused, because it never passes the parser. The WebSocket (section 5.5) takes only a `subscribe`, which mercurius parses without these limits, so there one message holds at most 16 KB, and a larger one closes the socket.
- **A rate limit by client IP.** `@fastify/rate-limit`, registered with `global: false`, so a surface opts in: the page through its route's `config.rateLimit`, and `/graphql` through an `onRequest` hook for every request that does not carry a valid session. The exemption is decided by resolving the session, never by the presence of a `Cookie` header: a junk, expired or forged cookie is anonymous and is rationed like none at all (audit 2026-10-05, F-02). Every GraphQL transport the server accepts is bounded the same way. A signed-in person gets a limit of their own, far above this one, with story 8.7 ("Signed-in people" below). Until then only their AI calls are counted and limited (section 5.7). The page's GET and HEAD share one bucket, unlike the catch-all routes (CORS bullet). The limiter counts by the address of the connection. Story 8.4 makes it the client's address ("One proxy" below); until then every caller behind a proxy shares the proxy's bucket. The limiter throws a `TooManyRequestsException`, because the error handler masks anything that is not an `ExceptionBase` and would answer 500 instead of 429. `PUBLIC_RATE_LIMIT_MAX` and `PUBLIC_RATE_LIMIT_WINDOW_MS` tune it; both default.
- **Cache validators.** `Cache-Control: public, max-age=PUBLIC_PAGE_MAX_AGE_SECONDS`, and an `ETag` over the body with `generatedAt` removed, since that field changes on every response and a tag over it could never match. A matching `If-None-Match` answers 304 with no body and no `Content-Length`. A match is RFC 9110's: the header may list several tags or be `*`, and tags are compared weakly, so one that a compressing proxy marked `W/` still matches. Neither the page nor the Atom feed sends `Last-Modified` or reads `If-Modified-Since` (decided 2026-12-23, owner). Some changes move no timestamp, such as deleting a window or the uptime bars rolling over at midnight UTC, so a date could call a changed page unchanged.
- **CORS for any origin, without credentials.** Only on the public routes under `/status`, which set the headers themselves: the global registration stays `origin: false`, because a page anyone may fetch is not one any site may read with a session attached. Helmet's default `Cross-Origin-Resource-Policy: same-origin` is relaxed to `cross-origin` there, or a browser could not read the response at all, and `ETag` and `Retry-After` are exposed, so a script can revalidate and can read when a 429 says to come back. The headers go on every answer under `/status`: the route's own; a router miss (such as `/status/x/` or `/status/a/b`), which a catch-all route in the page's file answers with the page's uniform miss. Misses are rationed although they read no data, so an anonymous caller cannot write unlimited log lines; each catch-all route, and Fastify's automatic HEAD route of each, keeps its own bucket of the page's size, not the page's bucket; and a malformed URL such as `/status/%E0`, which Fastify's `frameworkErrors` answers with a plain 400 that does not echo the path. "Under `/status`" is judged on the path as the router sees it. A request whose method the catch-all does not declare, or a failed async constraint, keeps Fastify's default answer, and no answer outside `/status` changes. With `frameworkErrors` set, Fastify now logs an `incoming request` line for every malformed URL app-wide. `If-None-Match` is not CORS-safelisted, so the page and the feed answer the preflight too.

**GraphQL repeats only a little of what a caller sends** (decided 2026-12-29, owner), with a session or without. GraphQL copies the caller's text into its own messages, and an alias into every item of a list, so over HTTP these are bounded:

- Of several wrong variables, only the first mistake is answered. A variable that is null where null is not allowed is refused before the operation runs, because GraphQL would refuse it again for every item of a list (`src/server/graphql-variables-check.ts`).
- A long message of GraphQL's own keeps its beginning and its end, about 1,000 characters at most (`src/server/graphql-error-formatter.ts`).
- The aliases of a query have at most 1,000 characters together, counting a fragment each time it is used, and a query has at most 1,000 lines, blank ones included. Past either, it answers 400 (`src/server/graphql-query-size.ts`).

Before, up to 100 mistakes each repeated the whole input, so 1 MB came back as 98 MB, and one long alias made 221 MB of it. Twenty callers who never read their answers filled 3.5 GB of memory. GraphQL also counts the lines from the start for every place that it names, so one wrong query of 1 MB held the process for 45 seconds. One null variable in a query of 2 KB was refused 16,720 times, which held it for 2.4 seconds. A `subscribe` on the socket has none of these limits: one message there holds at most 16 KB, and its answer names only the first mistake. The log holds nothing that GraphQL quotes from a caller: its refusal is one line with a fixed text, also that of a `subscribe`.

How `/status/:orgSlug/events` inherits them, decided 2026-10-18 (owner). The GraphQL page limit does not apply, since the stream is REST only. The rate limit counts stream openings by client IP. A stream is not cacheable (`Cache-Control: no-store`) and has no `ETag` of its own; each page it pushes carries that page's `ETag` as its SSE `id`. CORS is the page's: any origin, no credentials, and a preflight answer that admits `Last-Event-ID`. Because a stream is long-lived, three bounds are added that a request-shaped page never needed: at most `PUBLIC_STREAM_MAX_PER_IP` open streams per client IP (default 10) and `PUBLIC_STREAM_MAX_TOTAL` per api process (default 1,000), each answered beyond the cap with the same `TooManyRequestsException` 429; and every stream is closed after `PUBLIC_STREAM_MAX_LIFETIME_SECONDS` (default 3,600), after which the client reconnects. Closing the app ends every open stream and subscription, so shutdown is not held open by them.

How the subscriber routes inherit them, as built in stories 6.3 and 6.4 and recorded 2026-11-10 (owner). The GraphQL page limit does not apply, since they are REST only. `POST /status/:orgSlug/subscribers` has one rate limit by client IP, the stricter one, in a bucket of its own: `SUBSCRIBE_RATE_LIMIT_MAX` per `SUBSCRIBE_RATE_LIMIT_WINDOW_MS` (section 5.6). It replaces the page's limit and does not add to it, and boot refuses a subscribe limit looser than the page's. Each organization also has an hourly cap on subscribe requests (section 5.6). The route's answer is `Cache-Control: no-store` with no validators, because it changes state. CORS is the page's, and the route answers its own preflight, which admits `Content-Type`, so the catch-all's miss never answers it. The emailed links, `GET /status/:orgSlug/subscribers/confirm` and `GET` and `POST /status/:orgSlug/subscribers/unsubscribe`, each have a rate limit of the page's size in a bucket of their own. They are `no-store` with no validators and have no `OPTIONS` route: a link that changes state is never cached, and it is a navigation, not a cross-origin read. Every answer they give, a 429 included, carries the page's public headers.

Two more rules are part of the stream's contract, though neither is a cap.

**Heartbeat (story 4.5).**
- A stream is sent an SSE comment, `: heartbeat`, after every `PUBLIC_STREAM_HEARTBEAT_SECONDS` (default 30) with nothing else written.

**Backpressure (decided 2026-10-20, owner, story 4.6).**
- While a stream's socket has not drained, it is sent neither a page nor a heartbeat.
- The latest page wins. A stream holds at most one undelivered page, replaced by each newer one.
- On `drain`, the stream is sent that page only if its `ETag` differs from the last page it was sent, and the heartbeat is re-armed.
- A slow reader is never cut off for being slow. From story 8.6 on there is one exception, when the api holds too much that nobody reads ("The size of an answer" below). Otherwise only its lifetime ends it, so a reader that never drains still frees its place within `PUBLIC_STREAM_MAX_LIFETIME_SECONDS`.
- A refused opening has already cost one page composition, because a 404 for a missing page wins over a 429. The rate limit bounds that cost.

**Decided 2026-12-31 (owner), for Epic 8** (`docs/bmad/planning-artifacts/epic-8-open-decisions.md`). Every number is a setting in `src/config`, with the default given. Until the named story is merged, what stands above describes the running code.

**One proxy (story 8.4).** A reverse proxy that takes care of https may stand in front of the api. The setting is off by default.
- `TRUSTED_PROXY_ADDRESSES` lists the proxy's addresses or CIDR ranges, separated by commas. Empty means that there is no proxy, and then `X-Forwarded-For` is ignored. An entry that is neither an address nor a range, or a range that holds every address, fails boot.
- On a connection from a listed address, the client's address is the last entry of `X-Forwarded-For` that is not listed itself. If no such entry is left, or it is no address, the address of the connection counts. On any other connection it is the address of the connection, so a caller who sends the header without the proxy gains nothing.
- Every limit by client address uses it: the page, `/graphql`, the subscriber routes, the stream's caps and the routes under `/api`. An IPv6 address counts as its /64 network in each of them, and an IPv4 address in IPv6 form counts as IPv4.
- Better Auth gets this address from the api in a header of its own, which replaces whatever the caller sent, and its own limits use it.
- Nothing else is taken from the proxy. The public address comes from `BETTER_AUTH_URL` and `PUBLIC_BASE_URL`, never from `X-Forwarded-Host` or `X-Forwarded-Proto`.
- A `request-id` header counts as the request's id when it has 1 to 64 letters, digits, dots, dashes or underscores. Otherwise the api makes an id of its own.

**The size of an answer (story 8.6).**
- An answer over GraphQL holds at most `GRAPHQL_MAX_ANSWER_BYTES` (default 2 MB). A larger one is refused with a 400 that names the limit, and the work for it ends there. The whole public page with 200 services and their 90 days is about 1.3 MB.
- A query's text holds at most 20,000 characters, comments included.
- What callers have asked for and not read yet holds at most `UNREAD_ANSWERS_MAX_BYTES` (default 256 MB) in one api process, over REST, GraphQL and the public streams together. Past it, the api closes connections until the rest fits: those of the caller with the most unread bytes, first the one that has taken nothing for the longest time. A caller is a person, or a client address without a session.

**Signed-in people (story 8.7).**
- One person may send `MEMBER_RATE_LIMIT_MAX` requests (default 600) in each `MEMBER_RATE_LIMIT_WINDOW_MS` (default one minute), in all their sessions and organizations together. Every request with a valid session counts, except sign-up and sign-in: REST under `/api`, `/graphql`, and each `subscribe` on a live connection. Past it, the answer is 429 with `Retry-After`. A request with a body counts once for every 100 KB it begins, because the work grows with the size. The bytes that arrived count, so a body without `Content-Length` counts the same.
- Sign-up and sign-in always count by client address, with or without a session, and so does every other request under `/api` without a valid session: at most `PUBLIC_RATE_LIMIT_MAX` in its window, in a bucket of its own.
- One person holds at most `MEMBER_MAX_LIVE_CONNECTIONS` live connections (default 10; story 8.8). One more is closed with 4429.
- The counts are in memory, per api process, as the stream's caps are.
- **Accepted for v1.** The limit counts persons, and sign-up is open, so whoever signs up several times has several limits.

### 5.5 SSE handler skeleton

Public status pages use REST for initial state and SSE for live updates.

```ts
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

type PublicStatusStreamParams = {
  orgSlug: string;
};

export async function registerPublicStatusStreamRoutes(app: FastifyInstance) {
  app.get<{
    Params: PublicStatusStreamParams;
  }>('/status/:orgSlug/events', async (request, reply) => {
    const org = await app.cqrs.queryBus.execute({
      type: 'ResolveOrganizationBySlugQuery',
      slug: request.params.orgSlug,
    });

    return openStatusSseStream(request, reply, org.id);
  });
}

async function openStatusSseStream(
  request: FastifyRequest,
  reply: FastifyReply,
  orgId: string,
): Promise<void> {
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });

  const unsubscribe = request.server.realtime.publicEvents.subscribe(
    orgId,
    event => {
      reply.raw.write(`event: ${event.eventName}\n`);
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    },
  );

  request.raw.on('close', () => {
    unsubscribe();
  });
}
```

GraphQL subscriptions are admin-only and subscribe to the same API-process realtime hub after Better Auth session and active-org membership checks.

**Decided 2026-10-18 (owner).** The skeleton above predates the decision in section 5.4, so it is superseded where it differs. Two differences matter:
- **What the stream writes.** It writes the composed public page, not the `NOTIFY` payload. Each frame is unnamed, so `EventSource.onmessage` receives it. Its `id` is the page's `ETag`, and its `data` is the page's JSON.
- **The response headers.** `Cache-Control` is `no-store`, and the page's public headers are sent too (section 5.4.1).

An admin subscription carries the signal itself (`eventName`, `aggregateType`, `aggregateId`, `occurredAt`) for every bridged event of the organization it was admitted for, admin-only events included. The client then re-reads through the ordinary queries.

The session and the active organization are resolved from the upgrade request when the subscription opens. A periodic re-check (story 4.8) follows the first accepted subscription:
- It runs every `ADMIN_SUBSCRIPTION_RECHECK_SECONDS` (default 60).
- It re-checks the session, which must still belong to the same user, and membership of the organization the socket was admitted for. That is not the session's current active organization, so an operator who switches organization keeps the subscription they opened.
- A subscriber who signs out, whose session expires or who is removed from that organization is closed with 4401 within one interval.
- Each lookup is cut off at `min(interval, 10 s)`. A lookup that fails or runs out of time is repeated once, a second later, and the second failure closes the socket with 4500 (fail closed). The first re-check of a socket comes at a random moment within its interval, so sockets that opened together do not ask together (decided 2026-12-31, owner; story 8.8).

The upgrade is refused with 403 unless its `Origin` is `BETTER_AUTH_URL` or a trusted origin, because a browser attaches the session cookie to a cross-site WebSocket upgrade.

The upgrade is `GET /graphql`, so one without a valid session counts against section 5.4.1's anonymous limit, as every `/graphql` transport does. It is still answered 101 and `connection_ack`. The refusal comes at `subscribe`, before its query is read (story 8.5): `UNAUTHENTICATED`, then close 4401. The same applies to a member whose role is off the ladder, which is refused and not rationed.

Four bounds keep an admitted socket in check (story 4.7):
- One message holds at most 16 KB. A larger one closes the socket with 1009 (section 5.4.1).
- A socket with no accepted subscription within 10 s of its upgrade is closed with 4408.
- One socket holds at most 10 live subscriptions. Beyond that a subscribe is refused with `TOO_MANY_SUBSCRIPTIONS`, and the socket stays open.
- Queries and mutations sent over the WebSocket are refused, so HTTP `/graphql` stays their only transport. A `subscription` sent over HTTP is refused with a 400 before it runs (story 8.5).

Two more follow with Epic 8 (decided 2026-12-31, owner):
- **A message that cannot be used is refused before mercurius reads it (story 8.5).** That is JSON that is not an object, a `subscribe` whose query is not a text or that GraphQL's own validation refuses, and an `operationName` that the query does not hold. The caller gets an `error` in words meant for a client. The tenth refused message closes the socket with 4400, and so does a refused message without an id, because nothing can answer it. `connection_init`, `ping` and `pong` need none. The log gets one line for each socket, at `info`, with the number of refusals.
- **A connection whose client is gone is closed (story 8.8).** The api sends a ping every 30 seconds, and closes a connection that has not answered it when the next one is due. So a client that vanished frees its place within a minute.

### 5.6 Notification delivery

Decided 2026-10-06 (DEC-NTF, `docs/bmad/planning-artifacts/sprint-change-proposal-2026-10-06.md`). The data model and the rule for what notifies live in DOMAIN, Notification delivery. This section owns how delivery runs.

- **Triggered by durable history, not by events.** Every public change a subscriber is told about is already recorded durably: an `incident_updates` entry, or a maintenance window's own timestamps. The worker's notification pass reads, per organization, what was recorded since its cursor and writes what each confirmed subscriber is owed to the delivery ledger. Events and `NOTIFY` may wake the pass early to cut latency. They never decide whether a notification exists, because the bus does not retry and `NOTIFY` is not resent (section 5.1). A process that dies mid-pass loses nothing: the next pass starts from the cursor, and the ledger's unique key absorbs any repeat.
- **The cursor reads with an overlap.** A transaction can commit an entry stamped earlier than one the pass has already read, so each pass re-reads a configured margin behind its cursor. The ledger's unique key makes the overlap free.
- **Delivery is at-least-once.** A delivery is marked `sent` after the SMTP server accepts it, so a crash between acceptance and that write sends it again on the next pass. Exactly-once is not achievable over SMTP, and a duplicate is preferred to a loss.
- **Claiming and concurrency.** A pass claims due ledger rows with `for no key update skip locked`, never overlaps itself, and on shutdown waits for sends in flight, as every pass does (section 6.0). It runs as section 6.0's O(organizations) loop; no tenant-agnostic queue is introduced.
- **Retries.** A transient failure (a network error, an SMTP 4xx, or a 5xx before the recipient is named) is retried with exponential backoff, from about a minute up to about an hour between attempts, until a configured maximum, then marked `abandoned`. A permanent failure is a 5xx to `RCPT TO` whose enhanced code names the recipient's address: 5.1.x, except 5.1.7 and 5.1.8, which name the sender's, or 5.2.1, a mailbox that is switched off. It is marked `failed` at once. Any other 5xx, at login, `MAIL FROM`, `RCPT TO` or `DATA`, may pass, such as a full mailbox, or may mean that the server refuses WatchDog itself. It would recur for every email, so it is retried like a transient failure rather than failing every delivery due during the outage, and each pass logs its codes once (owner, 2026-10-21, story 6.2; widened to `RCPT TO` and `DATA` 2026-12-31, owner, story 8.10). The delays and the cap live in `src/config`.
- **The anonymous subscribe route** is bounded as section 5.4.1 records for the subscriber routes, and adds a per-address throttle on confirmation emails so the form cannot be used to mail-bomb someone. Every notification email carries a `List-Unsubscribe` header. v1 serves no HTML (ROADMAP, non-goals), so confirm and unsubscribe links land on API endpoints that answer in plain text.
- **Subscriber addresses never reach logs.** SQL debug logging prints no parameter values (story 9.13) before the notification module exists, and a delivery's `last_error` never contains the address.

**Decided 2026-10-21 (owner), for Epic 6.** These fill in the rules above. Every number is a setting in `src/config`, with the default given.

- **Logs are scrubbed first (story 6.1).** Before any address is stored, two places are scrubbed:
  - The `err` and `error` serializers scrub recursively: nested errors, each error of an `AggregateError`, a `cause`, and `ExceptionBase`'s serialized `cause`.
  - The fields postgres.js copies from a Postgres error (`message`, `detail`, `where`, `hint`, `internal_query`) are redacted. A duplicate subscription's unique-key violation names the address in `detail`.
- **The cursor** is one `notification_cursors` row per organization (DOMAIN, NotificationCursor).
  - Incident entries are read by `incident_updates.sequence`, and maintenance by its window's `created_at`, `started_at` and `completed_at`.
  - Each pass also re-reads everything recorded within `NOTIFICATION_CURSOR_OVERLAP_SECONDS` (default 300) before its previous read. `sequence` is insert order, not commit order, so a cursor over it needs the same overlap a timestamp does.
  - The pass runs every `NOTIFICATION_PASS_INTERVAL_MS` (default 30,000). In v1 nothing wakes it early: it only polls.
- **No lock is held across a send.**
  - A pass claims one due row at a time, the oldest, with `for no key update skip locked` in a short transaction. It leases the row by moving its `next_attempt_at` forward, then commits.
  - The oldest is the one due first, and of rows due at the same moment the one with the lowest `sequence` (DOMAIN, NotificationDelivery). One pass queues all its rows as due at the same moment, so a subscriber gets those changes in the order they were recorded. An email that had to be retried can still arrive after a later one (decided 2026-12-24, owner).
  - It sends outside any transaction, and records the outcome in a second transaction. So a slow SMTP server never holds a pool connection, and a crash mid-send leaves a lease that expires and is retried, which is the at-least-once rule.
  - Before sending, a pass drops any `pending` delivery whose maintenance window has been deleted, or whose incident or window the public page would now leave off. It reads the text and the affected services in one statement, so an edit cannot fall between the two.
- **Retry numbers.**
  - The first retry waits `NOTIFICATION_RETRY_BASE_SECONDS` (default 60). Each later wait doubles, up to `NOTIFICATION_RETRY_MAX_DELAY_SECONDS` (default 3,600).
  - After `NOTIFICATION_MAX_ATTEMPTS` (default 8) the delivery is `abandoned`.
  - With the defaults, the waits are 1, 2, 4, 8, 16, 32 and 60 minutes, so a delivery is abandoned about 2 hours after its first failed attempt.
- **Retention runs in the notification pass (story 6.9).** For each organization, after its queueing and before any dispatch, the pass deletes final deliveries and unsubscribed subscribers older than `NOTIFICATION_RETENTION_DAYS` (default 90), and pending subscribers whose token expired more than `SUBSCRIBER_PENDING_GRACE_DAYS` (default 7) ago (DOMAIN, Subscriber and NotificationDelivery). A final delivery stays for as long as the cursor can still read its change again, because without its row the change would be owed a second time. The prune's time counts inside the dispatch budget. A prune that fails is logged at `error`, and dispatch still runs.
- **Email transport.**
  - SMTP through `nodemailer`, configured by `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, and optional `SMTP_USER`, `SMTP_PASSWORD` and `SMTP_SECURE`. Compose points them at `mailpit`.
  - Emails are plain text only.
  - Every link in an email starts with `PUBLIC_BASE_URL`, the origin the api is reached at.
  - The unsubscribe link is signed with `NOTIFICATION_LINK_SECRET` (DOMAIN, Subscriber). The worker builds it for each email. Nothing per subscriber is stored for it, and both the api and the worker need the secret.
  - Each notification carries a `List-Unsubscribe` header with the subscriber's unsubscribe link, and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058).
- **An address that is refused for good (story 8.10).** A subscriber whose address is refused for good again and again, for at least 7 days, is unsubscribed (DOMAIN, Subscriber). The log says how many, never which.
- **Speed (story 8.11).** Emails go out one at a time, each over a connection of its own.
  - A pass that ends because its time is up, with emails still due, is followed by the next one at once, whatever `NOTIFICATION_PASS_INTERVAL_MS` says. An organization whose sending failed in a pass does not count as due for this, so it waits for the interval.
  - Every organization with due emails gets a turn before any gets a second one, and a pass goes on behind the organization that had the last turn.
  - The README states the measured speed, so an operator knows how long a large list takes.
- **The links act on GET.**
  - Opening the confirmation link confirms, and opening the unsubscribe link unsubscribes. Unsubscribe also accepts the one-click POST.
  - Both answer in plain text.
  - A wrong, expired or already-used token gets one uniform plain-text answer.
  - That a mail scanner may open a link before the person does is accepted for v1.
  - Their bounds are in section 5.4.1, with the subscribe route's.
- **The subscribe route** is `POST /status/:orgSlug/subscribers` with `{ email }`.
  - It answers 202 with the same body whatever the address's state (DOMAIN, Subscriber), so it cannot be used to test whether an address is subscribed.
  - An unknown slug gets the public page's uniform miss.
  - Its rate limit by client IP is its own, in place of the page's: `SUBSCRIBE_RATE_LIMIT_MAX` (default 5) per `SUBSCRIBE_RATE_LIMIT_WINDOW_MS` (default one hour). Boot refuses a maximum above `PUBLIC_RATE_LIMIT_MAX` or a window shorter than `PUBLIC_RATE_LIMIT_WINDOW_MS`, so it is never looser than the page's (section 5.4.1).
  - It applies DOMAIN's per-address throttle.
  - Each organization takes at most `SUBSCRIBE_MAX_PER_ORG_PER_HOUR` of these requests an hour (default 200), so callers on many IPs cannot make its form email strangers without end (decided 2026-12-23, owner). Past it, every request for that organization answers 429, whatever the address. A request counts even when it sends no email; otherwise the last free place would show whether an address is subscribed. The count is in memory, per api process, as the stream's caps are. No cap spans organizations, so an attack on one page never closes another's form; someone who creates many organizations gets a cap for each.
  - Its preflight admits `Content-Type`.
- **The public feed** is Atom only, at `GET /status/:orgSlug/feed.atom`, served by the `notification` module.
  - It holds the organization's latest 50 notifiable public changes, newest first, with ties settled by id, and each entry's id is a stable `tag:` URI.
  - It reads candidates 100 at a time and at most 1,000, so an anonymous request never walks an unbounded history. When hidden changes fill that scan, the feed holds fewer than 50 (owner, 2026-10-22).
  - It applies the same public-page rule as the page and the emails.
  - It inherits section 5.4.1's bounds: the rate limit, cache validators (`ETag` and 304) and CORS without credentials.
  - Its XML is built by hand, with escaping, and needs no new dependency.
- **One rule for what is public.** The Public status page rule lives in `src/shared`: the rule in `src/shared/domain/public-page.ts` (story 6.5), and the SQL for a visible service and a public timeline entry in `src/shared/db/public-page-sql.ts` (story 6.6). The status page, the feed and the notification pass apply the same code, and none keeps a copy; `public-rule-copies.spec.ts` fails on one. The `notification` module's reads of `incident_updates` and `maintenance` are listed in the foreign-table allowlist.

### 5.7 AI calls

Decided 2026-12-24 (owner), Epic 7 (`docs/bmad/planning-artifacts/epic-7-open-decisions.md`). AI.md owns what the AI is given, what it returns and what WatchDog adds. DOMAIN owns the tables: AiSettings, AiDraft, AiUsage and AiDigestProgress. This section owns how a call runs, what limits it, and what a caller is told. Every setting named here is in `src/config`, with the default given.

**One gate.** Every call to the provider goes through the `ai` module's call gate, and a spec fails on any other caller in `src`. The one exception is `pnpm run ai:check`, a single call that a person starts by hand to test the connection, and that no limit counts. The gate, in this order:

1. refuses when the server has no AI endpoint and key;
2. refuses when the organization has not switched AI on, which it reads afresh for each call;
3. removes email addresses and secrets from the texts (AI.md section 4.4);
4. refuses what only a mistake of ours could ask for: a prompt of more than 40,000 bytes, an answer of more than 8,000 tokens, or a call from inside a tenant transaction, which would hold a database connection until the model has answered;
5. counts the call, or refuses it when a limit is reached;
6. sends it, with no database transaction open;
7. writes one log line.

Each capability cleans its texts in the same way before it trims them to fit, so a long incident never meets step 4.

**The limits.**

| Setting | Default | What it limits |
|---|---:|---|
| `AI_DAILY_CALLS_PER_PERSON` | 20 | One person's calls, in all their organizations together |
| `AI_DAILY_CALLS_PER_ORGANIZATION` | 40 | One organization's calls, the Monday digest included |
| `AI_DAILY_CALLS_TOTAL` | 100 | All calls of the server. The worker's Monday digests get at most half of them |
| `AI_CALL_TIMEOUT_MS` | 45,000 | How long one call may take |

- Each limit is a whole number of at least 1. A server switches AI off by leaving the endpoint and the key empty.
- A day is a UTC day. The counts are rows in `ai_usage`, so they hold across processes and restarts.
- The gate raises three counts in one short transaction, each only while it is below its limit (`insert ... on conflict do update ... where calls < limit`): the person's, the organization's and the server's. A Monday digest has no person, so it raises the worker's count instead, whose limit is half of `AI_DAILY_CALLS_TOTAL`, rounded up. If one is at its limit, none is raised. Reading a count first and writing it later would let two calls take the last place.
- A call counts from the moment before it is sent. One that fails, times out or is filtered counts too, because it may have been billed.
- Nothing repeats a failed call by itself, neither the gate nor the adapter. A person can ask again, and the Monday digest has its own rule below.
- The owner kept the 45 seconds after story 7.1's real call (2026-12-25), in which a small draft of 367 tokens took 4.2 seconds. At that speed they are enough for about 3,900 tokens. The time limit ends a longer answer, and the caller is told that AI assistance is not available.
- **What the limits cost.** A prompt holds at most 40,000 bytes, which is at most 40,000 tokens and a few for the message markers, because OpenAI's published tokenizers never make more tokens than a text has bytes. An answer, reasoning included, holds at most 8,000 tokens. Both numbers are fixed in code. At the prices of 2026-12-25 for a Global deployment (AI.md section 2.0), one call costs at most about $0.009, and 100 calls a day at most about $0.90 a day or $28 a month. A Data Zone deployment costs up to a fifth more.
- **Accepted for v1.** Anyone who can sign up can switch AI on for an organization of their own and use up the server's calls for the day. Everyone's AI then answers "limit reached" until midnight UTC, and the Monday digests wait as well. One person can also create any number of organizations with the digest on. These take turns with everyone else's, so with some thousands of them the others get a digest only now and then. The bill stays under the limit, and nothing else is affected.

**One AI call per GraphQL operation.** A validation rule counts the mutations that call the provider, aliases and fragments included, and refuses a second one, as section 5.4.1's rule does for the public page. Under that section's size limits alone, one request could hold 82 of them, run one after another. REST needs no equivalent.

**The request waits.** The answer comes in the same request, because the model needs seconds, not minutes, and a person is waiting for it. A reverse proxy in front of the api must therefore allow a request to take 60 seconds. A client that gives up early loses only the answer to a question: a draft is stored, and can be read later.

**What a caller is told**, the same over REST and GraphQL:

| When | Answer |
|---|---|
| The server has no AI endpoint and key; or the provider fails, takes too long, filters the text, or returns something unusable | 503: AI assistance is not available |
| The organization has not switched AI on | 409 |
| A limit is reached | 429, naming the limit and saying that it ends at midnight UTC. REST adds `Retry-After` |
| There is nothing to draft: the incident is not resolved, or is a dismissed draft; or nothing happened in the week | 409, and no call is counted |
| The week's uptime is not complete yet, or no longer (below) | 409, saying which, and no call is counted |
| A mistake of ours, which step 4 of the gate refuses | 500, like any other fault, logged at `error`; no call is counted |

Every other part of WatchDog works the same whatever AI answers: no other command or query waits for the provider or depends on it.

**What the logs hold.** One line per call: its purpose, the organization and user ids, the deployment, the outcome, the provider's status, error code and request id, the time it took, and the token counts. Never a prompt, an answer, a question or the key. The provider's own error text may repeat the prompt, so it is dropped where the answer is read, and reaches neither a log nor a caller.

**From a draft to the real thing.** The `ai` module writes only its own tables. The module that owns a thing accepts the draft of it: `PostIncidentUpdateCommand`, `TransitionIncidentCommand` and `SavePostmortemCommand` take an optional `aiDraftId` beside the text the person approved. The row they write names the draft, in the same transaction, so an approval cannot be lost as an event's work can (section 5.1), and a draft cannot be accepted twice. A command that names a draft must carry a text, because the default text of a move would otherwise pass as an approved draft, and a blank text counts as none. A draft that retention deletes at that moment answers 404, like an unknown one: the foreign key refuses the row, and no lock could prevent it, because `watchdog_app` may not lock a draft. DOMAIN, IncidentUpdate and Postmortem, own the record.

**The Monday digest.** The worker's AI pass is a loop of its own beside the ones in section 6.0, under the same three rules. It runs every `AI_PASS_INTERVAL_MS` (default 60,000). On a server without an AI endpoint and key it only does the retention below.

- **When one is due.** The organization has the digest switched on; its latest week, Monday to Sunday in UTC, ended after it was switched on; the week's uptime is complete; and the week is not finished yet (DOMAIN, AiDigestProgress). Only the latest ended week counts.
- **When a week's uptime is complete.** `uptime_rollup_progress.refreshed_through` has reached its Sunday, and an hour has passed since it ended, because a check that began on Sunday can be stored after midnight (DOMAIN, UptimeRollup). So the first digests come after 01:00 UTC on Monday. A week with a day that `ROLLUP_RETENTION_DAYS` has already deleted is not complete, and never will be.
- **A member can ask for one too,** of any week with complete uptime (AI.md section 3.3). It does not replace the Monday one.
- **One call per pass, and at most 5 seconds beside it.** A pass goes through the organizations in turn, the oldest first, until it has sent one call or has run for 5 seconds. The next pass goes on where it stopped. Without this, a server with a few thousand organizations would keep a pass running until a healthy worker looked stuck. A week in which nothing happened (AI.md section 3.3) is finished without a call.
- **At most three tries a week.** The second comes at least an hour after the first, and the third at least a day after the second, so a provider that is down for a morning does not cost the week's digest. The transaction that counts a call also records the try. So a call that a limit refuses is not a try, a worker that dies during the call does not repeat it without end, and of two passes at the same moment only one makes the call. A failure before the call, such as a prompt that cannot be built, is a try as well. After the third, the week is finished without a digest, and that is logged at `error`. A prompt or an answer that the provider's content filter refuses finishes the week at once in the same way, because nothing sends the same prompt again by itself (AI.md section 2.0).
- **A digest is written once.** The digest and its finished week are stored in one transaction.
- **People keep half of the calls.** The worker makes at most half of the day's calls, by a count of its own, so calls that people make do not use up its share. Digests that are left over follow on the next days. If the next week is due first, the week ends without a digest, and that is logged at `warn` with the organization's id.
- **Health.** A provider that fails costs a digest, never the worker's health. The pass fails only as the others do, when it cannot list the organizations or when every one of them fails. `AI_PASS_INTERVAL_MS` must be below `WORKER_PASS_OVERDUE_MS`, as every loop's interval must. When the server has an AI endpoint and key, boot also refuses an interval and an `AI_CALL_TIMEOUT_MS` that together leave less than 10 seconds below it, because a slow answer would make a healthy worker look stuck.

**Retention.** For each organization that the AI pass visits, in the same turn and the same 5 seconds, it deletes the drafts that nothing names. It deletes the old counts in one statement. Both go once they are older than `AI_DRAFT_RETENTION_DAYS` (default 90, at least 1; DOMAIN, AiDraft and AiUsage).

**Shutdown.** The api ends its waiting calls as soon as it is told to stop, and their requests answer 503, because a call may take 45 seconds and a restart should not wait for it. The worker starts no new digest, and waits for the call in flight, which fits the 90 seconds that Compose gives it.

**Only the api and the worker switch the real provider on.** `src/api.ts` and `src/worker.ts` ask `buildApp` for it, as `src/api.ts` does for the realtime listener. Any other app, such as a test's, gets the unavailable provider unless it registers a fake one. A test that starts the real api or worker in a process of its own gives it an empty endpoint and key, which win over `.env`. So a test run on a machine whose `.env` holds a key never makes a paid call. CI holds no key.

---

## 6. Multi-tenancy enforcement

WatchDog uses a shared PostgreSQL database with tenant isolation by `org_id`. Every WatchDog tenant-scoped table carries `org_id` as a text FK to Better Auth's `organization.id`. Better Auth-owned user, session, account, verification, organization, team, membership, invitation, and role tables sit outside WatchDog tenant-scoped RLS policies.

Enforcement layers:

1. Application code never trusts `orgId` from request input.
2. Authenticated routes and resolvers resolve active org and role through `resolveOrganizationContext`; public reads use the pre-tenant slug lookup. Centralized CQRS context middleware remains planned.
3. `withTenantTransaction` validates the resolved org id shape before opening the tenant transaction; see [Request lifecycle](#3-request-lifecycle).
4. Repository operations run inside transactions.
5. Each transaction sets `SET LOCAL app.current_org_id`.
6. PostgreSQL RLS policies enforce `org_id = current_setting('app.current_org_id', true)`.
7. The app connects as a non-superuser role so RLS cannot be bypassed accidentally.
8. Table owners are not used for normal application traffic; `FORCE ROW LEVEL SECURITY` is enabled on WatchDog tenant tables.


### 6.0 How the worker finds tenant work

The `worker` entrypoint runs outside any request, so nothing has resolved an organization for it. Every tenant-scoped WatchDog table is under RLS, and `app.current_org_id` is unset until a tenant transaction opens — so a worker query written the obvious way, scanning `maintenance` for due windows, returns nothing at all. It fails closed, silently, and a scheduler that finds no work looks exactly like a scheduler with no work to do.

**The worker enumerates tenants from Better Auth's `organization` table, then processes each under its own tenant transaction.** That table is outside WatchDog's tenant RLS by the decision in section 6.4, which makes it the one place a process with no organization can legitimately learn which organizations exist. No `BYPASSRLS` role is introduced, and `watchdog_app` needs no additional privilege: the per-organization work still runs under `withTenantTransaction` and is still scoped by policy.

```text
for each organization id in Better Auth's "organization"
  withTenantTransaction(orgId, do the pass for that tenant)
```

Two consequences worth stating rather than discovering later:

- A pass is O(organizations) transactions, whether or not a given organization has work. For a self-hosted status page that is the right trade against introducing a privileged role to ask one cross-tenant question. If it ever stops being the right trade, the answer is a tenant-agnostic queue table, not a role that can read everything.
- Each organization's pass is independent. One tenant's failure must not abandon the rest, so a pass records and continues rather than aborting.

Three rules keep a pass from damaging the process that runs it, each from a defect the Epic 2 retrospective found (R-6):

- **A pass never overlaps itself.** A tick that arrives while a pass is still running logs and skips. Two passes would contend on the same rows, fan out duplicate recomputations, and pile up on the connection pool under load.
- **Tenant discovery failing costs one pass, not the worker.** Discovery is the single query outside the per-tenant loop, so it sits inside its own guard: nothing awaits a scheduled pass, and an unhandled rejection ends the process.
- **Shutdown waits for work in flight.** On a signal the worker finishes the pass in flight, then closes the app, which drains event handlers before the connection pool closes. A deploy landing just after a transition commits would otherwise cut off the recomputation it triggered, and nothing re-emits that event.

**Every pass also reconciles.** After a tenant's scheduled work, the pass recomputes that tenant's service status through `RecomputeServiceStatusCommand`, opens a draft for any monitor at its threshold that no breach event opened (`ListMonitorsAtThresholdQuery`, then `CreateDraftFromMonitorCommand`), and refreshes the tenant's uptime rollups through `RefreshUptimeRollupsCommand`. Status recomputation is event-driven and the events are one-shot, so a handler that failed leaves a derived column wrong with nothing to re-trigger it. The recomputation is idempotent and writes nothing when the answer has not moved; a correction is logged, because it means an event was lost. See DOMAIN.md, Status recomputation.

This is the shape for every scheduled task: maintenance transitions, monitor execution, uptime rollups, partition maintenance, notification dispatch, and the Monday AI digest.

### 6.0.1 Monitor check scheduling

Decided 2026-10-06 (DEC-MON M7, `docs/bmad/planning-artifacts/sprint-change-proposal-2026-10-06.md`). Checks are network calls bounded only by each monitor's `timeout_seconds`, so they do not run inside the maintenance pass: one tenant's slow targets would delay every organization's maintenance transitions and reconciliation.

- The worker runs checks in a loop of their own. A tenant-discovery failure costs one tick, and shutdown waits for checks in flight. A tick does not wait for checks (decided 2026-10-18, owner, Epic 5 retrospective DR-1): it queues every due monitor not already queued or running, through the limiter below, and completes once its listings are done. Checks finish detached, so one organization's slow targets cannot hold up the next tick for every other organization. "Never overlaps itself" becomes "never checks one monitor twice at once": a process-wide registry of queued and running monitor ids skips a monitor still registered, and releases an id on every outcome. A check that waits for a slot re-reads its monitor when it gets one, and is skipped if the monitor is gone, disabled, on an archived service or no longer due, so it never runs on the row it was listed with.
- Each tick enumerates tenants as above. Per organization, a monitor is due when it is enabled, its service is not archived, and `last_checked_at + interval_seconds` has passed; a monitor never checked is due.
- Checks run under a process-wide concurrency cap set in `src/config`, so one organization with many monitors cannot exhaust the connection pool or the network for everyone else.
- A check that exceeds its timeout is recorded as a failure whose error code says so.
- The cap admits checks round-robin by organization, first in first out within one, so an organization with many due checks cannot hold the queue.
- On shutdown, checks still waiting for a slot are not started and stay due for the next worker; checks already running finish, and shutdown waits for them and their records.
- The monitor loop's health is a stall rule, not a pass duration. Work is unsettled when checks are queued or running, or a check has failed since the last settle; the tick fails when work is unsettled and no check has settled for `WORKER_PASS_OVERDUE_MS`. Only a check that was recorded, or rightly skipped (re-read miss, or a record that finds the monitor gone), settles. A check whose run or record rejected does not: its failure stays pending until a later check settles or a tick finds nothing due with the registry empty, so health turns red when nothing is saved for the window. The rule is process-wide: health is red only when nothing at all is saved, and one organization whose records fail shows in the `error` logs, not in health. The clock is monotonic and restarts when the registry goes from empty to non-empty, unless a failure is pending; once the limiter is closed for shutdown the rule is not applied. Health therefore turns red within about 2 x `WORKER_PASS_OVERDUE_MS` of the last settled check, and a backlog alone never turns it red. `WORKER_PASS_OVERDUE_MS` must exceed the longest check timeout (60 s) plus recording; this is documented, not enforced at boot, because `assertWorkerIntervals` enforces only overdue > interval and tests use short values.
- Fairness does not create capacity. With many organizations that each hold a slow check, every one waits about backlog / `MONITOR_CHECK_CONCURRENCY` x timeout. Raise `MONITOR_CHECK_CONCURRENCY` for that (owner, 2026-10-18).
- The deployment's stop grace period must exceed the longest check timeout (60 s) plus recording. The Compose stack sets 90 s.
- The registry is per process. One worker process runs per database. The Docker Compose stack runs one. The due query claims nothing, so two workers would check the same due monitors twice. Claiming rows is not designed yet.

### 6.1 Role provisioning

Role creation is environment-owned, not committed migration SQL with embedded passwords.

- `watchdog_owner` owns schema and runs migrations through `DBMATE_DATABASE_URL`.
- `watchdog_app` is a login, nosuperuser runtime role used by `api`, `worker`, and tests through the app `DATABASE_URL`.
- In Docker Compose, `watchdog_app` is created by a Postgres init script mounted into `/docker-entrypoint-initdb.d/` and parameterized by environment variables.
- In CI, an explicit setup step creates `watchdog_app` with `watchdog_app_test_password` before integration tests.
- Passwords come from environment per environment and are never committed in SQL files.
- Grants may live in migrations, but they should use `ALTER DEFAULT PRIVILEGES` so future WatchDog tables and sequences auto-grant to `watchdog_app`.

Illustrative grant shape for migrations:

```sql
grant usage on schema public to watchdog_app;
grant select, insert, update, delete on all tables in schema public to watchdog_app;
grant usage, select on all sequences in schema public to watchdog_app;

alter default privileges in schema public
grant select, insert, update, delete on tables to watchdog_app;

alter default privileges in schema public
grant usage, select on sequences to watchdog_app;
```

The owner/app URL split is mandatory under `FORCE ROW LEVEL SECURITY`: migrations run as `watchdog_owner`; application traffic runs as `watchdog_app`.

**Partition maintenance without owner credentials.** Decided 2026-10-06 (DEC-MON M5). Creating `check_results` partitions and dropping expired ones is DDL, which only the table owner may run, and the worker is `watchdog_app`. The worker never receives owner credentials. Instead a migration creates `SECURITY DEFINER` functions owned by `watchdog_owner`, each with a fixed `search_path` and no SQL beyond the partition names it computes itself: one creates the partitions for the coming months, and one drops partitions wholly older than a retention passed as an argument. It drops each in a single statement, because an explicit detach first turns the partition's foreign keys into standalone ones, and removing those deadlocks with ordinary writers. A third, `check_results_retained_from()`, reads the first day of the oldest remaining partition from the catalog, which the rollup refresh needs to tell a day lost to retention from one never checked (Epic 5 story 5.11). `watchdog_app` is granted `EXECUTE` on those three functions and nothing more. The worker calls them each pass with `CHECK_RESULTS_RETENTION_DAYS`, and keeps at least two months of future partitions, so a worker outage across a month boundary does not refuse inserts. Each partition the function creates gets the treatment DOMAIN's partitioning section requires. Within a pass, uptime rollup refresh and catch-up (DOMAIN, UptimeRollup, decided 2026-10-09) run before partition maintenance, so a day is normally rolled up before retention drops its raw results. Decided 2026-12-31 (owner; story 8.14): when an organization's refresh has failed, maintenance keeps the months whose days it still needs, for at most 30 days beyond `CHECK_RESULTS_RETENTION_DAYS`. After that they are dropped, and the next refresh logs the range as lost to retention, so a refresh that never succeeds cannot fill the disk. An organization whose progress cannot be read counts as needing every day, within the same 30 days. The drop function and the setting take no retention below 7 days, so the application role cannot drop the results of the last week. `watchdog_app` can read dbmate's `schema_migrations` and not write it, so the runtime cannot mark a migration as applied that never ran.

`api` and `worker` enforce the split at boot. Before serving or doing any work, each reads `rolsuper` and `rolbypassrls` for its connection's role and refuses to start if either is set (`src/shared/db/runtime-role.ts`). RLS is the only tenant boundary, since no repository adds an `org_id` predicate, and a superuser or BYPASSRLS role is exempt from every policy. In Compose the owner is the Postgres superuser, one line from `DATABASE_URL` in `.env.example`. Before the guard, swapping the two URLs served every tenant's rows to anyone, `/status/:orgSlug` included (Epic 3 retrospective, R-14).

### 6.2 Transaction GUC contract

```sql
begin;

set local app.current_org_id = 'org_123';

-- repository SQL here

commit;
```

`SET LOCAL` is transaction-scoped. It disappears after commit or rollback.

One detail that matters when reasoning about the policies below: after a transaction that set the GUC commits, `current_setting('app.current_org_id', true)` on that connection returns the **empty string**, not NULL. A custom GUC reverts to its reset value, and for a setting never given a global value that value is `''`. NULL is only observed on a connection that has never set it at all, so the result is connection-state dependent under a pool.

Both fail closed, because `org_id = ''` is false and `org_id = NULL` is NULL, and neither matches a row. The consequence is a rule rather than a caveat: a policy must never treat "unset" as "unrestricted". Nothing of the form `current_setting(...) is null or ...` belongs in a tenant policy, and `coalesce` on the GUC is equally dangerous. `src/shared/db/tenant-transaction.integration.test.ts` pins this behaviour.

**Isolation.** A tenant transaction runs at Postgres's default, READ COMMITTED, read write, unless asked otherwise. Each statement then sees what had committed when that statement began. So sharing a transaction neither serializes a read-check-write, which needs a row lock, nor makes several reads one answer. A read that must describe one instant passes `{ isolation: 'repeatable read', readOnly: true }` to `withTenantTransaction`: every statement sees the snapshot taken at the transaction's first, and a read-only transaction at that level cannot fail with a serialization error, having nothing to conflict. The public status page reads this way. Its handler once claimed a single answer from a shared READ COMMITTED transaction (Epic 3 retrospective, R-3). A consistency claim names its isolation level, and a test backs it.

### 6.3 Policy shape

Every WatchDog tenant-scoped table that carries `org_id` uses the same shape. `enable row level security` is immediately followed by `force row level security`.

This is enforced rather than remembered. `src/shared/db/tenant-rls-coverage.integration.test.ts` reads `pg_class` and `pg_policy` for every table carrying an `org_id` column and fails unless each has RLS enabled, forced, and at least one policy. It catches the case behavioural tests cannot: a new table shipping with the column and without the policy. It also catches a dropped `FORCE`, which behavioural tests miss entirely because the application connects as `watchdog_app` rather than the table owner.

```sql
alter table service_groups enable row level security;
alter table service_groups force row level security;

create policy service_groups_org_isolation
on service_groups
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table services enable row level security;
alter table services force row level security;

create policy services_org_isolation
on services
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table incidents enable row level security;
alter table incidents force row level security;

create policy incidents_org_isolation
on incidents
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table incident_updates enable row level security;
alter table incident_updates force row level security;

create policy incident_updates_org_isolation
on incident_updates
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table incident_service_impacts enable row level security;
alter table incident_service_impacts force row level security;

create policy incident_service_impacts_org_isolation
on incident_service_impacts
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table maintenance enable row level security;
alter table maintenance force row level security;

create policy maintenance_org_isolation
on maintenance
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table maintenance_services enable row level security;
alter table maintenance_services force row level security;

create policy maintenance_services_org_isolation
on maintenance_services
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table monitors enable row level security;
alter table monitors force row level security;

create policy monitors_org_isolation
on monitors
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table check_results enable row level security;
alter table check_results force row level security;

create policy check_results_org_isolation
on check_results
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table uptime_rollups enable row level security;
alter table uptime_rollups force row level security;

create policy uptime_rollups_org_isolation
on uptime_rollups
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

alter table subscribers enable row level security;
alter table subscribers force row level security;

create policy subscribers_org_isolation
on subscribers
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);
```

### 6.4 Auth tables excluded

Better Auth-owned tables are excluded from WatchDog tenant RLS. They are accessed only through Better Auth integration and explicit pre-tenant reads:

- slug to organization lookup for `/status/:orgSlug`
- authenticated user's organizations for the organization switcher
- active organization membership and role lookup before command/query context construction

After those reads resolve the Better Auth `organization.id`, WatchDog repositories use that id as `app.current_org_id` for tenant-scoped tables.

Every organization has a public status page from the moment it is created. There is no publish setting, and a service's `is_public` defaults to true, so creating an organization exposes a page that answers 200 with its name. Decided 2026-09-21 (Epic 3 retrospective, R-11), when story 3.2's criterion was found to claim that the uniform 404 prevented enumeration: it does not, and could not. What it does is reveal nothing beyond "not found".

The slug lookup is the one pre-tenant read an anonymous caller drives, so it gives every miss the same answer (DOMAIN, Better-Auth-owned references). Two pieces of wiring hold that. The query refuses a slug outside the slug rule before any SQL, with the same exception as an unknown one, so both surfaces, and Epic 4's event stream, inherit it by calling the query. And the router never answers first: its `maxParamLength`, 100 by default, is raised to Node's `http.maxHeaderSize`, which no request line can exceed, so every single-segment `/status/...` path reaches the handler. Before that, a slug longer than 100 characters got the router's own 404, which echoes the path (Epic 3 retrospective, R-8). A route that must answer every miss itself cannot rely on its params schema either: a schema failure is a 400.

### 6.5 Monitor target safety

Decided 2026-10-06 (DEC-MON M6, `docs/bmad/planning-artifacts/sprint-change-proposal-2026-10-06.md`). A monitor fetches a target an organization typed, from inside the worker's network, where the database, Mailpit, the API and a cloud provider's metadata service may all be reachable. A check must not become a way for one tenant to probe them (server-side request forgery).

- The worker resolves the target's host itself and refuses to connect to loopback, private (RFC 1918 and IPv6 unique-local), link-local (including `169.254.169.254`), unspecified (`0.0.0.0/8` and `::/96`, which includes the IPv4-compatible form), broadcast (`255.255.255.255`) and multicast addresses. The rule is applied to the address actually connected to, so a DNS answer that changes after validation is still refused.
- Self-hosters who mean to monitor internal services list allowed CIDR ranges in `src/config`, in the comma-separated `MONITOR_ALLOWED_CIDRS`. The list is empty by default, and an invalid entry fails boot.
- A NAT64 address (`64:ff9b::/96`) is judged by the IPv4 address it carries. The NAT64 range for local use (`64:ff9b:1::/48`) and carrier-grade NAT (`100.64.0.0/10`) are refused like private addresses, and the allowed list admits them (decided 2026-12-31, owner; story 8.13). The rule does not classify 6to4 (`2002::/16`), `::ffff:0:0:0/96`, `240.0.0.0/4` or `fec0::/10`, Teredo (`2001::/32`), `192.0.0.0/24` or `198.18.0.0/15` addresses. One resolver serves both the configure-time check and the connect-time guard (Epic 5 retrospective, DR-6). It queries DNS servers directly, so `/etc/hosts` entries and resolv.conf search domains are not seen at either time. It asks a second time within the same time limit when the first question gets no answer, so one lost packet does not fail a check (story 8.13). The connect-time guard is the guard. IPv4-mapped IPv6 addresses classify as the IPv4 address they carry.
- An HTTP check follows at most a small fixed number of redirects, applying the rule to each hop; a keyword check reads at most a capped number of bytes of the body.
- A refused target is recorded as a failed check whose error code names the refusal, never as a success. Configuring a monitor also applies the rule, so an operator learns early, but that is a courtesy: DNS can change, and the connect-time check is the guard. The configure-time check treats `localhost` and `*.localhost` as 127.0.0.1 and ::1 without a lookup, and otherwise resolves every address with a cancellable DNS resolver; one blocked address refuses, and the allowed list applies to all of them. A refusal names the host and the reason, never an address that came from a lookup. The check runs on an update only when the target changes. A lookup that fails or takes longer than 5 seconds accepts, since the connect-time check is the guard.

---

## 7. Auth integration

Better Auth is mounted as a Fastify plugin outside the CQRS bus. Auth is cross-cutting infrastructure, not a WatchDog domain module.

```text
Fastify
  -> Better Auth plugin
  -> auth/session decoration
  -> CQRS context middleware
  -> REST routes / GraphQL resolvers
  -> command/query buses
```

Responsibilities:

| Layer | Responsibility |
|---|---|
| Better Auth plugin | Session, user identity, organization plugin, teams, memberships, invitations, built-in org roles. |
| DBMate migrations | Sole migration source. Better Auth schema is generated, reviewed, committed, and run through DBMate. |
| Session middleware | Reads Better Auth session and attaches actor identity to request. |
| Organization context middleware | Resolves active org, validates org id shape, membership, and Better Auth role. |
| CQRS middleware | Injects `userId`, `orgId`, `orgRole`, and request metadata into command/query context. |
| Repositories | Set `SET LOCAL app.current_org_id` and execute raw SQL under RLS. |

DBMate is the only migration runner. The project must not run Better Auth's migrations independently at runtime.

Workflow:

```text
Generate Better Auth schema
  -> convert/review as DBMate migration
  -> commit migration
  -> run dbmate up in local/CI/container startup workflow
```

Resolved. Generated with `npx auth generate` against `better-auth@1.7.3` with the organization plugin and `teams.enabled`, then committed verbatim as `db/migrations/20260909214731_better_auth_schema.sql`, with the generated artifact kept at `db/better-auth-schema.sql`. That migration is the FK contract.

Frozen table names, all singular and all requiring double quotes in raw SQL:

| Table | Notes |
|---|---|
| `"user"` | `user` is a **reserved word** in PostgreSQL. Never write it unquoted. |
| `"session"` | Carries `"activeOrganizationId"` and `"activeTeamId"`, so active-org state needs no WatchDog table. |
| `"account"` | Credential and OAuth provider records. |
| `"verification"` | Email/token verification records. |
| `"organization"` | `"id" text primary key`, `"slug" text not null unique`. This is the FK target for every WatchDog `org_id`. |
| `"team"` | FK to `"organization"`. |
| `"teamMember"` | camelCase; folds to `teammember` if unquoted. |
| `"member"` | Org membership. `"role" text not null`, with no CHECK constraint. |
| `"invitation"` | `"teamId"` is plain `text` with no FK, unlike the other reference columns. |

Every column is camelCase (`"userId"`, `"organizationId"`, `"createdAt"`) and must be quoted too. WatchDog's own tables stay snake_case, so any query joining the two conventions quotes one side and not the other.

Three consequences worth stating plainly:

- `"member"."role"` is unconstrained text. The `owner`/`admin`/`member` ladder is a Better Auth convention, not a database guarantee, so the organization-context helper validates the value rather than trusting it.
- Better Auth reaches Postgres through Kysely over `pg`, which it brings as an optional peer. WatchDog's own data access stays on raw `postgres.js` and the two never share a connection. This does not breach the no-ORM non-goal, which governs WatchDog's data access, but the process does load two Postgres drivers.
- Better Auth's `pg` pool is process-wide and reference-counted. Each app holds it; its `onClose` hook drains the event bus and releases its hold. Only the last release ends the pool, after which another app cannot be built in that process. The shared postgres.js pool is closed separately by the entrypoint. The api's `LISTEN` connection, `watchdog-listener:<pid>`, is the app's own and is ended by its `onClose`, before the entrypoint closes the pool. The API's `graceful-server` exits the process after its shutdown steps; `app.close()` alone neither closes every shared connection nor exits the process (audit F-07).

`pnpm run auth:schema:check` regenerates against a migrated database and fails if anything is emitted, which is what pins the `better-auth` version to the committed contract. It runs in the `database` CI job. Upgrades to `better-auth` are expected to fail this check; the fix is a new migration plus a refreshed artifact, never an edit to the applied migration.

RBAC v1 uses Better Auth's built-in organization roles: `owner`, `admin`, and `member`. All three can perform v1 write actions. Finer editor/viewer roles are roadmap.


### 7.1 REST and GraphQL parity

The two surfaces have no shared source. REST validation is authored as TypeBox in `*.schema.ts` and drives Swagger; GraphQL is hand-written SDL in `*.graphql-schema.ts`, discovered by `loadFiles` and merged with `throwOnConflict: true`. A capability is therefore described twice, by hand.

**Decision: neither surface generates the other.** They stay independently authored, and `src/shared/api/contract/api-surface-parity.spec.ts` is the contract between them. If generation is ever introduced it runs TypeBox to SDL, never the reverse, because TypeBox already carries the length, format and example constraints Swagger needs and SDL cannot express them.

**Rules have one source and both surfaces apply it.** Field names agreeing is not inputs being judged alike: SDL types a slug as `String`, so a value REST's schema refuses reached the handler over GraphQL and was stored (audit 2026-10-05, F-01). Every length, format and range rule is written once, in the slice's TypeBox request schema, and the handler applies it, so both surfaces refuse the same values with a 400: REST through its route validation, which runs first and answers in Fastify's validation shape, and GraphQL through the handler's `ArgumentInvalidException`. REST's route validation stays as early feedback, not as the only check. It changes nothing on the way (decided 2026-12-31, owner; story 8.1): in a body a `null` stays `null`, an unknown field is refused, and no type is converted. Only path and query parameters, which are always text, become numbers and booleans, and under `/api` an unknown one is refused too. A public link ignores what it does not know, because mail programs and other sites add to a link. The handler validates with ajv, the engine Fastify uses, because TypeBox's own checker counts a string's length in graphemes and ajv in code points, so two engines would judge one schema differently (Story 9.1 review). The parity contract below compares names; the behavioural tests per mutation required by ROADMAP's GraphQL row compare refusals. Decided 2026-10-06 (`docs/bmad/planning-artifacts/sprint-change-proposal-2026-10-06.md`). If dependency-cruiser forbids a handler importing its own slice's `.schema.ts`, the rule source moves to the slice's `domain/` and this paragraph names it.

**Over HTTP, `/graphql` takes `POST` only** (decided 2026-12-23, owner). Any other `GET` or `HEAD` answers 405 with `Allow: POST`; the one `GET` it accepts is the WebSocket upgrade (section 5.5). mercurius refuses a mutation sent by `GET` but not one sent by `HEAD`, which Fastify serves from the same route, so a signed-in `HEAD` could run one.

The contract makes two assertions, and runs with the unit suite because it needs no database:

- **Coverage.** A capability reachable over one surface must be reachable over both. Every `<module>/<commands|queries>/<name>/` directory holding a `.route.ts` must hold a `.resolver.ts`, and the reverse.
- **Fields.** Where a capability describes a payload on both surfaces, the field names must agree. A field added to one and forgotten on the other fails the build, naming the field and both files.

This was verified against the repository as it stood: the boilerplate's `delete-user` shipped a route and no resolver, and the check reported it on its first run rather than tolerating it.

**One capability is REST-only by design: the public status stream** (`status-page/queries/open-public-status-stream`, `GET /status/:orgSlug/events`, story 4.5). It is Server-Sent Events, which has no SDL form, and the GraphQL equivalent would be a subscription, which is admin-only (section 5.5). So it has a route and no resolver. The parity spec names it, with that reason, in `REST_ONLY_BY_DESIGN`, which the coverage assertion skips. The exemption is held to the slice: an entry that names no discovered slice, or one that has no route or has gained a resolver, fails the spec, and any other capability reachable over one surface still fails coverage. Decided 2026-10-20 (owner).

**The `notification` module's public surface is also REST-only by design** (decided 2026-10-21, owner, Epic 6). That covers subscribe, confirm, unsubscribe and the Atom feed:
- Confirm and unsubscribe are links in an email, which must answer in plain text over GET (section 5.6).
- The feed is XML.
- A public GraphQL mutation would add an anonymous mutation surface that section 5.4.1 does not bound.

Each slice is named in `REST_ONLY_BY_DESIGN` with that reason, under the same rules as the stream. There is no admin GraphQL read of subscribers or deliveries in v1, because no requirement asks for one.

### 7.2 Long lists

Decided 2026-12-31 (owner; story 8.17), closing audit finding F-14. A list that grows with time comes in pages, the newest first: incidents, maintenance windows and AI drafts.

- `limit` says how many, from 1 to 100, and 50 without it. `after` is the id of the last item of the page before, and the next page begins behind it. A page with fewer items than `limit` is the last one.
- The order ends at `id`, so two pages never swap an item. An item that moves while somebody turns the pages, such as an incident whose start is edited, can appear twice or not at all.
- An `after` that names nothing in the caller's organization answers 400 and says to begin with the first page.
- What an organization has set up stays whole: services, groups and a service's monitors. So does the timeline of one incident.
- REST and GraphQL take the same two parameters (section 7.1).

---

## 8. Compose topology

Services:

| Service | Purpose |
|---|---|
| `postgres` | Primary database, DBMate migrations target, RLS, `LISTEN/NOTIFY` backplane. |
| `mailpit` | Local email sink for notification demos and tests. |
| `migrate` | One-shot migration runner using the owner database URL. |
| `api` | Fastify REST/GraphQL/SSE server using the app database URL. |
| `worker` | Monitor execution, maintenance transitions, uptime rollups, partition maintenance, email dispatch using the app database URL. |

One image is built for `migrate`, `api`, and `worker`; command decides runtime mode.

`docker-compose.yml` is the source of truth for this topology and is no longer duplicated here; a second copy in prose is exactly the drift this document set is trying to avoid. What the file encodes, and why:

- All three of `migrate`, `api` and `worker` share one `image: watchdog:dev` through a YAML anchor, so the stack builds once rather than three times.
- `api` and `worker` sit behind the `app` profile (decided 2026-10-18, owner, Epic 5 retrospective item 3). A bare `docker compose up -d` starts `postgres`, `mailpit` and `migrate`; `docker compose --profile app up -d` starts everything. The integration suites share the database with any running `worker`, and an unscoped worker pass checks their monitors, reconciles their statuses and drops their partitions (the retrospective saw all three in one run), so the `app` profile stays down while they run.
- `docker-compose.backplane.yml` (story 4.9) overrides this file to run the cross-process test as its own project, `watchdog-backplane`. That project has its own database volume, adds a `backplane-target` check target under the `backplane` profile, and publishes only the api, on `127.0.0.1:3100`. Its worker shares nothing with the dev stack's database, so it is the one exception to keeping the `app` profile down: it can run beside the integration suites. AGENTS.md gives the commands. The override needs Compose v2.24.4 or later.
- `migrate` runs `dbmate --wait ... up` as `watchdog_owner`; `api` and `worker` connect as `watchdog_app` and never see the owner URL. That split is what makes `FORCE ROW LEVEL SECURITY` meaningful, since a superuser bypasses RLS regardless.
- `api` and `worker` gate on `migrate: service_completed_successfully`, so neither starts against an unmigrated database.
- The `api` healthcheck targets `http://127.0.0.1:3000/live`, not `localhost`. Inside the container `localhost` resolves to `::1` first while Fastify binds IPv4, so a `localhost` probe is refused and the container never turns healthy.
- `/live` and `/ready` come from `@gquittet/graceful-server`. There is no `/health` endpoint.
- `worker` serves no HTTP, so its healthcheck runs `node dist/healthcheck.js`, which asserts that the last *completed* pass is recent. A heartbeat timer proves only that the event loop turns: a pass waiting on a promise that never settles leaves the timer firing and every later tick skipped (audit F-08). The worker records when each pass starts and completes, and the check fails once completion is overdue by more than the configured threshold. A pass that could not do its work rejects and is not counted. For the maintenance loop that means tenant discovery failed, or every organization visited failed, which includes the only one on a one-organization install. A pass over no organizations, or one where some organizations succeed, counts, so a fresh install is healthy. A worker cut off from its database therefore turns unhealthy once the threshold passes. Every loop the worker runs follows the same rule, except that the monitor loop's tick only queues checks, so it completes quickly and instead rejects on a stall: checks queued or running, or a failed one pending, with none recorded or skipped for the overdue window (section 6.0.1). A backlog alone does not turn it unhealthy.
- The three `AZURE_AI_FOUNDRY_*` settings reach `api` and `worker` from `.env`, and are empty by default. The backplane stack sets them empty itself, so it never holds a key (section 5.7). The other AI settings reach both the same way, with section 5.7's defaults, so a lower limit in `.env` also holds in the stack.
- Every setting that `src/config` reads stands in `.env.example`, and reaches the service that reads it. Unset, it has the default of the code (decided 2026-12-31, owner; story 8.3). The file itself fixes only `NODE_ENV`, `HOST`, `PORT` and the database addresses, and it has defaults of its own where the stack needs them, such as the mail server (`mailpit`, port 1025) and the example secrets. A spec compares the three lists and names each exception with its reason. A shorter retention in `.env` deletes older data on the worker's first pass, so `.env.example` says so beside each one.
- `api` has a stop grace period of 60 s, because a confirmation email may take 45 s (story 8.12). `worker` has 90 s (section 6.0.1).
- `WATCHDOG_APP_PASSWORD` reaches `postgres` so that `db/init/001-create-watchdog-app.sh` can create the runtime role on first volume initialisation, with no password in committed SQL.
- Every published port is bound to `127.0.0.1`, so only the machine the stack runs on can reach it (decided 2026-12-24, owner). The passwords and secrets this file falls back to are printed in the repository.
- `api` and `worker` refuse to start with one of the repository's example secrets when `BETTER_AUTH_URL` or `PUBLIC_BASE_URL` names another host than `localhost`, `127.0.0.1` or `[::1]` (decided 2026-12-24, owner; `src/config/example-secrets.ts`). The secrets are `BETTER_AUTH_SECRET`, `NOTIFICATION_LINK_SECRET` and the password in `DATABASE_URL`. The error names the variables and never quotes a value.

Guessed values are placeholders for local development only. Production-grade secret injection, TLS, backups, and deployment topology are outside this genesis architecture document.

---

## 9. CI

GitHub Actions verifies the backend without deploying it. CI mirrors the Compose owner/app role split: the owner role runs DBMate, and the app role runs tests under `FORCE ROW LEVEL SECURITY`.

The committed [workflow](../../.github/workflows/ci.yml) is the executable source of truth; its YAML is not duplicated here.

| Job | Current checks |
|---|---|
| `check` | Frozen-lockfile install, Biome, `tsc --noEmit`, dependency-cruiser and unit tests. No database or local `.env`. |
| `database` | Postgres service, restricted app role creation, `pnpm run db:migrate` using `DBMATE_DATABASE_URL`, Better Auth schema drift check as owner, integration and Cucumber E2E tests as `watchdog_app`. |
| `docker` | Build the shared image without pushing or booting it. |
| `compose` | Build the shared image, boot it as its own Compose project (`docker-compose.backplane.yml`, profiles `app` and `backplane`) with `up --wait`, and run `test:compose`: a worker-originated monitor breach reaches an api client's public stream and admin subscription. Prints the stack's logs on failure and always removes it with its volume. |

The toolchain is `tsx` in development and `tsc` plus `resolve-tspaths` in production, not native type-stripping (section 4). Corepack uses the package-manager pin, Node uses `.nvmrc`, and pnpm >= 12 reads `allowBuilds` from `pnpm-workspace.yaml`.

**Planned checks, not current CI coverage** (decided 2026-12-31, owner; story 8.20). The `compose` job already boots the built container. It will also ask that container for the public page, and run the k6 smoke test against it for ten seconds. That test only shows that everything answers.

**The load test** (decided 2026-12-31, owner; story 8.19) runs on a person's computer, because GitHub's machines are too uneven to measure on. It has to show that the public page answers 100 requests a second, 95 of 100 within 300 milliseconds, for an organization with 20 public services, 90 days of uptime for each and 3 open incidents. The page did not reach that on 2026-12-31, because every request composes it anew. So requests for one organization's page that arrive while it is being composed share the next composition. Each of them gets a page that is no older than its request.

Decided 2026-10-18 (owner): Epic 4 adds a `compose` job that builds the image, starts the whole stack as the separate `watchdog-backplane` project (`COMPOSE_FILE=docker-compose.yml:docker-compose.backplane.yml`, `COMPOSE_PROFILES=app,backplane`, `up --wait`, section 8), and runs the cross-process test ROADMAP's LISTEN/NOTIFY row asks for: a worker-originated change reaching an api client. It runs on every pull request, against its own stack rather than the `database` job's, so its worker cannot disturb the integration suites. It boots the built image, which is part of what Epic 8's container smoke test tracks; Epic 8 builds on it rather than adding a second boot.

CI does not deploy. Deployment is explicitly outside v1 genesis scope.

---

## Cross-links

- Domain model, entity relationships, RLS policy detail, state machines, status resolution, monitoring persistence, retention, and event catalog: [DOMAIN.md](./DOMAIN.md)
- Product overview, stack table, quickstart, scripts, and repo layout: [README.md](../../README.md)
- Agentic-AI product spec, provider port, prompt/IO shapes, and human-in-the-loop gates: [AI.md](./AI.md)
- v1 definition of done, phased milestones, roadmap, and non-goals: [ROADMAP.md](./ROADMAP.md)
