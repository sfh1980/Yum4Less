-- Price each verified ad group on its own.
-- Existing flyer hashes become the anchor group (the flyer ZIP already in use)
-- so the next night does not treat them as a new flyer.
-- owner_price_approved stays off. An owner sets it per ZIP; this migration does not.
-- Rollback: alter table active_markets drop column if exists owner_price_approved;
-- drop table if exists weekly_ad_group_runs;
-- drop table if exists weekly_ad_group_graduation;
-- drop table if exists weekly_ad_fetch_caps;
-- and restore weekly_ad_flyer_hashes primary key on chain only.

alter table active_markets
  add column if not exists owner_price_approved boolean not null default false;

create table if not exists weekly_ad_fetch_caps (
  id text primary key,
  max_new_groups_per_night integer not null default 1,
  max_fetches_per_chain_per_night integer not null default 10
);

insert into weekly_ad_fetch_caps (id)
values ('default')
on conflict (id) do nothing;

alter table weekly_ad_flyer_hashes
  add column if not exists group_key text not null default 'anchor';

alter table weekly_ad_flyer_hashes drop constraint if exists weekly_ad_flyer_hashes_pkey;

alter table weekly_ad_flyer_hashes
  add primary key (chain, group_key);

create table if not exists weekly_ad_group_graduation (
  chain text not null,
  group_key text not null,
  priced_good_nights integer not null default 0,
  price_graduated boolean not null default false,
  primary key (chain, group_key)
);

insert into weekly_ad_group_graduation (chain, group_key, priced_good_nights, price_graduated)
select chain_id, 'anchor', 3, true
from chain_registry
where shopper_ranked = true
on conflict (chain, group_key) do nothing;

create table if not exists weekly_ad_group_runs (
  run_date date not null,
  chain text not null,
  group_key text not null,
  anchor_label text,
  store_count integer not null default 0,
  priced_store_count integer not null default 0,
  status text not null,
  reason text,
  rows_written integer not null default 0,
  outside_state text,
  kind text,
  recorded_at timestamptz not null default now(),
  primary key (run_date, chain, group_key)
);
