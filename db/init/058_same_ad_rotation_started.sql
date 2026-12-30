-- Same-ad rotation start date.
-- History from before rotation shipped must not mark every store overdue.
-- The first check after this migration writes rotation_started_on.
-- Rollback: alter table same_ad_settings drop column if exists rotation_started_on;

alter table same_ad_settings
  add column if not exists rotation_started_on date;
