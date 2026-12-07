import { supabase } from './client'
import type { PerformanceHistoryRow } from '@/lib/market-data'

export async function fetchPlayers() {
  const { data, error } = await supabase
    .from('players')
    .select('*')
    .order('price', { ascending: false })
  if (error) throw error
  return data
}

export async function fetchPortfolio(userId: string) {
  const { data, error } = await supabase
    .from('portfolios')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  if (!data) {
    const { data: created, error: createError } = await supabase
      .from('portfolios')
      .upsert({ user_id: userId, cash: 10000 }, { onConflict: 'user_id', ignoreDuplicates: true })
      .select()
      .maybeSingle()
    if (createError) throw createError
    if (created) return created
    const { data: existing, error: fetchError } = await supabase
      .from('portfolios')
      .select('*')
      .eq('user_id', userId)
      .single()
    if (fetchError) throw fetchError
    return existing
  }
  return data
}

export async function fetchHoldings(userId: string) {
  const { data, error } = await supabase
    .from('holdings')
    .select('*, players(name, price)')
    .eq('user_id', userId)
  if (error) throw error
  return data ?? []
}

export async function fetchTrades(userId: string) {
  const { data, error } = await supabase
    .from('trades')
    .select('*, players(name)')
    .eq('user_id', userId)
    .order('executed_at', { ascending: false })
  if (error) throw error
  return data ?? []
}

export async function fetchLeaderboard() {
  const { data, error } = await supabase.rpc('get_leaderboard')
  if (error) throw error
  return (data ?? []) as { rank: number; user_id: string; display_name: string | null; net_worth: number }[]
}

export async function fetchWeeklyLeaderboard() {
  const { data, error } = await supabase.rpc('get_weekly_leaderboard')
  if (error) throw error
  return (data ?? []) as { rank: number; user_id: string; display_name: string | null; best_day_pct: number; best_day_abs: number; recorded_on: string }[]
}

export type PriceTarget = { id: string; player_id: string; target_price: number; shares: number; created_at: string }

export async function fetchPriceTargets(userId: string): Promise<PriceTarget[]> {
  const { data, error } = await supabase
    .from('price_targets')
    .select('id, player_id, target_price, shares, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as PriceTarget[]
}

export async function createPriceTarget(userId: string, playerId: string, targetPrice: number, shares: number): Promise<void> {
  const { error } = await supabase
    .from('price_targets')
    .insert({ user_id: userId, player_id: playerId, target_price: targetPrice, shares })
  if (error) throw error
}

export async function deletePriceTarget(id: string): Promise<void> {
  const { error } = await supabase.from('price_targets').delete().eq('id', id)
  if (error) throw error
}

export async function fetchProfile(userId: string) {
  const { data, error } = await supabase
    .from('profiles')
    .select('display_name')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  return data as { display_name: string } | null
}

export async function upsertDisplayName(userId: string, displayName: string) {
  const { error } = await supabase
    .from('profiles')
    .upsert({ user_id: userId, display_name: displayName }, { onConflict: 'user_id' })
  if (error) throw error
}

export async function executeTrade(playerId: string, side: 'BUY' | 'SELL', shares: number, price: number, leverage = 1) {
  const { data, error } = await supabase.rpc('execute_trade', {
    p_player_id: playerId,
    p_side: side,
    p_shares: shares,
    p_price: price,
    p_leverage: leverage,
  })
  if (error) throw error
  return data
}

export async function fetchShortPositions(userId: string) {
  const { data, error } = await supabase
    .from('short_positions')
    .select('*, players(name)')
    .eq('user_id', userId)
    .order('opened_at', { ascending: false })
  if (error) throw error
  return data ?? []
}

export async function openShort(playerId: string, shares: number, price: number) {
  const { data, error } = await supabase.rpc('open_short', {
    p_player_id: playerId,
    p_shares: shares,
    p_price: price,
  })
  if (error) throw error
  return data as string
}

export async function coverShort(shortId: string, shares: number, price: number) {
  const { data, error } = await supabase.rpc('cover_short', {
    p_short_id: shortId,
    p_shares: shares,
    p_price: price,
  })
  if (error) throw error
  return data
}

export async function fetchPriceHistory(playerId: string, tf: string) {
  const daysAgo: Record<string, number> = { '7D': 7, '1M': 30, '3M': 90, '1Y': 365, 'ALL': 3650 }
  const days = daysAgo[tf] ?? 90
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  const { data, error } = await supabase
    .from('price_history')
    .select('price, recorded_at')
    .eq('player_id', playerId)
    .gte('recorded_at', since)
    .order('recorded_at', { ascending: true })
  if (error) throw error
  return (data ?? []) as { price: number; recorded_at: string }[]
}

export async function fetchNetWorthHistory(userId: string, limit = 30) {
  const { data, error } = await supabase
    .from('net_worth_history')
    .select('net_worth, recorded_at')
    .eq('user_id', userId)
    .order('recorded_at', { ascending: true })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as { net_worth: number; recorded_at: string }[]
}

const TIMEFRAME_LIMIT: Record<string, number> = {
  '7D': 7, '1M': 30, '3M': 90, '1Y': 365, 'ALL': 1000,
}

export function timeframeLimit(tf: string): number {
  return TIMEFRAME_LIMIT[tf] ?? 90
}

export async function fetchPlayerPerformanceHistory(playerId: string, limit = 30): Promise<PerformanceHistoryRow[]> {
  const { data, error } = await supabase.rpc('get_player_performance_history', {
    p_player_id: playerId,
    p_limit: limit,
  })
  if (error) throw error
  return (data ?? []) as PerformanceHistoryRow[]
}
