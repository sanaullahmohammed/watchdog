-- migrate:up
-- One row of AI settings per organization. No row, or a row without times,
-- means both switches are off.
-- DOMAIN.md (AiSettings), Story 7.2.
create table ai_settings (
  org_id text primary key references "organization" ("id") on delete cascade,
  enabled_at timestamptz,
  enabled_by_user_id text references "user" ("id") on delete set null,
  weekly_digest_enabled_at timestamptz,
  updated_at timestamptz not null default now(),

  -- The weekly digest can be on only while AI assistance is on.
  constraint ai_settings_weekly_digest_needs_ai_ck
    check (weekly_digest_enabled_at is null or enabled_at is not null)
);

alter table ai_settings enable row level security;
alter table ai_settings force row level security;

create policy ai_settings_org_isolation
on ai_settings
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

-- migrate:down
drop table if exists ai_settings;
