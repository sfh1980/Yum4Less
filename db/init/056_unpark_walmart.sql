-- Re-enable Walmart. 048 parked it. Flipp carries a flyer for the active ZIPs.
-- Reverse the 048 flags. Keep sale_discovery_strategy hybrid so this row is
-- not copied onto the sale-feed dinner path.
-- Start fail-soft until three priced nights. Do not set owner_price_approved.
-- TrueNAS volumes that already applied 048 need this update; Watchtower does not migrate.

update chain_registry
set
  rollout_stage = 'ranked',
  shopper_ranked = true,
  settings_selectable = true,
  promotion_blocked = false,
  weekly_ad_eligible = true,
  sale_discovery_strategy = 'hybrid',
  price_graduated = false,
  priced_good_nights = 0,
  notes = 'Re-enabled 2026-12-26. Shopper-ranked when weekly-ad promotion gates pass. Flipp first. Fail-soft until three priced nights. A ZIP that is not owner_price_approved stays waiting.'
where chain_id = 'walmart';

insert into weekly_ad_group_graduation (chain, group_key, priced_good_nights, price_graduated)
values ('walmart', 'anchor', 0, false)
on conflict (chain, group_key) do update
set
  priced_good_nights = 0,
  price_graduated = false;
