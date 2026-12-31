-- Shopper and ingest timeouts. The shopper pool and Flipp fetches read this row.
-- Env overlays may replace a value for a local debug run. Defaults stay here.
-- Rollback: drop table if exists runtime_timeout_settings;

create table if not exists runtime_timeout_settings (
  id text primary key,
  shopper_statement_timeout_ms integer not null default 5000
    check (shopper_statement_timeout_ms >= 1000 and shopper_statement_timeout_ms <= 30000),
  shopper_idle_in_transaction_ms integer not null default 5000
    check (shopper_idle_in_transaction_ms >= 1000 and shopper_idle_in_transaction_ms <= 30000),
  ingest_statement_timeout_ms integer not null default 60000
    check (ingest_statement_timeout_ms >= 5000 and ingest_statement_timeout_ms <= 300000),
  ingest_idle_in_transaction_ms integer not null default 60000
    check (ingest_idle_in_transaction_ms >= 5000 and ingest_idle_in_transaction_ms <= 300000),
  flipp_request_timeout_ms integer not null default 15000
    check (flipp_request_timeout_ms >= 1000 and flipp_request_timeout_ms <= 60000),
  chain_budget_ms integer not null default 180000
    check (chain_budget_ms >= 5000 and chain_budget_ms <= 900000),
  ingest_lock_wait_ms integer not null default 120000
    check (ingest_lock_wait_ms >= 1000 and ingest_lock_wait_ms <= 900000)
);

insert into runtime_timeout_settings (id)
values ('default')
on conflict (id) do nothing;
