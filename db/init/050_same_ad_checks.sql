-- Same-ad check results. One row per ZIP or store, chain, and ad week.
-- The check does not write price_observations. Apply with ingest db:migrate.

alter table ingest_jobs drop constraint if exists ingest_jobs_kind_check;

alter table ingest_jobs
  add constraint ingest_jobs_kind_check
  check (
    kind in (
      'map-catalog',
      'weekly-ad',
      'snap-ensure',
      'provider-sync',
      'themealdb-from-sales',
      'ranked-price-freshness',
      'same-ad-check'
    )
  );

create table if not exists same_ad_checks (
  id text primary key,
  ad_week date not null,
  chain_id text not null,
  zip_code text not null default '',
  store_id text not null default '',
  mode text not null
    check (mode in ('flipp_regional', 'store_page', 'store_promotions')),
  flyer_key text,
  valid_from text,
  valid_through text,
  match_vs_anchor text not null
    check (match_vs_anchor in ('same', 'different', 'missing', 'unconfirmed')),
  overlap_percent numeric(5, 2),
  group_key text,
  detail text,
  has_flyer boolean not null default false,
  checked_at timestamptz not null default now(),
  unique (ad_week, chain_id, zip_code, store_id)
);

create index if not exists same_ad_checks_week
  on same_ad_checks (ad_week, chain_id);

create table if not exists same_ad_runs (
  id text primary key,
  ad_week date not null,
  request_count integer not null,
  duration_ms integer not null,
  stopped_status integer,
  summary text,
  parked_flyer_line text,
  checked_at timestamptz not null default now()
);

-- Rollback: drop table same_ad_runs; drop table same_ad_checks;
-- and restore ingest_jobs_kind_check without 'same-ad-check'.
