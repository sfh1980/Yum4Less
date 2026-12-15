-- Same-ad content cutoff. Two ads are the same content when the share of
-- item names at the same price is at least this percent. 90 is the proposed
-- default from the first live check (Aldi flyer ids that differ by a week-ahead
-- listing, and the two Virginia Aldi flyer ids).
-- The check reads this row. It does not write price_observations.
-- Rollback: drop table if exists same_ad_settings;

create table if not exists same_ad_settings (
  id text primary key,
  overlap_same_percent numeric(5, 2) not null default 90
    check (overlap_same_percent >= 0 and overlap_same_percent <= 100)
);

insert into same_ad_settings (id, overlap_same_percent)
values ('default', 90)
on conflict (id) do nothing;
