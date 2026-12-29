-- No-mass-drop guard for the active-ZIP store rule.
-- If a job would drop more than max_priced_drop_share of the stores priced
-- in the last 2 days, it keeps those stores and records a Needs you event.
-- Default share is 20 percent.
-- Rollback:
--   drop table if exists active_zip_scope_guard_events;
--   drop table if exists active_zip_scope_settings;

create table if not exists active_zip_scope_settings (
  id text primary key,
  max_priced_drop_share numeric(5, 4) not null default 0.20
    check (max_priced_drop_share > 0 and max_priced_drop_share <= 1)
);

insert into active_zip_scope_settings (id, max_priced_drop_share)
values ('default', 0.20)
on conflict (id) do nothing;

create table if not exists active_zip_scope_guard_events (
  id bigserial primary key,
  job_name text not null,
  priced_store_count integer not null,
  drop_store_count integer not null,
  drop_share numeric(8, 6) not null,
  max_priced_drop_share numeric(5, 4) not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_active_zip_scope_guard_events_created_at
  on active_zip_scope_guard_events (created_at desc);
