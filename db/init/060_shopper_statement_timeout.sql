-- Raise the shopper statement timeout after measuring the full search/rank load.
-- Fresh installs still create 059 first; this updates the live default row.
-- Rollback: update runtime_timeout_settings set shopper_statement_timeout_ms = 5000 where id = 'default';

alter table runtime_timeout_settings
  drop constraint if exists runtime_timeout_settings_shopper_statement_timeout_ms_check;

alter table runtime_timeout_settings
  alter column shopper_statement_timeout_ms set default 12000;

alter table runtime_timeout_settings
  add constraint runtime_timeout_settings_shopper_statement_timeout_ms_check
  check (shopper_statement_timeout_ms >= 1000 and shopper_statement_timeout_ms <= 30000);

update runtime_timeout_settings
set shopper_statement_timeout_ms = 12000
where id = 'default'
  and shopper_statement_timeout_ms < 12000;
