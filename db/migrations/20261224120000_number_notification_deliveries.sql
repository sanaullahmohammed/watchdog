-- migrate:up
-- A pass queues all its rows as due at one moment, so the claim breaks the tie
-- by the order the rows were written. DOMAIN.md (NotificationDelivery).
-- Adding the column rewrites the table under ACCESS EXCLUSIVE and numbers
-- existing rows in stored order.
alter table notification_deliveries
  add column sequence bigint generated always as identity;

-- A pass's rows share one next_attempt_at; without sequence in the index a
-- claim would sort them all.
drop index notification_deliveries_due_idx;
create index notification_deliveries_due_idx
on notification_deliveries (org_id, next_attempt_at, sequence)
where status = 'pending';

-- Numbering a row needs no privilege on the sequence, so watchdog_app gets none.
revoke usage, select on sequence notification_deliveries_sequence_seq
  from watchdog_app;

-- migrate:down
drop index notification_deliveries_due_idx;
create index notification_deliveries_due_idx
on notification_deliveries (org_id, next_attempt_at)
where status = 'pending';
alter table notification_deliveries drop column sequence;
