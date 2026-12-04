-- Park Walmart as map context. Flipp has no Walmart flyer for the markets we
-- check, and walmart.com blocks automated access. Weekly-ad ingest stays
-- eligible and fail-soft so the night still asks Flipp. Re-promote with a new
-- migration when Flipp carries Walmart again.
-- sale_discovery_strategy stays 'hybrid'. 'flipp' would add this row to the
-- sale-feed dinner path even while shopper_ranked is false.
-- TrueNAS volumes that already applied 028 need this update; Watchtower does not migrate.

update chain_registry
set
  rollout_stage = 'map_context',
  shopper_ranked = false,
  settings_selectable = false,
  promotion_blocked = true,
  weekly_ad_eligible = true,
  sale_discovery_strategy = 'hybrid',
  notes = 'Parked 2026-12-03. Map planning pins only. Flipp has no Walmart flyer for 23005 and walmart.com blocks automated access. Nightly ingest still checks Flipp and does not fail the night. Re-promote with a new migration when Flipp carries Walmart again.'
where chain_id = 'walmart';
