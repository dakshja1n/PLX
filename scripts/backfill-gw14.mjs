/**
 * Proper GW14 backfill.
 *
 * 1. Resets all player prices to FotMob market_value anchor (baseline = Dec 1)
 * 2. Clears price_history and player_performance_history
 * 3. Inserts one baseline price_history row per player at 2026-12-01T00:00:00Z
 * 4. Processes each GW14 match date in order (Dec 1-6), building prices day by day
 *    - One price_history row per player per date they played
 *    - One player_performance_history row per player per date they played
 *    - recorded_at = match date at 23:00 UTC
 */

import { readFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { createClient } from '@supabase/supabase-js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const env = {}
try {
  for (const line of readFileSync(resolve(__dirname, '../.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) env[m[1].trim()] = m[2].trim()
  }
} catch {}

const SUPABASE_URL = env['NEXT_PUBLIC_SUPABASE_URL'] ?? process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY  = env['SUPABASE_SERVICE_ROLE_KEY'] ?? process.env.SUPABASE_SERVICE_ROLE_KEY
if (!SUPABASE_URL || !SERVICE_KEY) throw new Error('Missing Supabase credentials')

const sb = createClient(SUPABASE_URL, SERVICE_KEY)

// GW14 match dates
const GW14_DATES = ['20261201', '20261202', '20261203', '20261205', '20261206']
const BASELINE_DATE = '2026-12-01T00:00:00.000Z'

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
function computeDelta(espnStats, posAbbr, starter, subbedOut, subbedIn, subbedOutMin, subbedInMin, teamScore, oppScore, fplStats) {
  const pos     = fplStats ? fplElementTypeToPos(fplStats.elementType) : positionBucket(posAbbr)
  const goals   = espnStats.totalGoals, assists = espnStats.goalAssists
  const yellows = espnStats.yellowCards, reds = espnStats.redCards
  let minutes
  if (!starter && !subbedIn) minutes = 0
  else if (starter && !subbedOut) minutes = 90
  else if (starter && subbedOut) minutes = subbedOutMin > 0 ? subbedOutMin : 60
  else minutes = subbedOutMin > 0 ? subbedOutMin - subbedInMin : 90 - subbedInMin
  if (minutes === 0) return { delta: 0, rawPoints: 0, minutes: 0 }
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
  if (minutes >= 88) points += 0.5; else if (minutes < 60) points -= 0.5
  const mult = fplStats
    ? fplMultiplier(pos, goals, assists, cleanSheet, fplStats.goalsConceded, fplStats.clearancesBlocksInterceptions, fplStats.tackles, fplStats.saves, yellows, reds)
    : espnProxyMultiplier(goals, assists, espnStats.shotsOnTarget)
  points *= mult
  const rawPoints = Math.round(points * 100) / 100
  const delta = Math.max(-0.05, Math.min(0.05, (points / 10) * 1.2))
  return { delta, rawPoints, minutes }
}

// --- Step 1: Reset prices to FotMob anchor ---
console.log('Step 1: Resetting prices to FotMob market_value anchors (Dec 1 baseline)...')
const { data: players } = await sb.from('players').select('id, name, price, market_value, status')
let resetCount = 0
for (const p of players) {
  const mv = Number(p.market_value ?? 0)
  if (mv <= 0) continue
  const anchor = Math.round(mv / 1_000_000 * 100) / 100
  await sb.from('players').update({ price: anchor, price_change_24h: 0 }).eq('id', p.id)
  resetCount++
}
console.log(`Reset ${resetCount} player prices`)

// --- Step 2: Clear history tables ---
console.log('\nStep 2: Clearing history tables...')
await sb.from('price_history').delete().lt('recorded_at', '2099-01-01')
await sb.from('player_performance_history').delete().lt('recorded_at', '2099-01-01')
console.log('Cleared')

// --- Step 3: Insert baseline price_history rows at Dec 1 ---
console.log('\nStep 3: Inserting baseline price_history rows at Dec 1...')
const baselineRows = players
  .filter(p => Number(p.market_value ?? 0) > 0)
  .map(p => ({
    player_id:   p.id,
    price:       Math.round(Number(p.market_value) / 1_000_000 * 100) / 100,
    recorded_at: BASELINE_DATE,
  }))

// Insert in batches of 200
for (let i = 0; i < baselineRows.length; i += 200) {
  await sb.from('price_history').insert(baselineRows.slice(i, i + 200))
}
console.log(`Inserted ${baselineRows.length} baseline rows`)

// --- Step 4: FPL bootstrap ---
console.log('\nStep 4: Fetching FPL bootstrap...')
const fplRes = await fetch('https://fantasy.premierleague.com/api/bootstrap-static/', { headers: { 'User-Agent': 'Mozilla/5.0' } })
const fplData = await fplRes.json()
const fplByName = new Map()
for (const el of fplData.elements) {
  fplByName.set(normaliseName(`${el.first_name} ${el.second_name}`), { id: el.id, elementType: el.element_type })
}
console.log(`FPL: ${fplByName.size} players`)

// Get current FPL round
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
  const gw = fplHistoryCache.get(fplId)?.find(h => h.round === round)
  if (!gw) return null
  return { elementType: 0, round, clearancesBlocksInterceptions: gw.clearances_blocks_interceptions, tackles: gw.tackles, saves: gw.saves, goalsConceded: gw.goals_conceded }
}

// --- Step 5: Process each GW14 date ---
console.log('\nStep 5: Processing GW14 dates...')

// Live price map — starts at anchor, updates after each date
const livePrice = new Map()
for (const p of players) {
  const mv = Number(p.market_value ?? 0)
  livePrice.set(p.id, mv > 0 ? Math.round(mv / 1_000_000 * 100) / 100 : Number(p.price))
}

const playerByName = new Map()
for (const p of players) playerByName.set(normaliseName(p.name), p)

const seenPlayerIds = new Set()
let totalUpdated = 0

for (const dateStr of GW14_DATES) {
  process.stdout.write(`  ${dateStr}... `)
  const recordedAt = `${dateStr.slice(0,4)}-${dateStr.slice(4,6)}-${dateStr.slice(6,8)}T23:00:00.000Z`

  const sbRes = await fetch(
    `https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=${dateStr}`,
    { headers: { 'Accept-Encoding': 'gzip' } }
  )
  if (!sbRes.ok) { console.log('scoreboard fetch failed'); continue }
  const scoreboard = await sbRes.json()
  const events = (scoreboard.events ?? []).filter(e => e.status.type.completed)

  if (events.length === 0) { console.log('no completed fixtures'); continue }

  let dateUpdated = 0
  for (const event of events) {
    await sleep(100)
    const sumRes = await fetch(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=${event.id}`,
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
        if (currentFplRound !== null) {
          const fplEntry = fplByName.get(normaliseName(rp.athlete.fullName))
          if (fplEntry) {
            const gwStats = await fetchFplGwStats(fplEntry.id, currentFplRound)
            if (gwStats) fplStats = { ...gwStats, elementType: fplEntry.elementType }
          }
        }

        const { delta, rawPoints, minutes } = computeDelta(espnStats, rp.position?.abbreviation, rp.starter, rp.subbedOut, rp.subbedIn, subbedOutMin, subbedInMin, teamScore, oppScore, fplStats)
        const won = teamScore > oppScore, drew = teamScore === oppScore
        const priceBefore = livePrice.get(dbPlayer.id) ?? Number(dbPlayer.price)
        const priceAfter  = Math.round(Math.max(priceBefore * (1 + delta), 0.01) * 100) / 100
        const priceDiff   = Math.round((priceAfter - priceBefore) * 100) / 100

        await sb.from('players').update({ price: priceAfter, price_change_24h: priceDiff, updated_at: recordedAt }).eq('id', dbPlayer.id)
        livePrice.set(dbPlayer.id, priceAfter)

        await sb.from('price_history').insert({ player_id: dbPlayer.id, price: priceAfter, recorded_at: recordedAt })

        const { error: pphErr } = await sb.from('player_performance_history').insert({
          player_id: dbPlayer.id, recorded_at: recordedAt,
          price_before: priceBefore, price_after: priceAfter,
          performance_delta_pct: delta, demand_delta_pct: null,
          raw_points: rawPoints, competition_weight: 1.2,
          match_data: {
            opponent, result: `${teamScore}-${oppScore} ${won ? 'W' : drew ? 'D' : 'L'}`,
            goals: espnStats.totalGoals, assists: espnStats.goalAssists,
            minutes, clean_sheet: oppScore === 0,
            yellow_card: espnStats.yellowCards > 0, red_card: espnStats.redCards > 0,
            shots_on_target: espnStats.shotsOnTarget,
            tackles: fplStats?.tackles ?? 0, saves: fplStats?.saves ?? 0,
            goals_conceded: fplStats?.goalsConceded ?? 0,
            cbits: fplStats?.clearancesBlocksInterceptions ?? 0,
          },
        })
        if (pphErr) console.error(`pph error ${dbPlayer.id}:`, pphErr.message)
        dateUpdated++
        totalUpdated++
      }
    }
  }
  console.log(`${dateUpdated} players updated`)
}

// --- Clear stale injuries ---
const toActivate = Array.from(seenPlayerIds).filter(id => {
  const p = players.find(pl => pl.id === id)
  return p && p.status !== 'active'
})
if (toActivate.length > 0) {
  await sb.from('players').update({ status: 'active' }).in('id', toActivate)
  console.log(`\nStatus cleared: ${toActivate.length} players`)
}

// --- Verify ---
const { count: phCount } = await sb.from('price_history').select('*', { count: 'exact', head: true })
const { count: pphCount } = await sb.from('player_performance_history').select('*', { count: 'exact', head: true })
console.log(`\nDone. ${totalUpdated} player-match rows written`)
console.log(`price_history: ${phCount} rows | player_performance_history: ${pphCount} rows`)
