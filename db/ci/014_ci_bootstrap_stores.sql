-- CI / integration / e2e bootstrap store pins only (not applied on owner db:up).
-- Applied when YUM4LESS_CI_BOOTSTRAP_STORES=1 via scripts/ensure-test-db.mjs.
-- Owner and production catalogs come from ingest (map-catalog, sync:provider-prices, weekly-ad).
insert into stores (
  id,
  name,
  kind,
  city,
  state,
  latitude,
  longitude,
  source_name,
  source_store_id,
  last_verified_at,
  postal_code
)
values
  ('kroger-mechanicsville', 'Kroger', 'grocery', 'Mechanicsville', 'VA', 37.615460, -77.329390, 'yum4less-internal-catalog', 'kroger-mechanicsville', now(), '23111'),
  ('food-lion-mechanicsville', 'Food Lion', 'grocery', 'Mechanicsville', 'VA', 37.610174, -77.341778, 'yum4less-internal-catalog', 'food-lion-mechanicsville', now(), '23111'),
  ('publix-1626', 'Publix', 'grocery', 'Mechanicsville', 'VA', 37.610899, -77.335779, 'yum4less-internal-catalog', '1626', now(), '23111'),
  ('aldi-mechanicsville', 'Aldi', 'grocery', 'Mechanicsville', 'VA', 37.611004, -77.336853, 'yum4less-internal-catalog', 'aldi-mechanicsville', now(), '23111'),
  ('walmart-rocketts', 'Walmart Supercenter', 'big-box', 'Mechanicsville', 'VA', 37.613604, -77.355424, 'yum4less-internal-catalog', 'walmart-bell-creek', now(), '23111'),
  ('lidl-laburnum', 'Lidl', 'grocery', 'Richmond', 'VA', 37.542600, -77.358800, 'yum4less-internal-catalog', 'lidl-laburnum', now(), '23223'),
  ('trader-joes-short-pump', 'Trader Joe''s', 'specialty', 'Richmond', 'VA', 37.650600, -77.618000, 'yum4less-internal-catalog', 'trader-joes-short-pump', now(), '23233'),
  ('dollar-general-market-highland', 'Dollar General Market', 'dollar-market', 'Highland Springs', 'VA', 37.545800, -77.327800, 'yum4less-internal-catalog', 'dollar-general-market-highland', now(), '23075')
on conflict (id) do update set
  name = excluded.name,
  city = excluded.city,
  state = excluded.state,
  latitude = excluded.latitude,
  longitude = excluded.longitude,
  last_verified_at = excluded.last_verified_at,
  postal_code = excluded.postal_code;

insert into active_markets (zip_code, status, source, latitude, longitude)
values
  ('23111', 'active', 'bootstrap', 37.6085, -77.3739),
  ('23223', 'active', 'bootstrap', 37.5426, -77.3588),
  ('23233', 'active', 'bootstrap', 37.6506, -77.6180),
  ('23075', 'active', 'bootstrap', 37.5458, -77.3278)
on conflict (zip_code) do update set
  status = 'active',
  latitude = coalesce(active_markets.latitude, excluded.latitude),
  longitude = coalesce(active_markets.longitude, excluded.longitude);

-- Tests skip live Census ZCTA fetch. Map-catalog fill treats a missing outline
-- as a failed ZIP lookup, so CI/integration/e2e need a fixture polygon.
-- Keep a previously cached outline when one is already present.
insert into zip_geocode_cache (
  zip_code, latitude, longitude, city, state, provider, zcta_geojson, zcta_fetched_at
)
values
  (
    '23111', 37.6085, -77.3739, 'Mechanicsville', 'VA', 'seed',
    '{"type":"Polygon","coordinates":[[[-77.48,37.54],[-77.31,37.54],[-77.31,37.69],[-77.48,37.69],[-77.48,37.54]]]}'::jsonb,
    now()
  ),
  (
    '23223', 37.5426, -77.3588, 'Richmond', 'VA', 'seed',
    '{"type":"Polygon","coordinates":[[[-77.40,37.50],[-77.31,37.50],[-77.31,37.58],[-77.40,37.58],[-77.40,37.50]]]}'::jsonb,
    now()
  ),
  (
    '23233', 37.6506, -77.6180, 'Richmond', 'VA', 'seed',
    '{"type":"Polygon","coordinates":[[[-77.66,37.61],[-77.57,37.61],[-77.57,37.69],[-77.66,37.69],[-77.66,37.61]]]}'::jsonb,
    now()
  ),
  (
    '23075', 37.5458, -77.3278, 'Highland Springs', 'VA', 'seed',
    '{"type":"Polygon","coordinates":[[[-77.37,37.51],[-77.28,37.51],[-77.28,37.58],[-77.37,37.58],[-77.37,37.51]]]}'::jsonb,
    now()
  )
on conflict (zip_code) do update set
  zcta_geojson = coalesce(zip_geocode_cache.zcta_geojson, excluded.zcta_geojson),
  zcta_fetched_at = coalesce(zip_geocode_cache.zcta_fetched_at, excluded.zcta_fetched_at);
