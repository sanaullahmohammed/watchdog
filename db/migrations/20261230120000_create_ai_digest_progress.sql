-- migrate:up
-- How far the worker is with each organization's Monday digest: one row per
-- organization. A week is finished once `next_attempt_at` is null, whatever
-- came of it. DOMAIN.md (AiDigestProgress), Story 7.13.
create table ai_digest_progress (
  org_id text primary key references "organization" ("id") on delete cascade,
  week_start date not null,
  attempts integer not null,
  next_attempt_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table ai_digest_progress enable row level security;
alter table ai_digest_progress force row level security;

create policy ai_digest_progress_org_isolation
on ai_digest_progress
using (
  org_id = current_setting('app.current_org_id', true)
)
with check (
  org_id = current_setting('app.current_org_id', true)
);

-- migrate:down
drop table if exists ai_digest_progress;
