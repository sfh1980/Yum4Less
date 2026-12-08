-- A shopper-ranked chain fails the night only after it has graduated:
-- three nights that priced at least one store. Existing priced chains start
-- graduated. A chain with no saved price, including Target on first nights,
-- stays a report line.
-- Rollback: alter table chain_registry drop column if exists price_graduated,
-- drop column if exists priced_good_nights;

alter table chain_registry
  add column if not exists priced_good_nights integer not null default 0,
  add column if not exists price_graduated boolean not null default false;

update chain_registry as registry
set
  price_graduated = true,
  priced_good_nights = 3
where registry.price_graduated = false
  and exists (
    select 1
    from price_observations as observation
    where observation.source_name = registry.chain_id || '-weekly-ad-scrape'
      or observation.source_name = registry.official_pricing_adapter
      or observation.source_name = registry.chain_id || '-official-api'
      or observation.source_name = registry.chain_id || '-online-api'
  );
