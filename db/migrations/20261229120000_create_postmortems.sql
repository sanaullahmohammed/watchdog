-- migrate:up
-- The report on a resolved incident, one row for each version a person saved.
-- DOMAIN.md (Postmortem), Story 7.8.
create table postmortems (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references "organization" ("id") on delete cascade,
  incident_id uuid not null,
  content jsonb not null,
  ai_draft_id uuid,
  created_by_user_id text references "user" ("id") on delete set null,
  -- For display, as on incident_updates. `sequence` is the order of versions.
  created_at timestamptz not null default clock_timestamp(),
  sequence bigint generated always as identity,

  -- Spans org_id, as every tenant-scoped key does.
  constraint postmortems_incident_fkey
    foreign key (incident_id, org_id)
    references incidents (id, org_id) on delete cascade,

  -- Spans the incident too, so a draft is accepted only for its own. No on
  -- delete rule: an accepted draft cannot be deleted, while deleting the
  -- organization removes both and still works.
  constraint postmortems_ai_draft_fkey
    foreign key (ai_draft_id, incident_id, org_id)
    references ai_drafts (id, incident_id, org_id)
);

-- Each draft is used once, even by two saves at the same moment.
create unique index postmortems_ai_draft_uk
  on postmortems (ai_draft_id) where ai_draft_id is not null;
create unique index postmortems_sequence_idx
  on postmortems (incident_id, sequence);
create index postmortems_org_id_idx on postmortems (org_id);

alter table postmortems enable row level security;
alter table postmortems force row level security;

create policy postmortems_org_isolation
on postmortems
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

-- A version is never changed or removed, and only Postgres numbers it: insert
-- is granted per column and the sequence is withheld, as on incident_updates
-- (20261017130000).
revoke insert, update, delete on postmortems from watchdog_app;
grant insert (id, org_id, incident_id, content, ai_draft_id, created_by_user_id, created_at)
  on postmortems to watchdog_app;
revoke usage, select on sequence postmortems_sequence_seq from watchdog_app;

-- migrate:down
drop table if exists postmortems;
