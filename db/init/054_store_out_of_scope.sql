-- Hide a store that is outside every active ZIP and still useful later
-- (a locator or adapter id). Jobs never fetch, price, count, or show a
-- hidden row. When that store's ZIP becomes active, the shared scope rule
-- clears this stamp and the row is used again.
-- Rollback: alter table stores drop column if exists out_of_scope_at;

alter table stores
  add column if not exists out_of_scope_at timestamptz;

create index if not exists idx_stores_out_of_scope_at
  on stores (out_of_scope_at)
  where out_of_scope_at is not null;
