-- migrate:up
-- One text the AI wrote for a person to read. DOMAIN.md (AiDraft), Story 7.4.
create table ai_drafts (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references "organization" ("id") on delete cascade,
  kind text not null,
  incident_id uuid,
  -- The Monday a digest's week begins, in UTC.
  week_start date,
  content jsonb not null,
  sources jsonb not null,
  requested_by_user_id text references "user" ("id") on delete set null,
  provider text not null,
  deployment text not null,
  provider_request_id text,
  input_tokens integer,
  output_tokens integer,
  created_at timestamptz not null default now(),

  constraint ai_drafts_kind_ck
    check (kind in ('incident_update', 'postmortem', 'weekly_digest')),
  constraint ai_drafts_kind_keys_ck check (
    case
      when kind = 'weekly_digest'
        then week_start is not null and incident_id is null
      else incident_id is not null and week_start is null
    end
  ),

  -- What the accepting tables reference, so a draft can only be accepted for
  -- its own incident.
  constraint ai_drafts_id_incident_org_uk unique (id, incident_id, org_id),

  -- Spans org_id, as every tenant-scoped key does.
  constraint ai_drafts_incident_fkey
    foreign key (incident_id, org_id)
    references incidents (id, org_id) on delete cascade
);

create index ai_drafts_org_id_created_at_idx
  on ai_drafts (org_id, created_at desc);
create index ai_drafts_incident_id_idx on ai_drafts (incident_id);

alter table ai_drafts enable row level security;
alter table ai_drafts force row level security;

create policy ai_drafts_org_isolation
on ai_drafts
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

-- What the AI wrote is never altered. DELETE stays, for retention.
revoke update on ai_drafts from watchdog_app;

-- migrate:down
drop table if exists ai_drafts;
