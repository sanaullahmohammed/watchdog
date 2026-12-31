# WatchDog

WatchDog is a self-hosted, multi-tenant status page platform for teams that want Statuspage-style service visibility without handing core operations to a managed SaaS. Organizations manage services, incidents, scheduled maintenance, endpoint monitoring, public status pages, and notifications from one backend-first application that runs locally through Docker Compose. Human-gated AI assistance is built in and uses your own Azure AI Foundry key.

## Current status

WatchDog is being built in phases (see [ROADMAP.md](./docs/genesis/ROADMAP.md)). v1 is an API: it serves JSON and GraphQL for an integrator to render, and ships no browser UI. As of 2026-12-31:

- **Runs today:** sign-up, organizations and active-organization switching (Better Auth); services, groups, archive/restore and manual status overrides; incidents with an append-only timeline; scheduled maintenance that starts and completes on time; monitoring checks, draft incidents after repeated failures and 90-day uptime data; one effective status per service; the public status page as JSON and as GraphQL `publicStatusPage`, with a live stream; admin GraphQL subscriptions; email subscriptions and an Atom feed; AI help for members once their organization switches it on (drafts of incident updates and postmortems, suggestions for an incident's impact and services, a weekly digest, and answers to questions about uptime, incidents and maintenance), with your own Azure AI Foundry endpoint and key; the admin REST and GraphQL API, with Swagger at `/api-docs`; a demo seed.
- **Try it:** these need no sign-in, and Compose serves them at `http://localhost:3000`. `:orgSlug` is an organization's slug, such as `acme-demo` after `pnpm run db:seed`.
  - `GET /status/:orgSlug`: status page JSON
  - `GET /status/:orgSlug/events`: live stream (SSE)
  - `GET /status/:orgSlug/feed.atom`: Atom feed
  - `POST /status/:orgSlug/subscribers` with `{"email": "you@example.com"}`: subscribe. Under Compose, the emails land in Mailpit at `http://localhost:8025`.
- **Planned for v1, not built yet:** hardening and release.
- **Progress:** [`sprint-status.yaml`](./docs/bmad/implementation-artifacts/sprint-status.yaml).

## v1 scope

### Tenancy/Auth (built)

Multi-tenant organizations, teams, memberships, active-org context, and Better Auth-based authentication; see [ARCHITECTURE.md](./docs/genesis/ARCHITECTURE.md) and [DOMAIN.md](./docs/genesis/DOMAIN.md).

### Services & Status (built)

Service/component management, grouping, archive/restore, and manual status overrides; see [DOMAIN.md](./docs/genesis/DOMAIN.md).

### Incidents & Maintenance (built)

Incident lifecycle, append-only updates, affected services, scheduled maintenance windows, and status transitions; see [DOMAIN.md](./docs/genesis/DOMAIN.md).

### Monitoring (built)

Synthetic HTTP(S), TCP, keyword-match, and SSL-expiry checks run by the worker, with draft auto-incidents after repeated failures and daily uptime rollups; see [DOMAIN.md](./docs/genesis/DOMAIN.md) and [ARCHITECTURE.md](./docs/genesis/ARCHITECTURE.md).

### Real-time (built)

Public SSE and admin GraphQL subscriptions receive domain-event fanout through the shared real-time backplane; see [ARCHITECTURE.md](./docs/genesis/ARCHITECTURE.md).

### Public Page (built as JSON)

Per-organization public status payload at `/status/:orgSlug`, with live updates and 90-day uptime history; see [DOMAIN.md](./docs/genesis/DOMAIN.md).

### Notifications (built)

Local demoable email through Mailpit, an Atom feed, and public email subscribe, confirm and unsubscribe; see [DOMAIN.md](./docs/genesis/DOMAIN.md) and [ROADMAP.md](./docs/genesis/ROADMAP.md).

### Agentic-AI (built)

Human-in-the-loop incident copilot, natural-language status-history query, and weekly digest generation behind a provider port; see [AI.md](./docs/genesis/AI.md).

## Stack

| Area | Choice |
|---|---|
| Runtime | TypeScript on Node >= 24, run through `tsx` in development and compiled with `tsc` + `resolve-tspaths` for production |
| Framework | Fastify 5, Awilix DI, Pino logs, Clean Architecture / DDD / CQRS / vertical slices |
| Data | PostgreSQL, raw SQL through `postgres.js`, repository ports/adapters, DBMate migrations, a seed script; status values stored as `text` with `CHECK` constraints |
| API | REST under `/api` with TypeBox schemas and Swagger at `/api-docs`; public routes under `/status`; GraphQL through Mercurius at `/graphql` |
| Realtime | Public REST + SSE; admin GraphQL subscriptions; Postgres `LISTEN/NOTIFY` for cross-process fanout |
| Auth | Better Auth as a self-hosted Fastify plugin, outside the CQRS bus |
| Testing | `node:test` unit/integration specs beside source, Cucumber/Gherkin E2E, a two-process Compose test, k6 load tests |
| Tooling | pnpm, single package (not a workspace), Biome lint/format, dependency-cruiser |
| Packaging | Multi-stage Alpine Dockerfile, non-root runtime, Docker Compose with healthchecks |

## Architecture at a glance

WatchDog follows the backend boilerplate's Clean Architecture, DDD, CQRS, functional-programming, and vertical-slice conventions. Feature code lives under `src/modules/<feature>/`, and modules do not import each other directly; cross-module request/response work goes through command/query buses, while fire-and-forget work goes through events. The runtime uses two entrypoints from one image: `api` serves REST, GraphQL, auth, and real-time clients, while `worker` runs maintenance transitions, status and draft-incident reconciliation, monitor checks, uptime rollups, retention, notification emails and the weekly AI digests. The in-process event bus remains useful inside a single process, but `api` and `worker` do not share memory, so cross-process and client fanout uses Postgres `LISTEN/NOTIFY` as the backplane. Tenant isolation is shared-database, row-scoped by `org_id`, and Postgres RLS is the tenant boundary: isolation does not depend on a repository remembering an `org_id` predicate, so `api` and `worker` refuse to start as a role RLS does not bind.

For the full architecture, see [ARCHITECTURE.md](./docs/genesis/ARCHITECTURE.md).

## Quickstart

```bash
git clone https://github.com/sanaullahmohammed/watchdog.git
cd watchdog

corepack enable
pnpm install
pnpm run create:env

docker compose --profile app up
```

`docker compose --profile app up` runs Postgres, Mailpit, the one-shot `migrate` service, `api`, and `worker` from a single image. Migrations run through `migrate` before `api` and `worker` start, so the Compose path needs no separate local migration command and does not start a second server on port 3000.

This stack is set up for this machine only. Compose publishes every port on `127.0.0.1`, and sets `BETTER_AUTH_URL` and `PUBLIC_BASE_URL` to `http://localhost:3000` for `api` and `worker`, whatever `.env` says. Before you give them another address in `docker-compose.yml`, set your own `BETTER_AUTH_SECRET`, `NOTIFICATION_LINK_SECRET`, `WATCHDOG_APP_PASSWORD` and `POSTGRES_PASSWORD` in `.env`: `api` and `worker` refuse to start there with an example of the first three. Use only letters, digits, `-` and `_` in the passwords, because Compose puts them into a URL. Postgres takes them only when its volume is first created, so on an existing volume also change them with `alter role`.

`api` and `worker` sit behind the `app` profile (decided 2026-10-18, owner). Without the flag, `docker compose up` starts only Postgres, Mailpit and `migrate`. That is the stack the integration suite and `pnpm run dev:api` want: a running `worker` would check the suite's monitors and drop its partitions.

Once the stack reports healthy:

```bash
curl http://localhost:3000/live      # liveness, from @gquittet/graceful-server
curl http://localhost:3000/ready     # readiness
open http://localhost:3000/api-docs  # Swagger
open http://localhost:8025           # Mailpit
```

### Run the API locally against Compose Postgres

Use this variant when developing the API process outside Compose while still using Compose for dependencies:

```bash
docker compose up postgres mailpit migrate   # the same three as a bare `docker compose up`

# In a separate shell. Configuration comes from .env; env-schema validates it
# and fails fast naming any missing variable.
pnpm run dev:api
```

Script names, confirmed against the scaffold:

| Script | Does |
|---|---|
| `pnpm run create:env` | Copies `.env.example` to `.env`, failing if one exists |
| `pnpm run dev` / `dev:api` / `dev:worker` | Watch mode; bare `dev` defaults to the `api` entrypoint |
| `pnpm run build` | `tsc` to `dist`, then `resolve-tspaths` rewrites the `@/*` alias |
| `pnpm run start:api` / `start:worker` | Production entrypoints over `dist` |
| `pnpm run check` | Biome format + lint, `tsc --noEmit`, dependency-cruiser |
| `pnpm run test` / `test:unit` | `node:test` specs beside source; no database required |
| `pnpm run test:integration` | Integration suites, including tenant isolation; needs a migrated database, Mailpit, a `DATABASE_URL` pointing at `watchdog_app` and `DBMATE_DATABASE_URL` pointing at the owner |
| `pnpm run test:e2e` | Cucumber scenarios in `tests/`, against a live server on a free port, a migrated database and Mailpit. Each scenario builds its own organization through the API and removes it afterwards; none reads the seed |
| `pnpm run test:compose` | Proves a worker event reaches an `api` client across processes, on its own stack; see [`docker-compose.backplane.yml`](./docker-compose.backplane.yml) |
| `pnpm run test:k6:smoke` / `test:k6:load` | k6 profiles in `tests/load` |
| `pnpm run db:migrate` | DBMate, reading `DBMATE_DATABASE_URL` rather than `DATABASE_URL` |
| `pnpm run ai:check` | Makes one real, paid call to the AI provider about a made-up incident, and prints what it cost. Started by the owner only; no test or CI job runs it |
| `pnpm run db:seed` | Creates a demo organization, `acme-demo`, through the application's own commands and prints the sign-in. A second run is a no-op; refuses under `NODE_ENV=production` |
| `pnpm run auth:schema:check` | Fails if Better Auth expects schema no migration provides |

Configuration is read only through `src/config/`. env-schema validates `.env` and returns an object; it never writes to `process.env`, so a module reading `process.env` directly sees nothing from `.env`.

## Repo layout

```text
watchdog/
├── .github/
│   └── workflows/
├── db/
│   ├── init/          # role bootstrap, run once by the postgres container
│   ├── migrations/
│   └── seeds/         # demo organization, written through commands
├── docs/
│   └── genesis/
│       ├── AI.md
│       ├── ARCHITECTURE.md
│       ├── DOMAIN.md
│       ├── public-status-wireframe.md
│       └── ROADMAP.md
├── scripts/           # auth schema drift check
├── biome.json
├── docker-compose.backplane.yml
├── docker-compose.yml
├── Dockerfile
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── README.md
├── src/
│   ├── modules/
│   │   ├── service/
│   │   ├── incident/
│   │   ├── maintenance/
│   │   ├── monitoring/
│   │   ├── notification/
│   │   ├── status-page/
│   │   └── ai/                # provider port, Azure adapter, call gate, drafts of incident updates and postmortems, weekly digests on request and on Mondays, reads of all three, and answers to questions about uptime, incidents and maintenance
│   ├── server/
│   │   ├── auth/              # Better Auth instance, active-org and role resolution
│   │   └── realtime/          # LISTEN connection, admin subscription
│   ├── shared/                # tenant transactions, event contracts, realtime hub
│   └── ...
├── tests/
│   ├── compose/       # two-process backplane test
│   ├── load/          # k6 smoke + load profiles
│   ├── support/       # Cucumber world and hooks
│   └── ...
```

`auth` is not a domain module. It is implemented as a Better Auth Fastify plugin plus CQRS context middleware.

Confirmed after scaffolding. `pnpm-workspace.yaml` carries pnpm >= 12 settings only; it declares no `packages:` key, so this stays a single package.

## Scope & non-goals

- v1 targets a single-compose, backend-first portfolio implementation covering tenancy, services, incidents, maintenance, monitoring, public status pages, notifications, real-time, AI assistance, tests, and CI. See [Current status](#current-status) for what exists today.
- WatchDog does not use an ORM, a second migration runner, serverless hosting, or managed auth SaaS.
- v1 does not include a browser UI (public or admin), editor/viewer RBAC, Slack/SMS/webhooks, subdomain or custom-domain routing, multi-region checks, public API, status badges, hard service deletion, or autonomous AI posting.
- AI features are human-in-the-loop; WatchDog does not autonomously publish customer-facing incident content.

For phased delivery and non-goals, see [ROADMAP.md](./docs/genesis/ROADMAP.md).

## Documentation index

- [ARCHITECTURE.md](./docs/genesis/ARCHITECTURE.md) - CQRS/DDD mapping, entrypoints, eventing, real-time fanout, Compose topology, auth plugin, RLS mechanics, and CI shape.
- [DOMAIN.md](./docs/genesis/DOMAIN.md) - entities, relationships, multi-tenant data model, RLS sketch, state machines, status-resolution rules, uptime storage, rollups, retention, and event catalog.
- [AI.md](./docs/genesis/AI.md) - agentic product capabilities, provider-port contract, prompt and IO shapes, human gates, v1 AI scope, and MCP roadmap note.
- [ROADMAP.md](./docs/genesis/ROADMAP.md) - milestones, v1 definition of done, ordered roadmap items, and explicit non-goals.
- [public-status-wireframe.md](./docs/genesis/public-status-wireframe.md) - throwaway sketch of the public status page, kept as the record of what the `/status/:orgSlug` payload was designed against.
