/**
 * GW14 backfill — fully FPL-driven.
 *
 * 1. Resets all player prices to FotMob market_value anchor (Dec 1 baseline)
 * 2. Clears price_history and player_performance_history
 * 3. Inserts one baseline price_history row per player at 2026-12-01T00:00:00Z
 * 4. Fetches GW14 fixtures from FPL, processes each finished fixture in kickoff order
 *    - One price_history + one player_performance_history row per player per fixture
 *    - recorded_at = kickoff date at 23:00 UTC
 *    - All stats (goals, assists, minutes, clean sheet, cards, saves, tackles, cbits) from FPL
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

const GW           = 14
const BASELINE_DATE = '2026-12-01T00:00:00.000Z'
const WEIGHT        = 1.2

function normaliseName(name) {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}
function nameWordsMatch(dbNorm, fplNorm) {
  const words = dbNorm.split(/\s+/).filter(w => w.length > 2)
  return words.length > 0 && words.every(w => fplNorm.includes(w))
}
const NAME_ALIASES = {
  'joao costinha': 'joao pedro loureiro da costa',
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

function fplPos(elementType) {
  if (elementType === 1) return 'GK'
  if (elementType === 2) return 'DEF'
  if (elementType === 3) return 'MID'
  return 'FWD'
}

function dbPosBucket(pos) {
  if (!pos) return 'MID'
  const p = pos.toUpperCase()
  if (p === 'GK') return 'GK'
  if (['ST','CF','SS','FWD','RW','LW','LF','RF'].some(x => p.includes(x))) return 'FWD'
  if (['CB','RB','LB','RWB','LWB','DEF'].some(x => p.includes(x))) return 'DEF'
  return 'MID'
}

function computeDelta(pos, goals, assists, cleanSheet, goalsConceded, cbi, tackles, saves, yellows, reds, minutes, teamScore, oppScore, ownGoals, penMissed, penSaved, recoveries, xG, xA) {
  if (minutes === 0) return { delta: 0, rawPoints: 0 }
  const won  = teamScore > oppScore
  const drew = teamScore === oppScore
  const shortSub = minutes < 15
  const effectiveCleanSheet    = shortSub ? false : cleanSheet
  const effectiveGoalsConceded = shortSub ? 0 : goalsConceded
  const goalPts   = { GK: 7, DEF: 5, MID: 4, FWD: 3 }
  const assistPts = { GK: 2, DEF: 2, MID: 2, FWD: 2 }
  const csPts     = { GK: 4, DEF: 4, MID: 1, FWD: 0 }
  const winPts    = { GK: 0.5, DEF: 0.5, MID: 0.5, FWD: 0.5 }
  const lossPts   = { GK: -0.5, DEF: -0.5, MID: -0.5, FWD: -0.5 }
  const minFrac = minutes / 90
  let points = goals * goalPts[pos] + assists * assistPts[pos]
  points -= ownGoals * 6 + penMissed * 2
  if (pos === 'GK') points += penSaved * 5
  if (effectiveCleanSheet)    points += csPts[pos]
  if (won)                    points += winPts[pos]  * minFrac
  if (!won && !drew)          points += lossPts[pos] * minFrac
  points -= yellows * 1.0 + reds * 5
  if (minutes >= 88) points += 0.75

  let defScore = 0
  if (pos === 'GK')       { defScore += saves * 0.3; defScore -= effectiveGoalsConceded * 0.5 }
  else if (pos === 'DEF') { defScore += cbi * 0.2 + tackles * 0.2 + recoveries * 0.05; defScore -= effectiveGoalsConceded * 0.3 }
  else if (pos === 'MID') { defScore += cbi * 0.1 + tackles * 0.1 + recoveries * 0.05; defScore -= effectiveGoalsConceded / 6; defScore += (goals - xG) * 1.5; defScore += xA }
  else if (pos === 'FWD') { defScore += (goals - xG) * 1.5; defScore += xA }
  const mult = defScore >= 3 ? 1.3 : defScore >= 2 ? 1.15 : defScore >= 1 ? 1.1 : defScore >= 0.5 ? 1.05 : defScore >= 0 ? 1.0 : defScore >= -1 ? 0.95 : 0.9
  points *= mult

  const rawPoints = Math.round(points * 100) / 100
  const delta     = Math.max(-0.08, Math.min(0.08, points / 35))
  return { delta, rawPoints }
}

// --- Step 1: FPL bootstrap ---
console.log('Fetching FPL bootstrap...')
const bootstrapRes = await fetch('https://fantasy.premierleague.com/api/bootstrap-static/', { headers: { 'User-Agent': 'Mozilla/5.0' } })
const bootstrap    = await bootstrapRes.json()
const teamNameById = new Map(bootstrap.teams.map(t => [t.id, t.name]))
const fplByName    = new Map()
for (const el of bootstrap.elements) {
  fplByName.set(normaliseName(`${el.first_name} ${el.second_name}`), el)
}
console.log(`${bootstrap.elements.length} FPL players, ${bootstrap.teams.length} teams`)

// --- Step 2: GW14 fixtures ---
console.log(`\nFetching GW${GW} fixtures...`)
const fixturesRes = await fetch(`https://fantasy.premierleague.com/api/fixtures/?event=${GW}`, { headers: { 'User-Agent': 'Mozilla/5.0' } })
const fixtures    = await fixturesRes.json()
const finished    = fixtures.filter(f => f.finished).sort((a, b) => a.kickoff_time.localeCompare(b.kickoff_time))
console.log(`${finished.length} finished fixtures`)

// --- Step 3: Reset prices to FotMob anchor ---
console.log('\nResetting prices to FotMob Dec 1 baseline...')
const { data: players } = await sb.from('players').select('id, name, price, market_value, status, position')
let resetCount = 0
for (const p of players) {
  const mv = Number(p.market_value ?? 0)
  if (mv <= 0) continue
  const anchor = Math.round(mv / 1_000_000 * 100) / 100
  await sb.from('players').update({ price: anchor, price_change_24h: 0 }).eq('id', p.id)
  resetCount++
}
console.log(`Reset ${resetCount} players`)

// --- Step 4: Clear history ---
console.log('\nClearing history tables...')
await sb.from('price_history').delete().lt('recorded_at', '2099-01-01')
await sb.from('player_performance_history').delete().lt('recorded_at', '2099-01-01')
console.log('Cleared')

// --- Step 5: Baseline price_history rows ---
console.log('\nInserting Dec 1 baseline rows...')
const baselineRows = players
  .filter(p => Number(p.market_value ?? 0) > 0)
  .map(p => ({ player_id: p.id, price: Math.round(Number(p.market_value) / 1_000_000 * 100) / 100, recorded_at: BASELINE_DATE }))
for (let i = 0; i < baselineRows.length; i += 200) {
  await sb.from('price_history').insert(baselineRows.slice(i, i + 200))
}
console.log(`Inserted ${baselineRows.length} baseline rows`)

// --- Step 6: Process each fixture ---
const playerByName = new Map()
for (const p of players) playerByName.set(normaliseName(p.name), p)

const livePrice   = new Map()
for (const p of players) {
  const mv = Number(p.market_value ?? 0)
  livePrice.set(p.id, mv > 0 ? Math.round(mv / 1_000_000 * 100) / 100 : Number(p.price))
}

const historyCache = new Map()
const seenPlayerIds = new Set()
let totalUpdated = 0

console.log('\nProcessing fixtures...')

for (const fixture of finished) {
  const homeTeam   = teamNameById.get(fixture.team_h) ?? `Team ${fixture.team_h}`
  const awayTeam   = teamNameById.get(fixture.team_a) ?? `Team ${fixture.team_a}`
  const kickoffDate = fixture.kickoff_time.slice(0, 10)
  const recordedAt  = `${kickoffDate}T23:00:00.000Z`
  process.stdout.write(`  ${homeTeam} ${fixture.team_h_score}-${fixture.team_a_score} ${awayTeam} (${kickoffDate})... `)

  let matched = 0

  for (const fplEl of bootstrap.elements) {
    if (fplEl.team !== fixture.team_h && fplEl.team !== fixture.team_a) continue

    const fplFullName  = normaliseName(`${fplEl.first_name} ${fplEl.second_name}`)
    const fplFirstWord = fplEl.first_name ? normaliseName(fplEl.first_name).split(' ')[0] : ''
    let dbPlayer = playerByName.get(fplFullName)
      ?? (fplFirstWord ? playerByName.get(fplFirstWord) : undefined)
    if (!dbPlayer) {
      const aliasKey = Object.keys(NAME_ALIASES).find(k => NAME_ALIASES[k] === fplFullName)
      if (aliasKey) dbPlayer = playerByName.get(aliasKey)
    }
    if (!dbPlayer) {
      for (const [dbNorm, candidate] of playerByName) {
        if (nameWordsMatch(dbNorm, fplFullName)) { dbPlayer = candidate; break }
      }
    }
    if (!dbPlayer) continue

    // Fetch history if not cached
    if (!historyCache.has(fplEl.id)) {
      await sleep(60)
      try {
        const r = await fetch(`https://fantasy.premierleague.com/api/element-summary/${fplEl.id}/`, { headers: { 'User-Agent': 'Mozilla/5.0' } })
        const d = await r.json()
        historyCache.set(fplEl.id, d.history ?? [])
      } catch { historyCache.set(fplEl.id, []) }
    }

    const entry = historyCache.get(fplEl.id).find(h => h.fixture === fixture.id)
    if (!entry) continue

    seenPlayerIds.add(dbPlayer.id)

    const isHome    = fplEl.team === fixture.team_h
    const teamScore = isHome ? fixture.team_h_score : fixture.team_a_score
    const oppScore  = isHome ? fixture.team_a_score : fixture.team_h_score
    const opponent  = isHome ? awayTeam : homeTeam
    const won       = teamScore > oppScore
    const drew      = teamScore === oppScore
    const pos       = dbPosBucket(dbPlayer.position)
    const benched   = entry.minutes === 0 && entry.starts === 0

    if (benched) {
      const priceBefore = livePrice.get(dbPlayer.id) ?? Number(dbPlayer.price)
      const { error: pphErr } = await sb.from('player_performance_history').insert({
        player_id:             dbPlayer.id,
        recorded_at:           recordedAt,
        price_before:          priceBefore,
        price_after:           priceBefore,
        performance_delta_pct: 0,
        demand_delta_pct:      null,
        raw_points:            0,
        competition_weight:    WEIGHT,
        match_data: {
          fixture_id: fixture.id,
          opponent,
          result: `${teamScore}-${oppScore} ${won ? 'W' : drew ? 'D' : 'L'}`,
          benched: true,
          minutes: 0,
          goals: 0, assists: 0, own_goals: 0,
          penalties_missed: 0, penalties_saved: 0,
          clean_sheet: false, yellow_card: false, red_card: false,
          tackles: 0, saves: 0, goals_conceded: 0, cbits: 0,
          recoveries: 0, xG: 0, xA: 0,
        },
      })
      if (pphErr) console.error(`\n  bench row error ${dbPlayer.id}:`, pphErr.message)
      matched++
      totalUpdated++
      continue
    }

    const { delta, rawPoints } = computeDelta(
      pos, entry.goals_scored, entry.assists,
      entry.clean_sheets === 1, entry.goals_conceded,
      entry.clearances_blocks_interceptions, entry.tackles, entry.saves,
      entry.yellow_cards, entry.red_cards, entry.minutes,
      teamScore, oppScore,
      entry.own_goals, entry.penalties_missed, entry.penalties_saved,
      entry.recoveries, parseFloat(entry.expected_goals), parseFloat(entry.expected_assists)
    )

    const priceBefore = livePrice.get(dbPlayer.id) ?? Number(dbPlayer.price)
    const priceAfter  = Math.round(Math.max(priceBefore * (1 + delta), 0.01) * 100) / 100
    const priceDiff   = Math.round((priceAfter - priceBefore) * 100) / 100

    await sb.from('players').update({ price: priceAfter, price_change_24h: priceDiff, updated_at: recordedAt }).eq('id', dbPlayer.id)
    livePrice.set(dbPlayer.id, priceAfter)

    await sb.from('price_history').insert({ player_id: dbPlayer.id, price: priceAfter, recorded_at: recordedAt })

    const { error: pphErr } = await sb.from('player_performance_history').insert({
      player_id:             dbPlayer.id,
      recorded_at:           recordedAt,
      price_before:          priceBefore,
      price_after:           priceAfter,
      performance_delta_pct: delta,
      demand_delta_pct:      null,
      raw_points:            rawPoints,
      competition_weight:    WEIGHT,
      match_data: {
        fixture_id:      fixture.id,
        opponent,
        result:          `${teamScore}-${oppScore} ${won ? 'W' : drew ? 'D' : 'L'}`,
        goals:              entry.goals_scored,
        assists:            entry.assists,
        own_goals:          entry.own_goals,
        penalties_missed:   entry.penalties_missed,
        penalties_saved:    entry.penalties_saved,
        minutes:            entry.minutes,
        clean_sheet:        entry.clean_sheets === 1,
        yellow_card:        entry.yellow_cards > 0,
        red_card:           entry.red_cards > 0,
        tackles:            entry.tackles,
        saves:              entry.saves,
        goals_conceded:     entry.goals_conceded,
        cbits:              entry.clearances_blocks_interceptions,
        recoveries:         entry.recoveries,
        xG:                 parseFloat(entry.expected_goals),
        xA:                 parseFloat(entry.expected_assists),
      },
    })
    if (pphErr) console.error(`\n  pph error ${dbPlayer.id}:`, pphErr.message)

    matched++
    totalUpdated++
  }

  console.log(`${matched} players`)
}

// --- Step 7: Clear stale injuries ---
const toActivate = Array.from(seenPlayerIds).filter(id => {
  const p = players.find(pl => pl.id === id)
  return p && p.status !== 'active'
})
if (toActivate.length > 0) {
  await sb.from('players').update({ status: 'active' }).in('id', toActivate)
  console.log(`\nStatus cleared: ${toActivate.length} players`)
}

// --- Verify ---
const { count: phCount }  = await sb.from('price_history').select('*', { count: 'exact', head: true })
const { count: pphCount } = await sb.from('player_performance_history').select('*', { count: 'exact', head: true })
console.log(`\nDone. ${totalUpdated} player-fixture rows written`)
console.log(`price_history: ${phCount} rows | player_performance_history: ${pphCount} rows`)
