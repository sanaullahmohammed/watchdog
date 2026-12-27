-- migrate:up
-- How many AI calls were counted on each UTC day. The call gate raises the
-- three counts of a call in one transaction, each only while it is below its
-- limit. DOMAIN.md (AiUsage), Story 7.3.
--
-- Not tenant-scoped, on purpose: one person's calls, the worker's and the whole
-- server's span organizations, so a row-level policy would hide them from the
-- count. The table holds ids and numbers, never a text, and no API returns it.
-- scope_id has no foreign key, because a person or an organization may be
-- deleted, and old rows go by retention.
create table ai_usage (
  scope text not null,
  scope_id text not null,
  day date not null,
  calls integer not null,

  primary key (scope, scope_id, day),

  constraint ai_usage_scope_ck
    check (scope in ('person', 'worker', 'organization', 'server'))
);

-- migrate:down
drop table if exists ai_usage;
