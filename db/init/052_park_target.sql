-- Park Target as map context. The public locator could not resolve any
-- admitted store, including from that store's own ZIP. Weekly-ad ingest stays
-- eligible so the same-ad check still runs. The night does not price a parked
-- chain. Re-promote with a new migration when a free source resolves stores.
-- sale_discovery_strategy stays retailer_json so the same-ad check remains
-- store promotions. 'flipp' would add this row to the sale-feed dinner path.

update chain_registry
set
  rollout_stage = 'map_context',
  shopper_ranked = false,
  settings_selectable = false,
  promotion_blocked = true,
  weekly_ad_eligible = true,
  notes = 'Parked 2026-12-15. Same-ad check: public Target locator could not resolve any of 6 admitted stores, even from each store''s own ZIP. Re-promote with a migration when a free source works.'
where chain_id = 'target';
