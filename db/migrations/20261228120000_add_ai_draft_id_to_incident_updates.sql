-- migrate:up
-- The AI draft an entry's text began as, which makes the entry the record of
-- who approved it. DOMAIN.md (IncidentUpdate), Story 7.6.
alter table incident_updates add column ai_draft_id uuid;

-- The key spans the incident and the organization, so a draft is accepted only
-- for its own incident. No on delete rule: an accepted draft cannot be deleted,
-- while deleting the organization removes both and still works.
alter table incident_updates
  add constraint incident_updates_ai_draft_fkey
  foreign key (ai_draft_id, incident_id, org_id)
  references ai_drafts (id, incident_id, org_id);

-- Each draft is used once, even by two posts at the same moment.
create unique index incident_updates_ai_draft_uk
  on incident_updates (ai_draft_id) where ai_draft_id is not null;

-- Insert is granted per column (20261017130000).
grant insert (ai_draft_id) on incident_updates to watchdog_app;

-- migrate:down
alter table incident_updates drop column if exists ai_draft_id;
