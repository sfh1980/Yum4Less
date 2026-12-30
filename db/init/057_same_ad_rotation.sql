-- Same-ad rotation and Publix page retries.
-- The per-run sample cap, the retry count, and the retry time budget live here.
-- N changeovers is ceil(in-scope stores / sample_per_run), computed at check time.
-- The check reads these columns. It does not write price_observations.
-- Rollback: alter table same_ad_settings
--   drop column if exists sample_per_run,
--   drop column if exists page_retry_limit,
--   drop column if exists page_retry_budget_ms;

alter table same_ad_settings
  add column if not exists sample_per_run integer not null default 3
    check (sample_per_run >= 1 and sample_per_run <= 20);

alter table same_ad_settings
  add column if not exists page_retry_limit integer not null default 2
    check (page_retry_limit >= 0 and page_retry_limit <= 5);

alter table same_ad_settings
  add column if not exists page_retry_budget_ms integer not null default 45000
    check (page_retry_budget_ms >= 1000 and page_retry_budget_ms <= 180000);
