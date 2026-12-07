/**
 * One-time fix script:
 * 1. Grant INSERT/SELECT on player_performance_history to service_role
 * 2. Reset all player prices to market_value anchors (undoing the broken backfill)
 * 3. Clear price_history (all rows were from the broken run)
 * 4. Clear player_performance_history
 * 5. Re-run GW13+GW14 backfill with capped deltas
 * 6. Insert a baseline price_history row (pre-backfill price) for each player so charts have 2 points
 */

import { readFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { createClient } from '@supabase/supabase-js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const envPath = resolve(__dirname, '../.env.local')
const env = {}
try {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) env[m[1].trim()] = m[2].trim()
  }
} catch {}

const SUPABASE_URL = env['NEXT_PUBLIC_SUPABASE_URL'] ?? process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY  = env['SUPABASE_SERVICE_ROLE_KEY'] ?? process.env.SUPABASE_SERVICE_ROLE_KEY
if (!SUPABASE_URL || !SERVICE_KEY) throw new Error('Missing Supabase credentials')

const sb = createClient(SUPABASE_URL, SERVICE_KEY)

const LEAGUES = [
  { slug: 'eng.1',          weight: 1.2, id: 'PL',  useFpl: true  },
  { slug: 'uefa.champions', weight: 1.5, id: 'UCL', useFpl: false },
  { slug: 'eng.league_cup', weight: 0.8, id: 'EFL', useFpl: false },
  { slug: 'eng.fa_cup',     weight: 0.8, id: 'FAC', useFpl: false },
]

const DATES = [
  '20261127', '20261128', '20261129', '20261130',
  '20261201', '20261202', '20261203', '20261204', '20261205', '20261206',
]

function normaliseName(name) {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

function positionBucket(abbr) {
  const p = (abbr ?? '').toUpperCase()
  if (p === 'G' || p === 'GK') return 'GK'
  if (p === 'D') return 'DEF'
  if (p === 'M') return 'MID'
  if (p === 'F') return 'FWD'
  return 'MID'
}
function fplElementTypeToPos(t) {
  if (t === 1) return 'GK'; if (t === 2) return 'DEF'; if (t === 3) return 'MID'; return 'FWD'
}
function espnProxyMultiplier(goals, assists, sot) {
  const c = goals + assists + sot * 0.3
  if (c >= 3) return 1.3; if (c >= 1.5) return 1.1; if (c >= 0.3) return 1.0; return 0.9
}
function fplMultiplier(pos, goals, assists, cleanSheet, goalsConceded, cbi, tackles, saves, yellows, reds) {
  let score = goals * 3 + assists * 1.5
  if (pos === 'GK') { if (cleanSheet) score += 4; score -= goalsConceded * 0.5; score += saves * 0.3 }
  else if (pos === 'DEF') { if (cleanSheet) score += 3; score -= goalsConceded * 0.3; score += cbi * 0.2 + tackles * 0.2 }
  else if (pos === 'MID') { if (cleanSheet) score += 1; score += cbi * 0.1 + tackles * 0.1 }
  score -= yellows + reds * 3
  if (score >= 4) return 1.3; if (score >= 2) return 1.1; if (score >= 0.5) return 1.0; return 0.9
}
function computeDelta(espnStats, posAbbr, starter, subbedOut, subbedIn, subbedOutMin, subbedInMin, teamScore, oppScore, weight, fplStats) {
  const pos     = fplStats ? fplElementTypeToPos(fplStats.elementType) : positionBucket(posAbbr)
  const goals   = espnStats.totalGoals, assists = espnStats.goalAssists
  const yellows = espnStats.yellowCards, reds = espnStats.redCards
  let minutes
  if (!starter && !subbedIn) minutes = 0
  else if (starter && !subbedOut) minutes = 90
  else if (starter && subbedOut) minutes = subbedOutMin > 0 ? subbedOutMin : 60
  else minutes = subbedOutMin > 0 ? subbedOutMin - subbedInMin : 90 - subbedInMin
  if (minutes === 0) return { delta: 0, rawPoints: 0 }
  const won = teamScore > oppScore, drew = teamScore === oppScore, cleanSheet = oppScore === 0
  const goalPts = { GK: 8, DEF: 6, MID: 4, FWD: 5 }
  const assistPts = { GK: 3, DEF: 3, MID: 3, FWD: 3 }
  const csPts = { GK: 4, DEF: 3, MID: 1, FWD: 0 }
  const winPts = { GK: 2, DEF: 2, MID: 1, FWD: 1 }
  const lossPts = { GK: -2, DEF: -2, MID: -1, FWD: -1 }
  let points = goals * goalPts[pos] + assists * assistPts[pos] - yellows * 1.5 - reds * 5
  if (cleanSheet) points += csPts[pos]
  if (won) points += winPts[pos]
  if (!won && !drew) points += lossPts[pos]
  if (minutes >= 88) points += 0.5
  else if (minutes < 60) points -= 0.5
  const mult = fplStats
    ? fplMultiplier(pos, goals, assists, cleanSheet, fplStats.goalsConceded, fplStats.clearancesBlocksInterceptions, fplStats.tackles, fplStats.saves, yellows, reds)
    : espnProxyMultiplier(goals, assists, espnStats.shotsOnTarget)
  points *= mult
  const rawPoints = Math.round(points * 100) / 100
  // Cap per-match price delta at ±5%
  const rawDelta = (points / 10) * weight
  return { delta: Math.max(-0.05, Math.min(0.05, rawDelta)), rawPoints }
}

// --- Step 1: Fix permissions ---
// Permissions must be granted manually in Supabase SQL Editor:
// GRANT SELECT, INSERT, DELETE ON public.player_performance_history TO service_role;
console.log('Step 1: Skipping permission grant (run SQL manually in Supabase dashboard)')

// --- Step 2: Reset prices to market_value ---
console.log('\nStep 2: Resetting prices to market_value anchors...')
const { data: players, error: playersError } = await sb.from('players').select('id, name, price, market_value, status')
if (playersError) throw playersError
console.log(`${players.length} players loaded`)

let resetCount = 0
for (const p of players) {
  const mv = Number(p.market_value ?? 0)
  if (mv <= 0) continue
  const anchor = Math.round(mv / 1_000_000 * 100) / 100
  await sb.from('players').update({ price: anchor, price_change_24h: 0 }).eq('id', p.id)
  resetCount++
}
console.log(`Reset ${resetCount} player prices to market_value anchors`)

// Reload players with reset prices
const { data: resetPlayers } = await sb.from('players').select('id, name, price, status')
const playerByName = new Map()
for (const p of resetPlayers) playerByName.set(normaliseName(p.name), p)

// --- Step 3: Clear price_history ---
console.log('\nStep 3: Clearing price_history...')
const { error: phDeleteError } = await sb.from('price_history').delete().neq('id', '00000000-0000-0000-0000-000000000000')
console.log('price_history cleared:', phDeleteError?.message ?? 'ok')

// --- Step 4: Clear player_performance_history ---
console.log('\nStep 4: Clearing player_performance_history...')
const { error: pphDeleteError } = await sb.from('player_performance_history').delete().lt('recorded_at', '2099-01-01')
console.log('player_performance_history cleared:', pphDeleteError?.message ?? 'ok')

// --- Step 5: FPL bootstrap ---
console.log('\nStep 5: Fetching FPL bootstrap...')
const fplRes = await fetch('https://fantasy.premierleague.com/api/bootstrap-static/', { headers: { 'User-Agent': 'Mozilla/5.0' } })
const fplData = await fplRes.json()
const fplByName = new Map()
for (const el of fplData.elements) {
  fplByName.set(normaliseName(`${el.first_name} ${el.second_name}`), { id: el.id, elementType: el.element_type })
}
console.log(`FPL: ${fplByName.size} players`)

const sampleEntry = fplByName.values().next().value
const sampleHistRes = await fetch(`https://fantasy.premierleague.com/api/element-summary/${sampleEntry.id}/`, { headers: { 'User-Agent': 'Mozilla/5.0' } })
const sampleHist = await sampleHistRes.json()
const currentFplRound = sampleHist.history.length > 0 ? sampleHist.history[sampleHist.history.length - 1].round : null
console.log(`Current FPL round: ${currentFplRound}`)
const fplHistoryCache = new Map()
fplHistoryCache.set(sampleEntry.id, sampleHist.history)

async function fetchFplGwStats(fplId, round) {
  if (!fplHistoryCache.has(fplId)) {
    await sleep(50)
    try {
      const r = await fetch(`https://fantasy.premierleague.com/api/element-summary/${fplId}/`, { headers: { 'User-Agent': 'Mozilla/5.0' } })
      if (!r.ok) return null
      const d = await r.json()
      fplHistoryCache.set(fplId, d.history)
    } catch { return null }
  }
  const history = fplHistoryCache.get(fplId)
  const gw = history.find(h => h.round === round)
  if (!gw) return null
  return { elementType: 0, round, clearancesBlocksInterceptions: gw.clearances_blocks_interceptions, tackles: gw.tackles, saves: gw.saves, goalsConceded: gw.goals_conceded }
}

// --- Step 6: Re-run backfill with capped deltas ---
console.log('\nStep 6: Running corrected GW backfill...')
const playerAccum = new Map()
const seenPlayerIds = new Set()

for (const dateStr of DATES) {
  process.stdout.write(`  ${dateStr}... `)
  for (const league of LEAGUES) {
    const sbRes = await fetch(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.slug}/scoreboard?dates=${dateStr}`,
      { headers: { 'Accept-Encoding': 'gzip' } }
    )
    if (!sbRes.ok) continue
    const scoreboard = await sbRes.json()
    const events = (scoreboard.events ?? []).filter(e => e.status.type.completed)
    if (events.length === 0) continue

    for (const event of events) {
      await sleep(100)
      const sumRes = await fetch(
        `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.slug}/summary?event=${event.id}`,
        { headers: { 'Accept-Encoding': 'gzip' } }
      )
      if (!sumRes.ok) continue
      const summary = await sumRes.json()
      const competitors = summary.header?.competitions?.[0]?.competitors ?? []
      const homeTeam = competitors.find(c => c.homeAway === 'home')
      const awayTeam = competitors.find(c => c.homeAway === 'away')
      const homeScore = parseInt(homeTeam?.score ?? '0', 10)
      const awayScore = parseInt(awayTeam?.score ?? '0', 10)
      const homeTeamName = homeTeam?.team?.displayName ?? ''
      const awayTeamName = awayTeam?.team?.displayName ?? ''

      const subOutMinute = new Map(), subInMinute = new Map()
      for (const ke of summary.keyEvents ?? []) {
        if (ke.type?.type !== 'substitution') continue
        const minute = parseInt((ke.clock?.displayValue ?? '0').replace("'", ''), 10) || 0
        const parts = ke.participants ?? []
        if (parts[0]) subInMinute.set(parts[0].athlete.id, minute)
        if (parts[1]) subOutMinute.set(parts[1].athlete.id, minute)
      }

      for (const teamRoster of summary.rosters ?? []) {
        const isHome = teamRoster.homeAway === 'home'
        const teamScore = isHome ? homeScore : awayScore
        const oppScore  = isHome ? awayScore : homeScore
        const opponent  = isHome ? awayTeamName : homeTeamName

        for (const rp of teamRoster.roster ?? []) {
          if (!rp.starter && !rp.subbedIn) continue
          const dbPlayer = playerByName.get(normaliseName(rp.athlete.fullName))
          if (!dbPlayer) continue
          seenPlayerIds.add(dbPlayer.id)

          const statMap = {}
          for (const s of rp.stats ?? []) statMap[s.name] = s.value
          const espnStats = { totalGoals: statMap['totalGoals'] ?? 0, goalAssists: statMap['goalAssists'] ?? 0, yellowCards: statMap['yellowCards'] ?? 0, redCards: statMap['redCards'] ?? 0, shotsOnTarget: statMap['shotsOnTarget'] ?? 0 }
          const athleteId = rp.athlete.id
          const subbedOutMin = subOutMinute.get(athleteId) ?? 0
          const subbedInMin  = subInMinute.get(athleteId)  ?? 0

          let fplStats
          if (league.useFpl && currentFplRound !== null) {
            const fplEntry = fplByName.get(normaliseName(rp.athlete.fullName))
            if (fplEntry) {
              const gwStats = await fetchFplGwStats(fplEntry.id, currentFplRound)
              if (gwStats) fplStats = { ...gwStats, elementType: fplEntry.elementType }
            }
          }

          const { delta, rawPoints } = computeDelta(espnStats, rp.position?.abbreviation, rp.starter, rp.subbedOut, rp.subbedIn, subbedOutMin, subbedInMin, teamScore, oppScore, league.weight, fplStats)
          const won = teamScore > oppScore, drew = teamScore === oppScore
          const resultStr = `${teamScore}-${oppScore} ${won ? 'W' : drew ? 'D' : 'L'}`
          const minutes = (() => {
            if (!rp.starter && !rp.subbedIn) return 0
            if (rp.starter && !rp.subbedOut) return 90
            if (rp.starter) return subbedOutMin || 60
            return subbedOutMin > 0 ? subbedOutMin - subbedInMin : 90 - subbedInMin
          })()

          if (!playerAccum.has(dbPlayer.id)) playerAccum.set(dbPlayer.id, { totalDelta: 0, bestWeight: -1, bestEntry: null })
          const accum = playerAccum.get(dbPlayer.id)
          accum.totalDelta += delta
          if (league.weight >= accum.bestWeight) {
            accum.bestWeight = league.weight
            accum.bestEntry = {
              opponent, resultStr, goals: espnStats.totalGoals, assists: espnStats.goalAssists,
              minutes, cleanSheet: oppScore === 0, yellowCard: espnStats.yellowCards > 0, redCard: espnStats.redCards > 0,
              shotsOnTarget: espnStats.shotsOnTarget,
              tackles: fplStats?.tackles ?? 0, saves: fplStats?.saves ?? 0,
              goalsConceded: fplStats?.goalsConceded ?? 0, cbits: fplStats?.clearancesBlocksInterceptions ?? 0,
              rawPoints, competitionWeight: league.weight, date: dateStr,
            }
          }
        }
      }
    }
  }
  console.log('done')
}

// --- Apply price updates ---
console.log(`\nApplying price updates for ${playerAccum.size} players...`)
let updated = 0, errors = 0
const baselineTime = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

for (const [dbId, accum] of playerAccum) {
  const dbPlayer = resetPlayers.find(p => p.id === dbId)
  if (!dbPlayer) continue

  const previousPrice = Number(dbPlayer.price)
  const newPrice      = Math.max(previousPrice * (1 + accum.totalDelta), 0.01)
  const roundedPrice  = Math.round(newPrice * 100) / 100
  const priceDiff     = Math.round((roundedPrice - previousPrice) * 100) / 100

  const { error: updateError } = await sb.from('players').update({
    price: roundedPrice, price_change_24h: priceDiff, updated_at: new Date().toISOString()
  }).eq('id', dbId)
  if (updateError) { errors++; continue }

  // Baseline price_history row (yesterday = before backfill)
  await sb.from('price_history').insert({ player_id: dbId, price: previousPrice, recorded_at: baselineTime })
  // Current price row
  await sb.from('price_history').insert({ player_id: dbId, price: roundedPrice })

  // Performance history
  if (accum.bestEntry) {
    const e = accum.bestEntry
    const { error: pphError } = await sb.from('player_performance_history').insert({
      player_id: dbId, price_before: previousPrice, price_after: roundedPrice,
      performance_delta_pct: accum.totalDelta, demand_delta_pct: null,
      raw_points: e.rawPoints, competition_weight: e.competitionWeight,
      match_data: {
        opponent: e.opponent, result: e.resultStr, goals: e.goals, assists: e.assists,
        minutes: e.minutes, clean_sheet: e.cleanSheet, yellow_card: e.yellowCard, red_card: e.redCard,
        shots_on_target: e.shotsOnTarget, tackles: e.tackles, saves: e.saves,
        goals_conceded: e.goalsConceded, cbits: e.cbits,
      }
    })
    if (pphError) console.error(`  perf history error ${dbId}:`, pphError.message)
  }
  updated++
}
console.log(`Price updates: ${updated} updated, ${errors} errors`)

// --- Clear stale injury status ---
const idsToActivate = Array.from(seenPlayerIds).filter(id => {
  const p = resetPlayers.find(pl => pl.id === id)
  return p && p.status !== 'active'
})
if (idsToActivate.length > 0) {
  await sb.from('players').update({ status: 'active' }).in('id', idsToActivate)
  console.log(`Status cleared: ${idsToActivate.length} players set to active`)
}

// --- Verify perf history ---
const { count: pphCount } = await sb.from('player_performance_history').select('*', { count: 'exact', head: true })
console.log(`\nplayer_performance_history rows: ${pphCount ?? 'permission denied — run SQL grant manually'}`)

console.log('\nDone.')
