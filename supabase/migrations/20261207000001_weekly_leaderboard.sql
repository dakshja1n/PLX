-- Weekly leaderboard: best single-day net worth gain (%) this calendar week per user
create or replace function get_weekly_leaderboard()
returns table (
  rank        bigint,
  user_id     uuid,
  display_name text,
  best_day_pct numeric,
  best_day_abs numeric,
  recorded_on  date
)
language sql
security definer
as $$
  with week_start as (
    select date_trunc('week', now() at time zone 'utc') as ws
  ),
  -- All net worth snapshots this week
  this_week as (
    select
      nwh.user_id,
      nwh.net_worth,
      nwh.recorded_at::date as snap_date,
      lag(nwh.net_worth) over (partition by nwh.user_id order by nwh.recorded_at) as prev_net_worth
    from net_worth_history nwh, week_start
    where nwh.recorded_at >= week_start.ws
  ),
  -- Best single-day % gain per user this week (need prev_net_worth > 0)
  best_days as (
    select
      user_id,
      max((net_worth - prev_net_worth) / prev_net_worth * 100) as best_day_pct
    from this_week
    where prev_net_worth > 0
    group by user_id
  ),
  -- Resolve the actual row for that best day
  best_rows as (
    select distinct on (tw.user_id)
      tw.user_id,
      tw.snap_date,
      tw.net_worth - tw.prev_net_worth as best_day_abs,
      (tw.net_worth - tw.prev_net_worth) / tw.prev_net_worth * 100 as best_day_pct
    from this_week tw
    join best_days bd on bd.user_id = tw.user_id
    where tw.prev_net_worth > 0
      and abs((tw.net_worth - tw.prev_net_worth) / tw.prev_net_worth * 100 - bd.best_day_pct) < 0.0001
    order by tw.user_id, tw.snap_date desc
  )
  select
    row_number() over (order by br.best_day_pct desc) as rank,
    br.user_id,
    p.display_name,
    round(br.best_day_pct::numeric, 2) as best_day_pct,
    round(br.best_day_abs::numeric, 2) as best_day_abs,
    br.snap_date as recorded_on
  from best_rows br
  left join profiles p on p.user_id = br.user_id
  order by br.best_day_pct desc;
$$;

grant execute on function get_weekly_leaderboard() to authenticated;
