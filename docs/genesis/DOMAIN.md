# DOMAIN.md

WatchDog domain contract: entities, relationships, tenant scoping, state machines, status resolution, monitoring persistence, retention, and canonical domain events.

Architecture, runtime topology, CQRS mechanics, and real-time fanout are owned by [ARCHITECTURE.md](./ARCHITECTURE.md). This file owns the data and behavior model. A sentence that names a story of Epic 8 (8.1 to 8.21) is decided, and the code follows with that story.

---

## Global data rules

- Better-Auth-owned ids are `text`: `org_id`, `user_id`, and `created_by_user_id` reference Better Auth tables by text id.
- WatchDog-native primary keys stay `uuid`: `services.id`, `incidents.id`, `monitors.id`, `check_results.id`, and other WatchDog aggregate ids.
- Status-like columns are stored as `text` with `CHECK` constraints, not PostgreSQL enum types. Status ladders are product-tunable; a `CHECK` constraint evolves through a small migration instead of a type-rewrite workflow.
- Better Auth owns organization, team, membership, user, session, account, verification, invitation, and role table shapes. WatchDog documents only the references it stores.
- What a request may hold (decided 2026-12-31, owner; story 8.2). A text or a list has a greatest length. A text holds at least one character that is not white space. Where a field may stay empty, such as a description, a blank text is stored as none, in an update too. An id of WatchDog's own is written as it was handed out, a UUID in small letters. A point in time lies in the years 1 to 9999 (UTC). U+0000 is refused, because Postgres cannot store it. Whatever breaks one of these is answered with a 400 that names the field, never with a 500.

---

## Entity catalog

Types below are logical domain/database types. DDL is illustrative, not final migration code.

### Better-Auth-owned references

Better Auth's organization plugin owns the organization, team, membership, invitation, role, and user tables. WatchDog does not define DDL for those tables in this domain contract.

WatchDog stores references to the committed Better Auth schema:

| Reference | Type | Contract |
|---|---:|---|
| `org_id` | `text` | FK target is Better Auth `organization.id` from the committed DBMate migration. |
| `user_id` | `text` | Reference to the Better Auth user table id. |
| `created_by_user_id` | `text null` | Reference to the Better Auth user table id; null for system-created records. |

Notes:

- The Better Auth schema is generated once, reviewed, committed as a DBMate migration, and then treated as the FK contract. Frozen as of `better-auth@1.7.3`: `"user"`, `"session"`, `"account"`, `"verification"`, `"organization"`, `"team"`, `"teamMember"`, `"member"`, `"invitation"`. See `ARCHITECTURE.md` section 7 for the full table.
- Identifier quoting is load-bearing when WatchDog reads these tables. `user` is a reserved word in PostgreSQL and `"teamMember"` is camelCase, and every Better Auth column is camelCase. Raw SQL that joins a WatchDog table to a Better Auth table quotes the Better Auth side and leaves the snake_case WatchDog side bare.
- `organization.id` is `text` and `organization.slug` is `text not null unique`, so `org_id` stays `text` and the `/status/:orgSlug` lookup needs no additional index.
- The public page answers only for a slug inside WatchDog's slug rule, the one services and groups already follow: lowercase letters and digits in hyphen-separated runs (`^[a-z0-9]+(?:-[a-z0-9]+)*$`), at most 120 characters. Any other slug, malformed or merely unknown, gets the same answer as one no organization has: one 404 body, whatever was asked, so a miss reveals nothing about which organizations exist, and nothing reaches SQL that the rule already excludes. Creating an organization applies the same rule: Better Auth's organization hook refuses a slug outside it, so every organization created from then on has a reachable page (Epic 3 retrospective R-8; audit F-05; decided 2026-10-06). Organizations created before the hooks keep their slugs, and story 9.5 records how many exist and what they show. A slug never changes: the hook refuses that too, because every page link, feed and unsubscribe link already handed out would stop working. Renaming, with the old address still answering, stays out of scope. An organization's name is 1 to 120 characters on one line, without control characters or `://`, because it is written into emails to people who have not subscribed yet.
- Better Auth tables sit outside WatchDog tenant-scoped RLS.
- WatchDog organization queries may read Better Auth tables for active-org resolution, switcher data, and public slug lookup, but WatchDog does not emit organization/team/membership domain events.

---

### Service

A customer-visible component on the status page.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `service_group_id` | `uuid null` | FK -> `service_groups.id` |
| `name` | `text` | Required |
| `slug` | `text` | Unique per `org_id` including archived services, so archiving reserves a slug permanently. Chosen over a partial index on `archived_at is null`: reuse is rare, and a uniqueness rule that depends on a mutable column is a sharper edge than a reserved name. Reversible with a one-line migration if it proves wrong. |
| `description` | `text null` | Optional. Customer-facing: the public page shows it with the service, so it is written for customers and is never an operator's note. Decided by the Epic 3 retrospective (2026-09-21, C-1), after story 3.3 had already published it. |
| `manual_status_override` | `text null` | CHECK: `operational`, `degraded`, `partial_outage`, `major_outage`, `maintenance`; manual override wins over computed status |
| `is_public` | `boolean` | Whether shown on public page. Also decides what the page says about incidents and windows naming the service; see Public status page. |
| `display_order` | `integer` | Public ordering |
| `last_known_status` | `text` | Not null, default `operational`; CHECK as the ladder above. Last result of `resolveServiceStatus`, written only by the recomputation handler. See Status recomputation. |
| `archived_at` | `timestamptz null` | Set when archived; null when active |
| `created_at` | `timestamptz` | Required |
| `updated_at` | `timestamptz` | Required |

FKs:

- `org_id` -> Better Auth `organization.id`
- `service_group_id` -> `service_groups.id`

Tenant scoping: carries `org_id`.

Archive semantics:

- v1 has no hard service delete. A migration enforces it: `watchdog_app` holds no `DELETE` on `services`, the same revoke that makes `check_results` append-only. Deleting an organization still removes its services, through a foreign key's cascade.
- Archived services are excluded from public status pages and active admin lists.
- Archiving suspends the service's monitors non-destructively. The worker due-monitor query joins `services` and filters `services.archived_at IS NULL`.
- Restoring a service clears `archived_at` and automatically resumes its enabled monitors.

---

### ServiceGroup

Public grouping for services/components.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `name` | `text` | Required |
| `slug` | `text` | Unique per org |
| `display_order` | `integer` | Public ordering |
| `created_at` | `timestamptz` | Required |
| `updated_at` | `timestamptz` | Required |

FKs:

- `org_id` -> Better Auth `organization.id`

Tenant scoping: carries `org_id`.

---

### Incident

Lifecycle aggregate for service-impacting incidents.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `title` | `text` | Required |
| `status` | `text` | CHECK: `draft`, `investigating`, `identified`, `monitoring`, `resolved` |
| `impact` | `text` | CHECK: `none`, `minor`, `major`, `critical` |
| `started_at` | `timestamptz` | Required |
| `resolved_at` | `timestamptz null` | Set when resolved |
| `created_by_user_id` | `text null` | Ref -> Better Auth user; null for system-created draft |
| `origin_monitor_id` | `uuid null` | FK -> `monitors.id`; set for monitor-born draft incidents |
| `origin_failure_episode` | `integer null` | The originating monitor's `failure_episode` when the draft was opened; set with `origin_monitor_id`, null otherwise |
| `source` | `text` | CHECK: `manual`, `monitoring`, `ai_assisted`. Nothing writes `ai_assisted` in v1, because AI drafts texts and never opens an incident (decided 2026-12-24, owner) |
| `created_at` | `timestamptz` | Required |
| `updated_at` | `timestamptz` | Required |

FKs:

- `org_id` -> Better Auth `organization.id`
- `created_by_user_id` -> Better Auth user table
- `origin_monitor_id` -> `monitors.id`

Tenant scoping: carries `org_id`.

Deduplication invariant:

```sql
create unique index incidents_monitor_draft_uk
on incidents (org_id, origin_monitor_id)
where status = 'draft';
```

- The partial unique index is the authoritative guard against duplicate open draft incidents for the same monitor.
- Command handlers may keep an app-level fast path to avoid work before insert, but correctness comes from the index and unique-violation handling.
- If a confirmed monitoring incident remains unresolved, the application may additionally suppress creating another draft for the same monitor; that is a product rule layered above the draft index.

One proposal per failure episode. Decided 2026-10-09 (owner):

```sql
create unique index incidents_monitor_episode_uk
on incidents (org_id, origin_monitor_id, origin_failure_episode)
where origin_failure_episode is not null;
```

- A monitor's failure episode runs from the moment its derived state enters `failing` until it leaves it. Monitoring numbers episodes in `monitors.failure_episode` (Monitor).
- At most one incident is ever opened per monitor per episode, whatever then happens to it. Dismissing the draft acknowledges the current episode: monitoring continues, the monitor's state still reaches service status, and no worker pass reopens a draft for that episode. Confirming and resolving it while the monitor still fails is a human decision the same way.
- The next episode, after the monitor has left `failing` and entered it again, is eligible for its own draft.
- Episodes are compared by number, never by timestamp, so a clock that steps back cannot reopen an acknowledged episode.

Two people at once. Decided 2026-12-31 (owner; story 8.16): `UpdateIncidentCommand` can name the `updated_at` that its author read. If the incident has changed since, nothing is written and the answer is 409, so nobody's change disappears unseen. Without it, the last edit counts. Every change, also one of the affected services alone, moves `updated_at` forward by at least a millisecond, even when the clock steps back, so two states never share one.

Related join table:

#### IncidentServiceImpact

| Field | Type | Constraints / Notes |
|---|---:|---|
| `org_id` | `text` | FK -> Better Auth `organization.id`; included for direct RLS enforcement |
| `incident_id` | `uuid` | FK -> `incidents.id` |
| `service_id` | `uuid` | FK -> `services.id` |
| `impact` | `text` | CHECK: `none`, `minor`, `major`, `critical`; per-service impact |
| `created_at` | `timestamptz` | Required |

Composite PK:

- (`incident_id`, `service_id`)

Tenant scoping: carries `org_id`.

---

### IncidentUpdate

Append-only update timeline for an incident.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `incident_id` | `uuid` | FK -> `incidents.id` |
| `status` | `text` | CHECK: `draft`, `investigating`, `identified`, `monitoring`, `resolved`; status after this update |
| `message` | `text` | Public/admin update body |
| `created_by_user_id` | `text null` | Ref -> Better Auth user; null for system-generated |
| `ai_draft_id` | `uuid null` | FK -> `ai_drafts.id`, tenant-aware and tied to the same incident; the AI draft this entry was accepted from, null for every other entry. Unique where not null |
| `created_at` | `timestamptz` | Required; when the entry was written, for display; not the order, because the clock can step back |
| `sequence` | `bigint` | Generated always as identity; the timeline order, assigned at insert under the incident's row lock, so it follows the lock rather than the clock (Epic 2 D-1); `watchdog_app` is granted insert on every other column, so tenant code cannot choose it |

Who writes an entry, and what announces it:

- Declaring an incident and every transition append one, in the same transaction as the status they record, so the timeline cannot disagree with the incident. The operator may supply the message; otherwise a default worded for customers is written, and a blank message counts as none. `created_by_user_id` is whoever made the move.
- `PostIncidentUpdateCommand` appends one at the incident's current status.
- A `draft` may take posted updates, and an operator triaging one in place is the reason; from Epic 5 a monitor writes into a draft too. An entry recorded at status `draft` is an operator's note, not a customer update: the public page leaves the incident's draft era off its timeline, so confirming a draft publishes nothing written before it (Epic 3 retrospective, R-4). Decided 2026-09-23, closing Epic 2's D-4.
- A public lifecycle transition announces the entry it appended as `incident.update_posted`, carrying that entry's id. `incident.state_changed` is admin-only, so without this a move to `identified` or `monitoring` would reach no public subscriber at all.
- A move out of `draft` is not a public lifecycle transition, because a draft was never shown to customers. Confirming announces `incident.confirmed`, dismissing announces `incident.dismissed`, and neither emits `incident.update_posted`. The declaration is announced by `incident.created`, which is draft-gated.
- Commit `87259e6` briefly said the opposite, that only a posted update announces. It traded a double notification for no public notification at all, and contradicted the invariant below. Withdrawn by the Epic 2 retrospective, R-5.

FKs:

- `org_id` -> Better Auth `organization.id`
- `incident_id` -> `incidents.id`
- `ai_draft_id` -> `ai_drafts.id`
- `created_by_user_id` -> Better Auth user table

Tenant scoping: carries `org_id`.

Invariants:

- Updates are append-only.
- Incident current status is updated by the command handler in the same transaction that appends the update.
- Every public lifecycle transition appends an update and emits `incident.update_posted`; `incident.state_changed` remains admin-only.
- An entry accepted from an AI draft names the draft in `ai_draft_id`, and that row is the approval record: `created_by_user_id` approved the text, at `created_at`. The text is the one that person sent, which may differ from the draft. A draft is accepted at most once, and only by a person: a command that names a draft but no person is refused (decided 2026-12-24, owner).

---

### Postmortem

The report on a resolved incident, saved by a person. Owned by the `incident` module. Decided 2026-12-24 (owner), Epic 7.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `incident_id` | `uuid` | FK -> `incidents.id`, tenant-aware |
| `content` | `jsonb` | Summary, impact, timeline, root cause, resolution and follow-ups, in the shape AI.md section 3.1 gives. Checked against that shape before it is stored, and an entry that its timeline cites must be one of the same incident |
| `ai_draft_id` | `uuid null` | FK -> `ai_drafts.id`, as on IncidentUpdate; null when no AI draft was used. Unique where not null |
| `created_by_user_id` | `text null` | Ref -> Better Auth user; who saved it |
| `created_at` | `timestamptz` | Required |
| `sequence` | `bigint` | Generated always as identity; the incident's version with the highest one is the current postmortem |

Tenant scoping: carries `org_id`; RLS enabled, forced, with the standard policy.

Rules:

- **Append-only.** Each save is a new version, so an edit never destroys the one before it. `watchdog_app` holds neither `UPDATE` nor `DELETE` on the table. A read returns the newest version.
- **Only for a `resolved` incident that was confirmed.** A dismissed draft is `resolved` too, but nobody confirmed that it was an incident.
- **Internal.** Every member of the organization can read it. It never appears on the public status page, in the feed or in an email.
- A version accepted from an AI draft names the draft, and is its approval record, as on IncidentUpdate.
- Saving one emits no event: no status moves, and nothing public changes.
- **Two people at once.** Decided 2026-12-31 (owner; story 8.16). A save can name the version it began with. If there is a newer one, nothing is saved and the answer is 409. Every version can be listed and read, so an overwritten one can be brought back.

---

### Maintenance

Scheduled maintenance window affecting one or more services.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `title` | `text` | Required |
| `description` | `text null` | Optional. Customer-facing on the same terms as a service's: the public page shows it with the window. |
| `status` | `text` | CHECK: `scheduled`, `in_progress`, `completed` |
| `scheduled_start_at` | `timestamptz` | Required |
| `scheduled_end_at` | `timestamptz` | Required |
| `started_at` | `timestamptz null` | Set when started |
| `completed_at` | `timestamptz null` | Set when completed |
| `created_by_user_id` | `text null` | Ref -> Better Auth user |
| `created_at` | `timestamptz` | Required |
| `updated_at` | `timestamptz` | Required |

FKs:

- `org_id` -> Better Auth `organization.id`
- `created_by_user_id` -> Better Auth user table

Tenant scoping: carries `org_id`.

Related join table:

#### MaintenanceService

| Field | Type | Constraints / Notes |
|---|---:|---|
| `org_id` | `text` | FK -> Better Auth `organization.id`; included for direct RLS enforcement |
| `maintenance_id` | `uuid` | FK -> `maintenance.id` |
| `service_id` | `uuid` | FK -> `services.id` |
| `created_at` | `timestamptz` | Required |

Composite PK:

- (`maintenance_id`, `service_id`)

Tenant scoping: carries `org_id`.

---

### Monitor

Synthetic check configuration.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `service_id` | `uuid` | FK -> `services.id` |
| `type` | `text` | CHECK: `http`, `tcp`, `keyword`, `ssl_expiry` |
| `name` | `text` | Required, 1-120 characters |
| `target` | `text` | 1-2048 characters. By type: `http` and `keyword`, an absolute `http:` or `https:` URL with no userinfo; `tcp`, `host:port` with the port 1-65535; `ssl_expiry`, `host` or `host:port` (443 when the port is omitted, at check time). IPv6 hosts are bracketed everywhere. Validated at configuration against ARCHITECTURE section 6.5; the connect-time check there is the guard. |
| `interval_seconds` | `integer` | Required, 30-86400, default 60 |
| `timeout_seconds` | `integer` | Required, 1-60, default 10, and below `interval_seconds` |
| `enabled` | `boolean` | Required, default true |
| `failure_threshold` | `integer` | Consecutive failures before draft incident, 1-20, default 3 |
| `config` | `jsonb` | Type-specific config, default `{}`. `keyword` needs `keyword` (1-256 characters, at least one non-space character); `ssl_expiry` needs `warnDays` (whole number, 1-365); a key belonging to another type is refused. An update replaces the stored object whole. |
| `consecutive_failures` | `integer` | Cached counter maintained by worker; not null, default `0` |
| `failure_episode` | `integer` | Not null, default `0`. Incremented each time the monitor's derived state enters `failing`, by a check or by an edit; never reset, so re-enabling a monitor does not reuse an episode. Decided 2026-10-09 (owner); see Incident, one proposal per failure episode |
| `last_checked_at` | `timestamptz null` | Worker-maintained; null until the first check, and a never-checked monitor contributes nothing to status |
| `created_at` | `timestamptz` | Required |
| `updated_at` | `timestamptz` | Required |

FKs:

- `org_id` -> Better Auth `organization.id`
- `service_id` -> `services.id`

Tenant scoping: carries `org_id`.

**A monitor may be created on an archived service.** Story 5.8's due query skips it until the service is restored.

**v1 has no monitor delete.** Decided 2026-10-09 (owner). An operator stops a monitor by disabling it (`enabled: false`), and a disabled monitor contributes nothing to its service's status (see How monitor state is derived). Existing incidents stay under human control. `DeleteMonitorCommand` and `monitor.deleted` are deferred past v1. Its results are not kept forever either way: retention drops expired `check_results` partitions.

**Editing a monitor can move its derived state.** Decided 2026-10-09 (owner). Changing `enabled` or `failure_threshold` can move a monitor's derived state without a check. When it does, the update emits `monitor.state_changed`, so status recomputes at once rather than at the next reconciliation pass. An edit never emits `monitor.threshold_breached`; the worker's draft reconciliation (Consecutive-failure to draft-incident rule, step 6) picks up a monitor an edit left at its threshold. Re-enabling a monitor resets `consecutive_failures` to `0` and `last_checked_at` to null, so it contributes nothing until its next check and is due at once.

**SSL-expiry checks measure availability.** Decided 2026-10-09 (owner). An `ssl_expiry` check fails only when no certificate can be retrieved or the certificate is invalid: it fails trust validation, its hostname does not match, it has expired, or it is not yet valid. A certificate approaching expiry is valid, and the check succeeds, so an expiring certificate never lowers uptime, moves status or opens a draft.

- Each result's `metadata` carries `certificateFingerprint`, the SHA-256 fingerprint of the leaf certificate, `certificateExpiresAt`, its not-after timestamp, and `daysRemaining`, the whole days from `checked_at` to it, rounded down. All three are null when no certificate was retrieved, never zero.
- The monitor's `config.warnDays` sets the warning window. A check is inside it when `certificateExpiresAt - checked_at` is at most `warnDays` days, compared as timestamps, never as rounded days. An expired certificate is inside it, since its remaining time is negative.
- The warning depends on the expiry condition alone, independent of whether the check succeeded. Decided 2026-10-09 (owner):
  - An expired certificate: a failed check, plus one warning if that certificate has not already warned.
  - An untrusted certificate inside the window: a failed check, plus one warning.
  - An untrusted certificate outside the window: a failed check only. Untrusted does not mean expiring.
  - No certificate retrieved: a failed check, and no warning.
  - A certificate that warned and later expires: no second warning.
- `monitor.ssl_expiry_warning` is emitted once per monitor per certificate, the certificate identified by its fingerprint, not its expiry, which two certificates can share. A first-ever check already inside the window warns. Later checks, worker restarts, a certificate that alternates with another, and retention dropping old results never repeat it. A renewed certificate is a new certificate, eligible for its own warning when it comes inside the window.
- The deduplication marker is persisted, never held in worker memory: a row in `monitor_ssl_warnings` (below). The check's result and the marker are written in the same tenant transaction, the marker by `insert ... on conflict do nothing`, and the event is emitted after commit only when the insert created a row. As with every event (ARCHITECTURE section 5.1), a crash between commit and emit loses that warning rather than repeating it.

### MonitorSslWarning

Decided 2026-10-09 (owner). One row per monitor per certificate that has been warned about; the persisted marker for `monitor.ssl_expiry_warning`.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `monitor_id` | `uuid` | FK -> `monitors.id`, tenant-scoped (`monitor_id`, `org_id`) |
| `certificate_fingerprint` | `text` | SHA-256 of the leaf certificate |
| `certificate_expires_at` | `timestamptz` | The warned certificate's not-after |
| `warned_at` | `timestamptz` | Required |

- Primary key (`org_id`, `monitor_id`, `certificate_fingerprint`), which makes the warning idempotent.
- Tenant scoping: carries `org_id`; RLS enabled, forced, with the standard policy.
- Not pruned by check-result retention, so the marker outlives the results that produced it.

---

### CheckResult

Append-only monitor execution result.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK with partition key |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `monitor_id` | `uuid` | FK -> `monitors.id` |
| `service_id` | `uuid` | FK -> `services.id` |
| `checked_at` | `timestamptz` | Partition key |
| `status` | `text` | CHECK: `success`, `failure` |
| `latency_ms` | `integer null` | Null when unavailable |
| `error_code` | `text null` | Transport/protocol error |
| `error_message` | `text null` | Truncated diagnostic message |
| `metadata` | `jsonb` | Type-specific result payload |
| `created_at` | `timestamptz` | Required |

FKs:

- `org_id` -> Better Auth `organization.id`
- `monitor_id` -> `monitors.id`
- `service_id` -> `services.id`

Tenant scoping: carries `org_id`.

Persistence:

- Append-only, and enforced: the migration revokes `UPDATE` and `DELETE` on `check_results` from `watchdog_app`. Expiring raw rows is dropping a partition through the owner's function (ARCHITECTURE section 6.1), never a row delete. Decided 2026-10-06 (DEC-MON M8).
- Partitioned by `checked_at`.
- Raw rows serve recent forensics and are retained for the configured raw retention window.

---

### UptimeRollup

Daily rollup powering 90-day uptime bars.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `service_id` | `uuid` | FK -> `services.id` |
| `day` | `date` | Rollup date |
| `total_checks` | `integer` | Count of checks |
| `successful_checks` | `integer` | Count of successful checks |
| `failed_checks` | `integer` | Count of failed checks |
| `uptime_ratio` | `numeric(6,5)` | `successful_checks / total_checks` |
| `avg_latency_ms` | `numeric null` | Average successful latency |
| `worst_status` | `text` | CHECK: `operational`, `degraded`, `major_outage`; monitor-observed scale only |
| `created_at` | `timestamptz` | Required |
| `updated_at` | `timestamptz` | Required |

Composite PK:

- (`org_id`, `service_id`, `day`)

FKs:

- `org_id` -> Better Auth `organization.id`
- `service_id` -> `services.id`

Tenant scoping: carries `org_id`.

Implementation:

- Preferred v1: rollup table refreshed by worker for deterministic updates and easy public query shape.
- Rollups use a deliberate 3-level monitor-observed scale: `operational`, `degraded`, `major_outage`.
- `worst_status` is computed solely from `check_results`. It is intentionally distinct from incident-declared effective service status and must not fold incidents or maintenance into the rollup.
- A day with no checks produces no row at all: the upsert aggregates `check_results` grouped by day. The public page says so explicitly rather than omitting the day; see Public status page.

**Which days a refresh covers.** Decided 2026-10-09 (owner).

- Days are UTC days: results are grouped by `checked_at` truncated to its UTC date, never the session's time zone.
- Each worker pass refreshes today and yesterday for every organization. Yesterday is refreshed again because a check records its `checked_at` when the attempt starts and commits up to its timeout later, so a result for yesterday can land after midnight.
- Missed days are caught up while their raw results are still retained. Each organization's `uptime_rollup_progress.refreshed_through` is the latest closed UTC day refreshed after it ended. A pass refreshes every closed day after it, oldest first, up to yesterday, then advances it. With no progress row, catch-up starts at the organization's oldest retained result.
- Catch-up runs before partition maintenance in the same pass, so a day is rolled up before retention can drop its raw results. When the refresh failed, maintenance keeps the results it still needs for up to 30 more days (ARCHITECTURE section 6.1, story 8.14). A day that is still not rolled up then is lost; the worker logs the range rather than writing a row it cannot compute.
- A refresh that leaves a day's aggregates unchanged leaves its row unchanged.

### UptimeRollupProgress

Decided 2026-10-09 (owner). How far each organization's rollups are complete; the watermark for catch-up.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `org_id` | `text` | PK; FK -> Better Auth `organization.id` |
| `refreshed_through` | `date` | Latest closed UTC day refreshed after it ended |
| `updated_at` | `timestamptz` | Required |

Tenant scoping: carries `org_id`; RLS enabled, forced, with the standard policy.

---

### Subscriber

Public email subscriber for an organization's status updates.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `email` | `text` | Required; normalized with trim + lowercase at write time |
| `status` | `text` | CHECK: `pending`, `confirmed`, `unsubscribed` |
| `confirmation_token_hash` | `text null` | For email confirmation flow. Cleared on confirmation |
| `confirmation_expires_at` | `timestamptz null` | When the confirmation token stops working. Set with each new token |
| `confirmation_sent_at` | `timestamptz null` | When the last confirmation email was queued. The per-address throttle reads it |
| `confirmed_at` | `timestamptz null` | Set after confirmation |
| `created_at` | `timestamptz` | Required |
| `updated_at` | `timestamptz` | Required |

FKs:

- `org_id` -> Better Auth `organization.id`

Tenant scoping: carries `org_id`.

Email uniqueness:

```sql
create unique index subscribers_org_email_uk
on subscribers (org_id, lower(email));
```

The same email address may subscribe to different organizations. The functional index enforces tenant-scoped uniqueness; write-time normalization keeps stored data clean so raw casing does not drift into notification sends.

**Decided 2026-10-21 (owner), Epic 6:**

- **Scope.** A subscription covers the organization's whole public status page. There is no per-service or per-group subscription in v1.
- **The confirmation token** is 32 random bytes. Only its SHA-256 hash is stored, because the token is high-entropy and needs no slow hash. It works for `SUBSCRIBER_CONFIRMATION_TTL_HOURS` (default 24).
- **The unsubscribe link is signed, not stored.**
  - It carries the subscriber's id and an HMAC-SHA256 over the organization id and that subscriber id, keyed by `NOTIFICATION_LINK_SECRET`, and it is verified with a constant-time comparison. The worker can therefore build it for every email.
  - It never expires, and nothing usable is kept in the database.
  - Changing the secret breaks the links in emails already sent.
  - A link for a subscriber who no longer exists gets the uniform answer.
  - The decision replaces the `unsubscribe_token_hash` column, which only the hash of a token the worker could never rebuild would have filled (decided 2026-10-21, owner).
- **Subscribing again.** The answer is the same whatever the address's state, so the form cannot tell anyone whether an address is subscribed.
  - A `pending` address gets a new confirmation token, within the throttle.
  - A `confirmed` address is sent nothing.
  - An `unsubscribed` address returns to `pending` and must confirm again.
- **Throttle.** At most one confirmation email per address per organization every `SUBSCRIBER_CONFIRMATION_RESEND_SECONDS` (default 600), read from `confirmation_sent_at`. It is stored on the row, not held in memory, so it holds across processes and restarts.
- **Refused for good.** Decided 2026-12-31 (owner; story 8.10). After at least three deliveries in a row that ended `failed`, the first and the last of them created at least 7 days apart, a `confirmed` subscriber becomes `unsubscribed`, so a dead address is not written to for ever. An `abandoned` delivery between them neither counts nor breaks the row. Only deliveries created after `confirmed_at` count, so whoever subscribes again starts anew. `NOTIFICATION_RETENTION_DAYS` is at least 14, so that the 7 days can be seen.
- **Never confirmed.** A `pending` subscriber is deleted `SUBSCRIBER_PENDING_GRACE_DAYS` (default 7) after its confirmation token expires, so the anonymous form cannot fill the table.

---

### NotificationDelivery

One email owed to one subscriber about one public change. Decided 2026-10-06 (DEC-NTF, `docs/bmad/planning-artifacts/sprint-change-proposal-2026-10-06.md`). How deliveries are found, claimed and retried is owned by ARCHITECTURE section 5.6.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `subscriber_id` | `uuid` | FK -> `subscribers.id`, tenant-aware (`(subscriber_id, org_id)`) |
| `source_type` | `text` | CHECK: `incident_update`, `maintenance_scheduled`, `maintenance_started`, `maintenance_completed` |
| `source_id` | `uuid` | The `incident_updates.id`, or the `maintenance.id` for a maintenance source |
| `status` | `text` | CHECK: `pending`, `sent`, `failed`, `abandoned` |
| `attempts` | `integer` | Not null, default `0` |
| `next_attempt_at` | `timestamptz` | When a `pending` delivery may next be tried |
| `sequence` | `bigint` | Generated always as identity. A pass numbers its rows in the order the changes were recorded. Of deliveries due at the same moment, the lowest goes first |
| `last_error` | `text null` | Truncated SMTP or transport diagnostic. Never contains the address |
| `created_at` | `timestamptz` | Required |
| `sent_at` | `timestamptz null` | Set when the SMTP server accepts the message |

Tenant scoping: carries `org_id`.

```sql
create unique index notification_deliveries_once_uk
on notification_deliveries (subscriber_id, source_type, source_id);
```

The unique key is what makes delivery at-least-once without being careless: a pass that repeats work, or re-reads its cursor's overlap, inserts nothing new.

**What notifies.**
- Every public timeline entry: the declaration, each public lifecycle transition, each posted update, and the resolution.
- A maintenance window being scheduled, starting, and completing. Editing a window and deleting one notify no one in v1.
  - The three maintenance sources are read from the window's own `created_at`, `started_at` and `completed_at`.
  - A `pending` delivery whose window has since been deleted is dropped, not sent (decided 2026-10-21, owner).

**Who is told.** A subscriber is owed a change when they were `confirmed` before it was recorded, and are still `confirmed` when the delivery is created. The Public status page rule applies when a delivery is created, and again each time it is claimed for sending (decided 2026-12-23, owner): a draft-era entry is never sent, and neither is anything about an incident or window the page would leave off. A `pending` delivery the page would now leave off is dropped, not sent. An unsubscribe stops every `pending` delivery for that subscriber.

**Retention.** Deliveries in a final status (`sent`, `failed`, `abandoned`) are pruned after `NOTIFICATION_RETENTION_DAYS`, default 90. An unsubscribed subscriber is deleted after the same period, along with their remaining deliveries. A subscriber that never confirmed is deleted earlier, as Subscriber says.

**Events.** Emitted as the catalog lists them (decided 2026-10-21, owner):
- `subscriber.*`, by the subscriber commands.
- `notification.email_queued`, `notification.email_sent` and `notification.email_failed`, once per delivery, by the worker's notification pass.

All six are admin-only and not bridged, so none of them reaches `NOTIFY` or a client.

### NotificationCursor

How far the notification pass has read each organization's durable history. One row per organization. Decided 2026-10-21 (owner), Epic 6. ARCHITECTURE section 5.6 owns how the pass uses it.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `org_id` | `text` | PK; FK -> Better Auth `organization.id` |
| `incident_update_sequence` | `bigint` | The highest `incident_updates.sequence` read; 0 before the first pass |
| `maintenance_read_at` | `timestamptz null` | The latest maintenance timestamp (`created_at`, `started_at` or `completed_at`) read |
| `read_at` | `timestamptz null` | When the last pass read; the overlap is measured back from it |
| `updated_at` | `timestamptz` | Required |

Tenant scoping: carries `org_id`; RLS enabled, forced, with the standard policy.

---

### AiSettings

Whether an organization uses AI assistance. One row per organization, and no row means off. Owned by the `ai` module, like the three entities after it. Decided 2026-12-24 (owner), Epic 7. AI.md owns what the AI does, and ARCHITECTURE section 5.7 owns how its calls run.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `org_id` | `text` | PK; FK -> Better Auth `organization.id` |
| `enabled_at` | `timestamptz null` | When AI was switched on; null while it is off |
| `enabled_by_user_id` | `text null` | Ref -> Better Auth user; who switched it on |
| `weekly_digest_enabled_at` | `timestamptz null` | When the Monday digest was switched on; null while it is off |
| `updated_at` | `timestamptz` | Required |

Tenant scoping: carries `org_id`; RLS enabled, forced, with the standard policy.

- AI is off until a member switches it on, because from then on the organization's texts go to the AI provider (AI.md section 4.4).
- The Monday digest can be on only while AI is on, which a `CHECK` enforces. Switching AI off switches both off, so switching it on again starts nothing by itself.
- Switching on what is already on changes nothing: the time and the person stay.

### AiDraft

One text the AI wrote for a person to read. This is the only place the AI's output is stored. Decided 2026-12-24 (owner), Epic 7.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `id` | `uuid` | PK |
| `org_id` | `text` | FK -> Better Auth `organization.id` |
| `kind` | `text` | CHECK: `incident_update`, `postmortem`, `weekly_digest` |
| `incident_id` | `uuid null` | FK -> `incidents.id`, tenant-aware; set for an incident update and a postmortem, null for a digest |
| `week_start` | `date null` | The Monday a digest's week begins, in UTC; null for the other kinds |
| `content` | `jsonb` | The draft, in the shape AI.md sections 3.1 and 3.3 give |
| `sources` | `jsonb` | The type and id of each stored row the prompt was written from |
| `requested_by_user_id` | `text null` | Ref -> Better Auth user; null when the worker wrote the Monday digest |
| `provider` | `text` | `azure-ai-foundry` in v1 |
| `deployment` | `text` | The deployment that wrote it, so a draft stays attributable after a swap |
| `provider_request_id` | `text null` | The provider's id for the call |
| `input_tokens` | `integer null` | As the provider reported them |
| `output_tokens` | `integer null` | As the provider reported them; reasoning included |
| `created_at` | `timestamptz` | Required |

Tenant scoping: carries `org_id`; RLS enabled, forced, with the standard policy.

- **A draft changes nothing by itself.** A person accepts it through the module that owns the result, and the row that module writes names the draft: an `incident_updates` entry or a `postmortems` version. A digest is only read.
- **What the AI wrote is never altered.** `watchdog_app` holds no `UPDATE` on the table. It keeps `DELETE`, for retention.
- A `CHECK` ties `kind` to `incident_id` and `week_start`. A unique key on `(id, incident_id, org_id)` is what the accepting tables reference, so a draft can only be accepted for its own incident.
- **Retention.** A draft that nothing names is deleted `AI_DRAFT_RETENTION_DAYS` (default 90) after it was written, and so is every digest. A draft that an entry or a postmortem names stays, and the foreign key refuses its deletion.
- Questions and their answers are not stored.

### AiUsage

How many AI calls were made on each UTC day. The limits in ARCHITECTURE section 5.7 read it. Decided 2026-12-24 (owner), Epic 7.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `scope` | `text` | CHECK: `person`, `worker`, `organization`, `server` |
| `scope_id` | `text` | The user's or the organization's id; empty for the worker and the server |
| `day` | `date` | The UTC day |
| `calls` | `integer` | Calls counted for that scope on that day |

Composite PK:

- (`scope`, `scope_id`, `day`)

A call that a person asks for counts for the person, the organization and the server. A Monday digest has no person, so it counts for the worker instead.

**Not tenant-scoped.** It has no `org_id` and no row-level security, because the calls of one person, of the worker and of the whole server span organizations, and a policy would hide them from the count. It holds ids and numbers, never a text. Only the call gate and its retention read or write it, and no API returns it. `scope_id` has no foreign key; rows are deleted after `AI_DRAFT_RETENTION_DAYS`.

### AiDigestProgress

How far the worker is with each organization's Monday digest. One row per organization. Decided 2026-12-24 (owner), Epic 7. ARCHITECTURE section 5.7 owns when a digest is due and how often it is tried.

| Field | Type | Constraints / Notes |
|---|---:|---|
| `org_id` | `text` | PK; FK -> Better Auth `organization.id` |
| `week_start` | `date` | The Monday of the latest week the worker took up |
| `attempts` | `integer` | Tries for that week (ARCHITECTURE section 5.7) |
| `next_attempt_at` | `timestamptz null` | When the next try may start; null once the week is finished, whatever came of it |
| `updated_at` | `timestamptz` | Required |

Tenant scoping: carries `org_id`; RLS enabled, forced, with the standard policy.

---

## ERD

```mermaid
erDiagram
  AUTH_ORGANIZATION {
    text id PK
    text slug UK
    text name
  }

  AUTH_USER {
    text id PK
    text email
    text name
  }

  SERVICE_GROUP {
    uuid id PK
    text org_id FK
    text name
    text slug
    integer display_order
    timestamptz created_at
    timestamptz updated_at
  }

  SERVICE {
    uuid id PK
    text org_id FK
    uuid service_group_id FK
    text name
    text slug
    text description
    text manual_status_override
    boolean is_public
    integer display_order
    timestamptz archived_at
    timestamptz created_at
    timestamptz updated_at
  }

  INCIDENT {
    uuid id PK
    text org_id FK
    text title
    text status
    text impact
    timestamptz started_at
    timestamptz resolved_at
    text created_by_user_id FK
    uuid origin_monitor_id FK
    integer origin_failure_episode
    text source
    timestamptz created_at
    timestamptz updated_at
  }

  INCIDENT_UPDATE {
    uuid id PK
    text org_id FK
    uuid incident_id FK
    text status
    text message
    text created_by_user_id FK
    uuid ai_draft_id FK
    timestamptz created_at
    bigint sequence
  }

  POSTMORTEM {
    uuid id PK
    text org_id FK
    uuid incident_id FK
    jsonb content
    uuid ai_draft_id FK
    text created_by_user_id FK
    timestamptz created_at
    bigint sequence
  }

  INCIDENT_SERVICE_IMPACT {
    text org_id FK
    uuid incident_id FK
    uuid service_id FK
    text impact
    timestamptz created_at
  }

  MAINTENANCE {
    uuid id PK
    text org_id FK
    text title
    text description
    text status
    timestamptz scheduled_start_at
    timestamptz scheduled_end_at
    timestamptz started_at
    timestamptz completed_at
    text created_by_user_id FK
    timestamptz created_at
    timestamptz updated_at
  }

  MAINTENANCE_SERVICE {
    text org_id FK
    uuid maintenance_id FK
    uuid service_id FK
    timestamptz created_at
  }

  MONITOR {
    uuid id PK
    text org_id FK
    uuid service_id FK
    text type
    text name
    text target
    integer interval_seconds
    integer timeout_seconds
    boolean enabled
    integer failure_threshold
    jsonb config
    integer consecutive_failures
    integer failure_episode
    timestamptz last_checked_at
    timestamptz created_at
    timestamptz updated_at
  }

  CHECK_RESULT {
    uuid id PK
    text org_id FK
    uuid monitor_id FK
    uuid service_id FK
    timestamptz checked_at
    text status
    integer latency_ms
    text error_code
    text error_message
    jsonb metadata
    timestamptz created_at
  }

  UPTIME_ROLLUP {
    text org_id FK
    uuid service_id FK
    date day
    integer total_checks
    integer successful_checks
    integer failed_checks
    numeric uptime_ratio
    numeric avg_latency_ms
    text worst_status
    timestamptz created_at
    timestamptz updated_at
  }

  SUBSCRIBER {
    uuid id PK
    text org_id FK
    text email
    text status
    text confirmation_token_hash
    timestamptz confirmation_expires_at
    timestamptz confirmation_sent_at
    timestamptz confirmed_at
    timestamptz created_at
    timestamptz updated_at
  }

  NOTIFICATION_DELIVERY {
    uuid id PK
    text org_id FK
    uuid subscriber_id FK
    text source_type
    uuid source_id
    text status
    integer attempts
    timestamptz next_attempt_at
    bigint sequence
    text last_error
    timestamptz created_at
    timestamptz sent_at
  }

  NOTIFICATION_CURSOR {
    text org_id PK
    bigint incident_update_sequence
    timestamptz maintenance_read_at
    timestamptz read_at
    timestamptz updated_at
  }

  AI_SETTINGS {
    text org_id PK
    timestamptz enabled_at
    text enabled_by_user_id FK
    timestamptz weekly_digest_enabled_at
    timestamptz updated_at
  }

  AI_DRAFT {
    uuid id PK
    text org_id FK
    text kind
    uuid incident_id FK
    date week_start
    jsonb content
    jsonb sources
    text requested_by_user_id FK
    text provider
    text deployment
    text provider_request_id
    integer input_tokens
    integer output_tokens
    timestamptz created_at
  }

  AI_USAGE {
    text scope PK
    text scope_id PK
    date day PK
    integer calls
  }

  AI_DIGEST_PROGRESS {
    text org_id PK
    date week_start
    integer attempts
    timestamptz next_attempt_at
    timestamptz updated_at
  }

  AUTH_ORGANIZATION ||--o{ SERVICE_GROUP : owns
  SERVICE_GROUP ||--o{ SERVICE : groups
  AUTH_ORGANIZATION ||--o{ SERVICE : owns

  AUTH_ORGANIZATION ||--o{ INCIDENT : owns
  INCIDENT ||--o{ INCIDENT_UPDATE : has
  INCIDENT ||--o{ INCIDENT_SERVICE_IMPACT : affects
  SERVICE ||--o{ INCIDENT_SERVICE_IMPACT : impacted_by
  AUTH_USER ||--o{ INCIDENT : creates
  AUTH_USER ||--o{ INCIDENT_UPDATE : writes
  MONITOR ||--o{ INCIDENT : originates_draft

  AUTH_ORGANIZATION ||--o{ MAINTENANCE : owns
  MAINTENANCE ||--o{ MAINTENANCE_SERVICE : affects
  SERVICE ||--o{ MAINTENANCE_SERVICE : under_maintenance
  AUTH_USER ||--o{ MAINTENANCE : creates

  SERVICE ||--o{ MONITOR : checked_by
  MONITOR ||--o{ CHECK_RESULT : emits
  SERVICE ||--o{ CHECK_RESULT : has_results
  SERVICE ||--o{ UPTIME_ROLLUP : has_rollups

  AUTH_ORGANIZATION ||--o{ SUBSCRIBER : has
  SUBSCRIBER ||--o{ NOTIFICATION_DELIVERY : owed
  AUTH_ORGANIZATION ||--o| NOTIFICATION_CURSOR : tracked_by

  AUTH_ORGANIZATION ||--o| AI_SETTINGS : switches_on
  AUTH_ORGANIZATION ||--o{ AI_DRAFT : owns
  AUTH_ORGANIZATION ||--o| AI_DIGEST_PROGRESS : tracked_by
  AUTH_USER ||--o{ AI_DRAFT : requests
  INCIDENT ||--o{ AI_DRAFT : drafted_for
  INCIDENT ||--o{ POSTMORTEM : reported_by
  AUTH_USER ||--o{ POSTMORTEM : saves
  AI_DRAFT ||--o| INCIDENT_UPDATE : accepted_as
  AI_DRAFT ||--o| POSTMORTEM : accepted_as
```

Better Auth team and membership relationships are intentionally omitted from the WatchDog ERD because their table shapes are owned by the Better Auth organization plugin.

---

## Multi-tenant data model and RLS

### Scope model

WatchDog uses a shared database with tenant scoping by Better Auth organization id.

Tenant-scoped WatchDog tables:

- `service_groups`
- `services`
- `incidents`
- `incident_updates`
- `incident_service_impacts`
- `postmortems`
- `maintenance`
- `maintenance_services`
- `monitors`
- `check_results`
- `uptime_rollups`
- `uptime_rollup_progress`
- `monitor_ssl_warnings`
- `subscribers`
- `notification_deliveries`
- `notification_cursors`
- `ai_settings`
- `ai_drafts`
- `ai_digest_progress`

`ai_usage` is the one WatchDog table that is not tenant-scoped. AiUsage says why, and what keeps it safe.

Better-Auth-owned tables:

- user, session, account, verification
- organization, team, membership, invitation, role

Better Auth tables sit outside WatchDog tenant-scoped RLS policies. DBMate remains the only migration source of truth.

### `app.current_org_id` GUC contract

Every command/query repository operation runs inside a transaction that sets the active organization:

```sql
begin;

set local app.current_org_id = '<resolved-better-auth-org-id>';

-- repository SQL here

commit;
```

Contract:

1. CQRS middleware resolves session -> user -> active organization -> role.
2. It validates the resolved org id against the Better Auth id format and rejects malformed ids with a 4xx response.
3. It injects `org_id`, `user_id`, and role into command/query context.
4. Repository adapters open a transaction.
5. Repository adapters set `SET LOCAL app.current_org_id`.
6. Tenant-scoped SQL executes under RLS.
7. The GUC is transaction-local and disappears after commit/rollback.

### Tenant-scoped RLS policy sketch

Illustrative policy for tables that directly carry `org_id`:

```sql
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
```

Apply the same pattern to all tenant-scoped WatchDog tables that carry `org_id`.


### Tenant-scoped foreign keys

Row level security does not protect foreign keys. PostgreSQL performs referential integrity checks with row security disabled, so a tenant can reference a row it cannot read. Verified directly: as `watchdog_app` scoped to organization A, selecting another organization's `service_groups` row returned nothing while inserting a `services` row referencing that same id succeeded.

RLS protects reads and writes *of* a row. It says nothing about what a row may point *at*.

**Every foreign key between two tenant-scoped tables includes `org_id` in the key.** The referenced table carries a unique constraint on `(id, org_id)`, and the referencing table's foreign key spans `(<ref>_id, org_id)`. The database then refuses a cross-tenant reference itself, rather than relying on an application check that a single missing validation would defeat.

```sql
alter table service_groups
  add constraint service_groups_id_org_uk unique (id, org_id);

alter table services
  add constraint services_service_group_id_fkey
  foreign key (service_group_id, org_id)
  references service_groups (id, org_id)
  on delete set null (service_group_id);
```

Two details make it work. `MATCH SIMPLE`, the default, leaves the constraint unenforced when any column is null, so a nullable reference such as an ungrouped service stays legal. And `on delete set null (service_group_id)` names the column to clear, because `org_id` is `NOT NULL` and a plain `SET NULL` would try to clear it too.

This applies to every such relationship in this document — `incident_service_impacts` to `incidents` and `services`, `maintenance_services` to `maintenance` and `services`, `incidents.origin_monitor_id` to `monitors`, `check_results`, `uptime_rollups` and `monitor_ssl_warnings` to their monitors, `ai_drafts` and `postmortems` to `incidents`, `incident_updates.ai_draft_id` and `postmortems.ai_draft_id` to `ai_drafts`. `src/shared/db/tenant-rls-coverage.integration.test.ts` fails on any foreign key between two `org_id` tables that omits it.

### Join table policy sketch

Join tables include `org_id` to avoid relying on join-based RLS for simple mutations.

```sql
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
```

---

## Incident state machine

Incident lifecycle states:

- `draft`
- `investigating`
- `identified`
- `monitoring`
- `resolved`

The prompt-defined public lifecycle is:

```text
investigating -> identified -> monitoring -> resolved
```

`draft` exists for human-in-the-loop auto-incidents created by monitoring.

All three Better Auth v1 organization roles, `owner`, `admin`, and `member`, can perform v1 write actions. Finer editor/viewer permissions are roadmap.

```mermaid
stateDiagram-v2
  [*] --> draft: monitoring threshold breached
  [*] --> investigating: human creates incident

  draft --> investigating: human confirms draft
  draft --> resolved: human dismisses as resolved / no-op

  investigating --> identified: cause identified
  investigating --> monitoring: mitigation applied before formal identification
  investigating --> resolved: false alarm or immediately resolved

  identified --> monitoring: fix deployed / mitigation active
  identified --> resolved: issue resolved without monitoring phase

  monitoring --> resolved: recovery confirmed

  resolved --> [*]
```

### Allowed transitions

| From | To | Trigger | Actor |
|---|---|---|---|
| `[none]` | `draft` | Consecutive monitor failures reach threshold | Worker |
| `[none]` | `investigating` | Manual incident creation | Allowed v1 role |
| `draft` | `investigating` | Human confirms monitor-generated draft | Allowed v1 role |
| `draft` | `resolved` | Human dismisses or closes draft | Allowed v1 role |
| `investigating` | `identified` | Cause known and update posted | Allowed v1 role |
| `investigating` | `monitoring` | Mitigation deployed before formal cause statement | Allowed v1 role |
| `investigating` | `resolved` | Incident resolved or false alarm | Allowed v1 role |
| `identified` | `monitoring` | Fix/mitigation deployed and being watched | Allowed v1 role |
| `identified` | `resolved` | Resolved without separate monitoring period | Allowed v1 role |
| `monitoring` | `resolved` | Recovery confirmed | Allowed v1 role or worker-assisted suggestion requiring human confirmation |

Invariants:

- `resolved_at` is set exactly once when transitioning to `resolved`.
- Transitions of one incident are serialized. The handler reads the incident under a row lock, so concurrent requests are judged one after another against the committed status, and `resolved` stays terminal under concurrency. A posted update reads under a share lock, so it records the committed status.
- Every transition appends an `incident_updates` row in the same transaction, the declaration (`[none] -> investigating`) included. See IncidentUpdate for who writes entries and which event announces them.
- Dismissing a draft is a terminal draft-cleanup path: `TransitionIncidentCommand` from `draft` to `resolved` sets `resolved_at` as needed but emits `incident.dismissed` only, never `incident.resolved`. (ARCHITECTURE names a separate `DismissDraftIncidentCommand`; as built, one transition command serves every move. See the Epic 2 retrospective, AV-7.)
- Confirming a draft (`draft -> investigating`) emits `incident.confirmed` as well as `incident.state_changed`. It is the public announcement that a monitor-born incident is real, and one of the status recomputation triggers.
- Public notifications are emitted after the transaction commits.
- AI may draft text or suggest impact/affected services, but does not publish customer-facing updates autonomously.

---

## Maintenance state machine

Maintenance lifecycle states:

- `scheduled`
- `in_progress`
- `completed`

The worker drives time-based transitions.

```mermaid
stateDiagram-v2
  [*] --> scheduled: maintenance created

  scheduled --> in_progress: now >= scheduled_start_at
  scheduled --> completed: now >= scheduled_end_at and start was missed/cancelled-by-time policy

  in_progress --> completed: now >= scheduled_end_at

  completed --> [*]
```

### Allowed transitions

| From | To | Trigger | Actor |
|---|---|---|---|
| `[none]` | `scheduled` | Maintenance window created | Allowed v1 role |
| `scheduled` | `in_progress` | Current time reaches `scheduled_start_at` | Worker |
| `scheduled` | `completed` | Current time passes `scheduled_end_at` before start transition runs | Worker |
| `in_progress` | `completed` | Current time reaches `scheduled_end_at` | Worker |
| `scheduled` | `completed` | Human manually completes/cancels as completed | Allowed v1 role |
| `in_progress` | `completed` | Human manually completes early | Allowed v1 role |

Invariants:

- During `in_progress`, affected services resolve to `maintenance` unless a manual service override supersedes computed state.
- Editing scope. A `scheduled` window may be edited freely. A window `in_progress` accepts only a new `scheduled_end_at` and a change of affected services, the two corrections an operator needs mid-window; its title, description and start describe a window that has already begun. A `completed` window is immutable.
- Deleting is for work that never happened, so only a `scheduled` window may be deleted. A window that started or finished is completed instead, and its record survives. Both refusals are conflicts, not malformed requests.
- Changes to one window are serialized. Update, complete and delete read the window under a row lock, so concurrent requests are judged one after another against the committed status. The worker's start and complete are each one guarded `UPDATE`, which waits for that lock and re-checks its condition. So a complete that races a delete answers not found (404), and a delete that races a start is refused as a conflict (409), as any delete of a started window is.
- A window that goes straight from `scheduled` to `completed` keeps `started_at` null. Neither path may record a start that never happened.
- Worker transition commands must be idempotent.
- Worker commands emit maintenance lifecycle events only when an actual state change occurs.

---

## Status model

### Service status values

```ts
type ServiceStatus =
  | 'operational'
  | 'degraded'
  | 'partial_outage'
  | 'major_outage'
  | 'maintenance';
```

Ordering for worst-of comparison:

```ts
const SERVICE_STATUS_RANK: Record<ServiceStatus, number> = {
  operational: 0,
  maintenance: 1,
  degraded: 2,
  partial_outage: 3,
  major_outage: 4,
};
```

`maintenance` is visible and non-operational, but incident outage states outrank it when computing worst impact.

Two consequences of this being a worst-of reduction rather than a cascade, stated because story work misread it once already:

- Several active incidents naming one service reduce to the worst impact among them. `activeIncidentImpacts` is a list and is reduced, never sampled.
- An in-progress maintenance window is always considered, not only when no incident is active. A `major` incident during planned maintenance resolves to `partial_outage`: `statusFromIncidentImpact` maps `major` to `partial_outage`, which ranks 3 against maintenance's 1. Only a `critical` incident yields `major_outage`. (An earlier revision of this note said `major_outage`; the mapping above was always authoritative.)

### Incident impact values

```ts
type IncidentImpact =
  | 'none'
  | 'minor'
  | 'major'
  | 'critical';
```

Impact to service status mapping:

```ts
function statusFromIncidentImpact(impact: IncidentImpact): ServiceStatus {
  switch (impact) {
    case 'none':
      return 'operational';
    case 'minor':
      return 'degraded';
    case 'major':
      return 'partial_outage';
    case 'critical':
      return 'major_outage';
  }
}
```

### Monitor-derived status

```ts
type MonitorDerivedState =
  | 'healthy'
  | 'degraded'
  | 'failing';

function statusFromMonitorState(state: MonitorDerivedState): ServiceStatus {
  switch (state) {
    case 'healthy':
      return 'operational';
    case 'degraded':
      return 'degraded';
    case 'failing':
      return 'major_outage';
  }
}
```

**How monitor state is derived.** Decided 2026-10-06 (DEC-MON M1, `docs/bmad/planning-artifacts/sprint-change-proposal-2026-10-06.md`). From stored rows only, never from an event, so the worker's reconciliation can recompute it after a lost one. Per monitor: `healthy` when `consecutive_failures` is 0, `degraded` when it is above 0 and below `failure_threshold`, and `failing` at or above it. A disabled monitor, or one never checked, contributes nothing. Per service, `monitorState` is the worst of its contributing monitors (`failing`, then `degraded`, then `healthy`). A service with none passes null, which the resolution function treats as no input.

The `failing -> major_outage` monitor-derived mapping and the monitor-born draft default `impact: 'critical'` are both tunable product mappings. The draft is created only after N consecutive failures, never after a single failed check unless the monitor's threshold is configured to `1`.

### Status-resolution precedence function

Manual override wins. Otherwise compute worst-of active incident impact, active maintenance, and monitor-derived state.

```ts
type ResolveServiceStatusInput = {
  manualOverride: ServiceStatus | null;
  activeIncidentImpacts: IncidentImpact[];
  hasActiveMaintenance: boolean;
  monitorState: MonitorDerivedState | null; // null: no monitor contributes
};

function resolveServiceStatus(input: ResolveServiceStatusInput): ServiceStatus {
  if (input.manualOverride !== null) {
    return input.manualOverride;
  }

  const incidentStatuses = input.activeIncidentImpacts.map(statusFromIncidentImpact);

  const maintenanceStatus: ServiceStatus[] = input.hasActiveMaintenance
    ? ['maintenance']
    : [];

  const monitorStatus: ServiceStatus[] = input.monitorState
    ? [statusFromMonitorState(input.monitorState)]
    : [];

  return worstOf([
    ...incidentStatuses,
    ...maintenanceStatus,
    ...monitorStatus,
  ]);
}

function worstOf(statuses: ServiceStatus[]): ServiceStatus {
  return statuses.reduce<ServiceStatus>((worst, current) => {
    return SERVICE_STATUS_RANK[current] > SERVICE_STATUS_RANK[worst]
      ? current
      : worst;
  }, 'operational');
}
```


### Status recomputation and `service.status_changed`

`resolveServiceStatus` above is a pure function over live inputs. Emitting `service.status_changed` requires comparing a new result against a previous one, and a pure function has no previous one to compare against. The mechanism is therefore recorded here rather than left to the implementer.

**The shape is forced, not chosen.** Effective status reads four inputs owned by three modules: the manual override and monitor-derived state reach the `service` module, active incident impact belongs to `incident`, and active maintenance to `maintenance`. Modules do not import each other, so `incident` cannot compute a service's status. Recomputation is therefore event-driven and lives in the `service` module, which `ARCHITECTURE.md` section 2 already names as the owner of status recomputation orchestration.

**Services carry their last resolved status.**

| Field | Type | Constraints / Notes |
|---|---:|---|
| `last_known_status` | `text` | Not null, default `operational`. CHECK: `operational`, `degraded`, `partial_outage`, `major_outage`, `maintenance`. The most recent result of `resolveServiceStatus`, written only by the recomputation handler. |

This is a derived value held for two reasons: it is the only way to diff, and it lets the public read model return status without recomputing across incidents, maintenance windows and monitor results on every request.

**Recomputation is triggered by events, never by a direct call across a module boundary.** The `service` module subscribes to every event that can move a service's status:

- `incident.created`, `incident.confirmed`, `incident.state_changed`, `incident.resolved`, `incident.dismissed`, `incident.updated`
- `maintenance.started`, `maintenance.completed`, `maintenance.deleted`, `maintenance.updated`
- `service.manual_override_set`, `service.manual_override_cleared`, `service.restored`
- `monitor.state_changed`

`incident.updated` and `maintenance.updated` are on the list because an edit can rewrite an active incident's affected services and their impacts, or an in-progress window's affected services. `service.restored` is there because archived services are skipped, so a restored service returns holding whatever it held when it was archived. An earlier revision of this list omitted all three; Story 2.17 found each to be a way for status to move without an announcement.

Monitoring triggers recomputation through `monitor.state_changed` only, which fires when a monitor's derived state moves. An earlier revision listed `monitor.check_succeeded` and `monitor.check_failed`, which would lock and recompute every live service in the organization on every check, though a check that leaves the derived state where it was cannot move a status. Decided 2026-10-06 (DEC-MON M3); it also settles Epic 2's D-2 for monitor traffic.

**The inputs, precisely.** Active incident impact is the per-service impact (`incident_service_impacts.impact`, not the incident's headline impact) on incidents in `investigating`, `identified` or `monitoring`. A `draft` is excluded: it is unconfirmed and was never shown to customers. Active maintenance is membership of a window in `in_progress`.

**Every live service in the organization is recomputed, not only those the event names.** By the time the handler runs, the link rows that would say which services were affected may be gone: an edit can drop a service from an incident, and deleting a window cascades its links away. A status page holds tens of services, so recomputing all of them is one cheap read, and the diff keeps it silent for services whose answer did not move.

Where the result differs from `last_known_status`, the handler writes the new value and emits `service.status_changed`, after the transaction commits. Where it does not differ, nothing is written and nothing is emitted; the handler is idempotent and safe to run repeatedly.

**Status settles just after the command that moved it, not atomically with it.** The command commits and returns; the event it emitted then drives a recomputation the command does not await. A read issued the instant a status-moving command returns can therefore still see the previous value, for as long as the handler takes: milliseconds, in-process. Nothing needs invalidating, since every read consults `last_known_status` directly. A client that must observe the change as it lands listens for `service.status_changed` (Epic 4) rather than re-reading.

**Recomputations of one organization are serialized.** The handler locks the organization's live services (`for no key update`) before reading any input. Without the lock, two concurrent recomputations can both see the old value and both announce the change, or a slower one can overwrite a newer answer with a stale one. `for no key update` rather than `for update`, so an insert whose foreign-key check takes `for key share` on a service, such as naming it on an incident, does not wait behind a recomputation.

Each recomputation runs under the tenant context of the organization named in the triggering event, so one worker pass across several organizations recomputes each under its own.

Archived services are skipped. They appear on no public or active list, so announcing their status changes would fan out events nobody can act on.

**What `last_known_status` cannot say is when it changed.** The handler writes the value and deliberately leaves `updated_at` alone, so it still records human edits, and no column records the moment a status moved. A page can therefore say a service is degraded, and say since when only for a service an incident or a window explains, from that incident's or window's own timestamps. "Degraded since 14:02" for a service degraded by a manual override, or from Epic 5 by monitor state, is not representable. Out of scope for v1, and the cheapest fix when it is wanted is a `status_changed_at` column written by this handler when, and only when, the value moves. Recorded here because the story 3.1 wireframe, which called itself throwaway, was the only place that said so (Epic 3 retrospective, AV-7).

**The risk is a derived column drifting from its inputs**, and there are two ways it can. A future write path could move an input without emitting one of the events above; the event catalog is the guard for that, since a command that changes status without emitting is already a defect by the definition of done. The other way is a recomputation that simply fails: the events are one-shot and nothing re-emits them, so a transient database error, or a process that died mid-flight, leaves `last_known_status` wrong until some unrelated change in that organization.

**The worker therefore reconciles.** Every pass recomputes each organization after its other work, which is the same recomputation the events trigger: idempotent, and silent when nothing moved, so a healthy system pays one cheap read per organization per pass and announces nothing. Drift that it does correct is logged, because a correction means an event was lost and that is worth knowing about. This was deferred to post-v1 until the Epic 2 retrospective found the failure path (R-7).

### Public status page

What `/status/:orgSlug` shows, and the one status it leads with. Decided 2026-09-21 by the Epic 3 retrospective (R-1, R-2, R-12). Until then the banner rule lived only in the story 3.1 wireframe, and the page published what the rule below now withholds.

**A service is visible** when it is `is_public` and not archived. Only visible services are listed.

**Incidents and windows are judged by the services they name.** The page considers active incidents (`investigating`, `identified`, `monitoring`) and open windows (`scheduled`, `in_progress`), and for each one:

| It names | The page |
|---|---|
| no service | lists it, with no affected services. Blast radius is often unknown when an incident is declared, and an operator who has not named services yet still means customers to see it. |
| at least one visible service | lists it, with only the visible services as affected. |
| only services that are not visible | leaves it off. It describes components the organization chose not to publish. |

An affected-service reference that is not visible is never published, even as an opaque id: it announces a component the organization withheld, and it names nothing a renderer has in its service list.

Visibility is judged from current rows at read time. Making a service private, or archiving it, takes the incidents and windows that named only it off the page with it; nothing about them is stored.

**An incident's timeline leaves out its draft era.** The page shows a listed incident's entries oldest first by `sequence`, except those recorded with status `draft`. A draft was never shown to customers, and neither were the notes taken while it was one. A posted update records the incident's current status, and an update may be posted to a draft (decided 2026-09-23, closing Epic 2's D-4; see IncidentUpdate), so before this rule, confirming a draft published every triage note written on it (Epic 3 retrospective, R-4). A confirmed draft's timeline therefore opens at its confirmation, the `draft -> investigating` entry.

**The banner.** `overallStatus` is `worstOf` over two lists:

- every visible service's `last_known_status`;
- every *listed* incident's headline impact (`incidents.impact`), through `statusFromIncidentImpact`.

The second list is why a listed `critical` incident can never sit under an `operational` banner, whether it names no service, names services that are private, or names public ones whose own status has not caught up. The headline impact is the one the page prints beside the incident, so the banner agrees with what a reader sees. An incident the rule leaves off contributes nothing, so a private incident cannot raise the banner by the back door. A window reaches the banner only through the services it puts in `maintenance`.

**Uptime comes from the rollups.** `uptime.windowDays` is 90. `uptime.services` is empty until rollups exist, which is how an integrator tells "no data yet" from "100% uptime". Once a visible service has a rollup in the window, it carries one entry per day in the window, oldest first, so a renderer draws its bars without date arithmetic. Decided 2026-10-09 (owner): `uptime.services` holds only the visible services with at least one rollup in the window. A visible service with none is left out of it and stays in the ordinary services list; its absence means no observations in the window, not 100% uptime, and not necessarily a disabled monitor. An included service carries all 90 days. A day the rollups have no row for carries `uptimeRatio: null` and `worstStatus: null`: no checks ran that day, because the monitor did not exist yet or the worker was down, and that is a gap rather than an outage. `worstStatus` is the rollup's `worst_status`, the three-level monitor scale (`operational`, `degraded`, `major_outage`) computed from `check_results` alone, and it is what colours a day's bar. The payload carried no such field until the Epic 3 retrospective added it (R-17), while the contract still had no integrator to break.

This rule is written for the page; it is not yet applied everywhere these items are referenced publicly. `ARCHITECTURE.md` section 5.4 leaves the unimplemented public event gate abstract because its earlier draft-only sketch did not enforce this rule. Epic 4 builds that gate and must apply the full rule there too, including privacy-safe invalidation when public visibility changes.

Decided 2026-10-18 (owner): the live stream sends this page rather than individual events, so it applies this rule by composing the page, and a visibility change reaches a stream as a page without the item (`ARCHITECTURE.md` section 5.4).

---

## Monitoring data

### `check_results` partitioning strategy

`check_results` is append-only and partitioned by time using `checked_at`.

Recommended v1 partitioning:

- Range partition by month.
- Keep indexes local to partitions.
- Query 90-day public uptime through rollups, not raw check rows.
- Raw `check_results` retention defaults to 30 days via `CHECK_RESULTS_RETENTION_DAYS=30`, and is at least 7 (story 8.14).
- The worker's partition-maintenance job detaches and drops partitions older than the configured raw retention window. This is a metadata operation; it must not perform row-level deletes for raw rows.
- `uptime_rollups` retention defaults to 400 days via `ROLLUP_RETENTION_DAYS=400`, and is at least 90, so that the public page's 90 days are always there (story 8.14). Rollup rows older than the configured value are pruned.
- **Partitions and RLS.** Decided 2026-10-06 (DEC-MON M4). Each partition is a table of its own carrying `org_id`, and a policy on the parent governs only rows reached through the parent. `watchdog_app` therefore holds no privilege on any partition: the function that creates one (ARCHITECTURE section 6.1) revokes the default grants, so the runtime role reads and writes only through `check_results`. It also enables and forces RLS on the partition with the parent's policy, so `tenant-rls-coverage.integration.test.ts` holds unchanged and a grant added by mistake would still be scoped.
- The differing lifetimes are intentional: raw rows serve recent forensics; public 90-day bars read rollups only, and retaining at least 400 days keeps room for a trailing-year public view later without a data-gap migration.

Illustrative DDL:

```sql
create table check_results (
  id uuid not null,
  org_id text not null,
  monitor_id uuid not null references monitors(id),
  service_id uuid not null references services(id),
  checked_at timestamptz not null,
  status text not null check (status in ('success', 'failure')),
  latency_ms integer null,
  error_code text null,
  error_message text null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),

  primary key (id, checked_at)
) partition by range (checked_at);
```

`org_id` references the committed Better Auth `organization.id` text column; the exact table name is pinned by the committed Better Auth DBMate migration.

Example monthly partition:

```sql
create table check_results_2026_06
partition of check_results
for values from ('2026-06-01') to ('2026-07-01');
```

Suggested indexes:

```sql
create index check_results_org_service_checked_at_idx
on check_results (org_id, service_id, checked_at desc);

create index check_results_org_monitor_checked_at_idx
on check_results (org_id, monitor_id, checked_at desc);

create index check_results_failure_idx
on check_results (org_id, monitor_id, checked_at desc)
where status = 'failure';
```

### Daily rollup definition

Preferred v1 implementation: `uptime_rollups` table refreshed by worker.

Reasons:

- Deterministic writes.
- Easy 90-day public page query.
- No separate TSDB.
- Avoids repeatedly scanning partitions for public reads.

Illustrative table:

```sql
create table uptime_rollups (
  org_id text not null,
  service_id uuid not null references services(id),
  day date not null,
  total_checks integer not null,
  successful_checks integer not null,
  failed_checks integer not null,
  uptime_ratio numeric(6,5) not null,
  avg_latency_ms numeric null,
  worst_status text not null check (worst_status in ('operational', 'degraded', 'major_outage')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  primary key (org_id, service_id, day)
);
```

`org_id` references the committed Better Auth `organization.id` text column.

Rollup upsert sketch:

```sql
insert into uptime_rollups (
  org_id,
  service_id,
  day,
  total_checks,
  successful_checks,
  failed_checks,
  uptime_ratio,
  avg_latency_ms,
  worst_status,
  updated_at
)
select
  cr.org_id,
  cr.service_id,
  date_trunc('day', cr.checked_at)::date as day,
  count(*)::integer as total_checks,
  count(*) filter (where cr.status = 'success')::integer as successful_checks,
  count(*) filter (where cr.status = 'failure')::integer as failed_checks,
  (
    count(*) filter (where cr.status = 'success')::numeric
    / nullif(count(*)::numeric, 0)
  ) as uptime_ratio,
  avg(cr.latency_ms) filter (where cr.status = 'success') as avg_latency_ms,
  case
    when count(*) filter (where cr.status = 'failure') = 0 then 'operational'
    when count(*) filter (where cr.status = 'failure') < count(*) then 'degraded'
    else 'major_outage'
  end as worst_status,
  now() as updated_at
from check_results cr
where cr.checked_at >= $1
  and cr.checked_at < $2
group by cr.org_id, cr.service_id, date_trunc('day', cr.checked_at)::date
on conflict (org_id, service_id, day)
do update set
  total_checks = excluded.total_checks,
  successful_checks = excluded.successful_checks,
  failed_checks = excluded.failed_checks,
  uptime_ratio = excluded.uptime_ratio,
  avg_latency_ms = excluded.avg_latency_ms,
  worst_status = excluded.worst_status,
  updated_at = now();
```

90-day query sketch. The window is the last 90 UTC days, today included, never the session's `current_date`. Only visible services with a rollup in the window are listed, and each carries all 90 days, with the rollup's columns null for a day it has no row for (see Public status page):

```sql
select
  i.service_id,
  d.day,
  r.uptime_ratio,
  r.worst_status
from (
  select distinct rr.service_id
  from uptime_rollups rr
  join services s on s.id = rr.service_id and s.org_id = rr.org_id
  where s.is_public = true and s.archived_at is null
    and rr.day between (now() at time zone 'UTC')::date - 89
                   and (now() at time zone 'UTC')::date
) i
cross join (
  select (now() at time zone 'UTC')::date - 89 + generate_series(0, 89) as day
) d
left join uptime_rollups r
  on r.service_id = i.service_id and r.day = d.day
order by i.service_id, d.day;
```

Row level security scopes `uptime_rollups` and `services` to the organization, so the sketch carries no `org_id` predicate.

### Consecutive-failure to draft-incident rule

Decided 2026-10-06 (DEC-MON M2, `docs/bmad/planning-artifacts/sprint-change-proposal-2026-10-06.md`). An earlier revision had monitoring create the draft itself and append to an event table. The first is a write across a module boundary, and the second is an outbox that was never designed. Both are withdrawn.

Monitor execution flow:

1. The worker selects due enabled monitors by joining `monitors` to active services and filtering `services.archived_at IS NULL` (ARCHITECTURE section 6.0.1).
2. It executes the synthetic check, subject to ARCHITECTURE section 6.5.
3. In one tenant transaction it appends a `check_results` row, locks the monitor row (`for no key update`), and updates `consecutive_failures` (success resets it to `0`, failure adds `1`) and `last_checked_at`. If the derived state enters `failing`, it increments `failure_episode` in the same transaction.
4. After commit it emits `monitor.check_succeeded` or `monitor.check_failed`. If the monitor's derived state moved, it also emits `monitor.state_changed`. If the state became `failing` it emits `monitor.threshold_breached`, carrying the new `failure_episode`, and if it went from `failing` to `healthy`, `monitor.recovered`.
5. The `incident` module handles `monitor.threshold_breached` through `src/shared/events/` and creates the draft: `source: monitoring`, `origin_monitor_id` and `origin_failure_episode` set, impact `critical`, the monitor's service affected at `critical`. It emits `incident.draft_created`. Monitoring never writes `incidents`. Like the reconciliation in step 6, it opens no draft when the service is archived or the monitor disabled by then (decided 2026-12-31, owner; story 8.13).
6. Events are one-shot, so the worker pass reconciles drafts as it reconciles status: a monitor at or above its threshold, with no open draft, no unresolved confirmed incident it originated, and no incident at all for its current `failure_episode`, gets one through the same incident command. The partial unique indexes make both paths idempotent, and a unique violation means "already exists". A dismissed draft therefore stays dismissed for the rest of its episode.
7. A human confirms, edits, or dismisses the draft. Dismissing acknowledges the current failure episode (Incident, one proposal per failure episode).

Sketch:

```ts
// monitoring module, in the worker
async function recordCheckResult(orgId: string, result: CheckResult): Promise<void> {
  const { monitor, before, after } = await withTenantTransaction(orgId, async tx => {
    await checkResults.append(tx, result);
    const monitor = await monitors.getForUpdate(tx, result.monitorId);
    const consecutiveFailures =
      result.status === 'success' ? 0 : monitor.consecutiveFailures + 1;
    const before = monitorStateOf(monitor);
    // The check just ran, so the monitor is no longer never-checked.
    const after = monitorStateOf({ ...monitor, consecutiveFailures, lastCheckedAt: result.checkedAt });
    const failureEpisode =
      after === 'failing' && before !== 'failing'
        ? monitor.failureEpisode + 1
        : monitor.failureEpisode;
    await monitors.recordCheck(tx, monitor.id, consecutiveFailures, failureEpisode, result.checkedAt);
    return { monitor: { ...monitor, failureEpisode }, before, after };
  });

  // after commit
  eventBus.emit(result.status === 'success' ? checkSucceeded(monitor) : checkFailed(monitor));
  if (after !== before) eventBus.emit(monitorStateChanged(monitor, before, after));
  if (after === 'failing' && before !== 'failing') eventBus.emit(thresholdBreached(monitor));
  if (before === 'failing' && after === 'healthy') eventBus.emit(monitorRecovered(monitor));
}

// incident module, handling monitor.threshold_breached
async function createDraftFromMonitor(event: ThresholdBreached): Promise<void> {
  const created = await withTenantTransaction(event.orgId, tx =>
    incidents.insertDraftIfAbsent(tx, {
      // insert ... on conflict do nothing: incidents_monitor_draft_uk and
      // incidents_monitor_episode_uk both make a repeat "already exists"
      originMonitorId: event.monitorId,
      originFailureEpisode: event.failureEpisode,
      serviceId: event.serviceId,
      title: `Monitor failure: ${event.monitorName}`,
      impact: 'critical',
      source: 'monitoring',
    }),
  );
  if (created) eventBus.emit(incidentDraftCreated(created));
}
```

The partial unique indexes on `(org_id, origin_monitor_id) where status = 'draft'` and on `(org_id, origin_monitor_id, origin_failure_episode)` are the authoritative guards, against a duplicate open draft and against reopening an acknowledged episode; an app-level look-up first is an optional fast path.

---

## Canonical event catalog

This is the authoritative event-name catalog. Other docs reference these names only.

Events are emitted on the in-process event bus inside the process that performs the command. Events that need cross-process fanout or client real-time delivery are bridged to Postgres `LISTEN/NOTIFY` on `watchdog_events`.

Payloads are illustrative and versionable. Visibility is authoritative for public SSE gating.

### Service events

| Event name | Emitted when | Bridge to LISTEN/NOTIFY | Visibility |
|---|---|---:|---|
| `service.status_changed` | Effective status changes | Yes | Public |
| `service.created` | Service is created | Yes | Public |
| `service.updated` | Service metadata changes | Yes | Public |
| `service.archived` | Service is archived | Yes | Public |
| `service.restored` | Service is restored | Yes | Public |
| `service.manual_override_set` | Manual status override is set | Yes | Admin-only |
| `service.manual_override_cleared` | Manual status override is cleared | Yes | Admin-only |
| `service_group.created` | Service group is created | Yes | Public |
| `service_group.updated` | Service group changes | Yes | Public |
| `service_group.deleted` | Service group is removed | Yes | Public |

### Incident events

| Event name | Emitted when | Bridge to LISTEN/NOTIFY | Visibility |
|---|---|---:|---|
| `incident.created` | Human-created incident is created directly | Yes | Public, draft-gated |
| `incident.draft_created` | Incident module creates a monitor-triggered draft | Yes | Admin-only |
| `incident.confirmed` | Draft incident is confirmed | Yes | Public |
| `incident.updated` | Incident title, impact, affected services, or metadata changes | Yes | Public, draft-gated |
| `incident.update_posted` | Append-only incident update is created | Yes | Public, draft-gated |
| `incident.state_changed` | Incident lifecycle state changes | Yes | Admin-only |
| `incident.resolved` | Incident reaches `resolved` | Yes | Public |
| `incident.dismissed` | Draft incident is dismissed | Yes | Admin-only |

`incident.created` is public only when the incident-status check finds `status != 'draft'`. That admits direct human-created incidents immediately and suppresses monitor-born drafts. The same gate covers `incident.updated` and `incident.update_posted`, which is what keeps an edit to a draft, or a note posted to one, from reaching a public subscriber: an action taken while an incident is a draft announces itself to admin surfaces only. Decided 2026-09-23 with the rule above, closing Epic 2's D-4.

An `*.updated` event announces a change, not an attempt. `UpdateIncidentCommand` and `UpdateMaintenanceCommand` compare the row as it was against the row as it is, and the cover it had against the cover it has, and emit nothing when they match: a no-op edit would otherwise trigger a status recomputation and wake every public subscriber. Each reads the row under its row lock (`for no key update`) and holds it through validation and the write, so concurrent edits are judged one after another against the committed row: an affected-service replacement is never merged with another, a maintenance window's lifecycle cannot move between the check and the write, and each edit announces exactly the change it made. `UpdateMonitorCommand` does the same comparison under the same lock. Decided 2026-09-23, closing Epic 2's D-3; serialized 2026-10-28 (#148).

### Maintenance events

| Event name | Emitted when | Bridge to LISTEN/NOTIFY | Visibility |
|---|---|---:|---|
| `maintenance.created` | Maintenance window is created | Yes | Public |
| `maintenance.updated` | Maintenance window changes | Yes | Public |
| `maintenance.started` | Maintenance transitions to `in_progress` | Yes | Public |
| `maintenance.completed` | Maintenance transitions to `completed` | Yes | Public |
| `maintenance.deleted` | Maintenance is removed | Yes | Public |

### Monitoring events

| Event name | Emitted when | Bridge to LISTEN/NOTIFY | Visibility |
|---|---|---:|---|
| `monitor.created` | Monitor is created | No | Admin-only |
| `monitor.updated` | Monitor configuration changes | No | Admin-only |
| `monitor.deleted` | Monitor is deleted. Deferred past v1, which has no monitor delete (Monitor) | No | Admin-only |
| `monitor.check_succeeded` | A check succeeds after execution | Optional | Admin-only |
| `monitor.check_failed` | A check fails after execution | Optional | Admin-only |
| `monitor.state_changed` | A monitor's derived state moves (Status model, How monitor state is derived) | Optional | Admin-only |
| `monitor.recovered` | Monitor transitions from failing to healthy | Yes | Admin-only |
| `monitor.threshold_breached` | Consecutive failure threshold is reached | Yes | Admin-only |
| `monitor.ssl_expiry_warning` | An SSL-expiry check first comes inside its warning window (Monitor, SSL-expiry checks) | Yes | Admin-only |
| `uptime.rollup_refreshed` | Daily uptime rollup is refreshed | Optional | Admin-only |

### Notification events

| Event name | Emitted when | Bridge to LISTEN/NOTIFY | Visibility |
|---|---|---:|---|
| `subscriber.created` | Subscriber starts signup flow | No | Admin-only |
| `subscriber.confirmed` | Subscriber confirms email | No | Admin-only |
| `subscriber.unsubscribed` | Subscriber unsubscribes | No | Admin-only |
| `notification.email_queued` | Email notification is queued | No | Admin-only |
| `notification.email_sent` | Email notification is sent | No | Admin-only |
| `notification.email_failed` | A delivery is marked `failed` or `abandoned` | No | Admin-only |

### AI events

AI events are internal audit/domain events. AI does not publish customer-facing content autonomously. Each is emitted once, after the draft is stored or the answer is ready, and carries ids only, never a draft's text or a question (decided 2026-12-24).

| Event name | Emitted when | Bridge to LISTEN/NOTIFY | Visibility |
|---|---|---:|---|
| `ai.incident_update_drafted` | Copilot drafts an incident update | No | Admin-only |
| `ai.postmortem_drafted` | Copilot drafts a postmortem | No | Admin-only |
| `ai.weekly_digest_drafted` | Weekly digest is drafted | No | Admin-only |
| `ai.nl_query_answered` | NL query use case returns an answer | No | Admin-only |

### LISTEN/NOTIFY channel sketch

Use org-scoped payloads and stable event names.

Illustrative channel naming:

```text
watchdog_events
```

Illustrative payload:

```json
{
  "eventName": "incident.updated",
  "orgId": "org_123",
  "aggregateType": "incident",
  "aggregateId": "00000000-0000-0000-0000-000000000000",
  "occurredAt": "2026-06-05T00:00:00.000Z",
  "version": 1
}
```

The payload is exactly these six keys; nothing else from the event's own payload (no title, name, slug, message, `from`/`to` or update id) goes on the wire. `eventName` is the catalog's dotted name; the in-process bus's `incident/created` is sent as `incident.created`.

- `aggregateType` is the event's prefix: `service`, `service_group`, `incident`, `maintenance` or `monitor`.
- `aggregateId` is the event payload's `id`, or its `monitorId` for `monitor.*` events.
- `uptime.rollup_refreshed` is the exception: a refresh covers the whole organization, so it carries `aggregateType: 'organization'` and `aggregateId` equal to `orgId`. Decided 2026-10-18.
- `occurredAt` is when the event was emitted, the bus's `meta.timestamp` as an ISO string (ARCHITECTURE 5.3), not the time the notification is sent. An event without that stamp is refused: the bridge's handler throws, and the bus logs it as a handler failure.

Illustrative SQL emit, with the payload built by the application and passed as one parameter:

```sql
select pg_notify('watchdog_events', $1);
```

Bridge rule:

- Use the in-process bus for same-process handlers.
- Bridge only events needed for cross-process fanout, SSE, GraphQL subscriptions, public status updates, or notification dispatch.
- Keep payloads small; subscribers re-query read models by `orgId` and aggregate id.

---

## DDL sketch: text values and CHECK constraints

Illustrative only; final migrations belong in DBMate migration files.

WatchDog does not use PostgreSQL enum types for mutable product ladders. Use `text` columns plus `CHECK` constraints:

```sql
alter table services
  add constraint services_manual_status_override_ck
  check (
    manual_status_override is null
    or manual_status_override in (
      'operational',
      'degraded',
      'partial_outage',
      'major_outage',
      'maintenance'
    )
  );

alter table incidents
  add constraint incidents_status_ck
  check (status in ('draft', 'investigating', 'identified', 'monitoring', 'resolved'));

alter table incidents
  add constraint incidents_impact_ck
  check (impact in ('none', 'minor', 'major', 'critical'));

alter table maintenance
  add constraint maintenance_status_ck
  check (status in ('scheduled', 'in_progress', 'completed'));

alter table monitors
  add constraint monitors_type_ck
  check (type in ('http', 'tcp', 'keyword', 'ssl_expiry'));

alter table subscribers
  add constraint subscribers_status_ck
  check (status in ('pending', 'confirmed', 'unsubscribed'));
```

Rationale: the status ladders are tunable. A `CHECK` constraint update is a one-line migration, while a database type change is heavier and creates avoidable coupling between domain iteration and PostgreSQL type management.

---

## Cross-links

- Runtime architecture, CQRS middleware, API/worker entrypoints, and real-time topology: [ARCHITECTURE.md](./ARCHITECTURE.md)
- Product overview, stack table, quickstart, scripts, and repo layout: [README.md](../../README.md)
- Agentic-AI product spec, provider-port contract, and human-in-the-loop gates: [AI.md](./AI.md)
- v1 definition of done, roadmap items, and non-goals: [ROADMAP.md](./ROADMAP.md)
