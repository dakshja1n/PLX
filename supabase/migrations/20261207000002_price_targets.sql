-- Auto-sell price targets: execute a sell when player price reaches the target
create table if not exists price_targets (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  player_id    uuid not null references players(id) on delete cascade,
  target_price numeric(10, 2) not null check (target_price > 0),
  shares       int not null check (shares > 0),
  created_at   timestamptz not null default now()
);

alter table price_targets enable row level security;

create policy "Users manage own targets"
  on price_targets for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Service role needs full access for cron execution
grant all on price_targets to service_role;
