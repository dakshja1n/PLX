/**
 * Core price-update logic shared between the CLI script and the Vercel cron route.
 * Fully FPL-driven: fixture discovery + per-player stats all from fantasy.premierleague.com.
 * One price_history + one player_performance_history row per player per fixture.
 */

import { createClient } from '@supabase/supabase-js'

const COMPETITION_WEIGHT = 1.2

type PosBucket = 'GK' | 'DEF' | 'MID' | 'FWD'

function fplElementTypeToPos(elementType: number): PosBucket {
  if (elementType === 1) return 'GK'
  if (elementType === 2) return 'DEF'
  if (elementType === 3) return 'MID'
  return 'FWD'
}

function dbPosBucket(pos: string): PosBucket {
  const p = pos.toUpperCase()
  if (p === 'GK') return 'GK'
  if (['ST','CF','SS','FWD','RW','LW','LF','RF'].some(x => p.includes(x))) return 'FWD'
  if (['CB','RB','LB','RWB','LWB','DEF'].some(x => p.includes(x))) return 'DEF'
  return 'MID'
}

function computePerformanceDelta(
  pos: PosBucket,
  goals: number,
  assists: number,
  cleanSheet: boolean,
  goalsConceded: number,
  cbi: number,
  tackles: number,
  saves: number,
  yellowCards: number,
  redCards: number,
  minutes: number,
  teamScore: number,
  oppScore: number,
  ownGoals: number,
  penaltiesMissed: number,
  penaltiesSaved: number,
  recoveries: number,
  xG: number,
  xA: number,
): { delta: number; rawPoints: number } {
  if (minutes === 0) return { delta: 0, rawPoints: 0 }

  const won  = teamScore > oppScore
  const drew = teamScore === oppScore

  // For very short appearances (<15 min), team-based defensive stats are unfair —
  // the player can't influence GC/CS for the 75+ mins they weren't on the pitch
  const shortSub = minutes < 15
  const effectiveCleanSheet  = shortSub ? false : cleanSheet
  const effectiveGoalsConceded = shortSub ? 0 : goalsConceded

  const goalPts:   Record<PosBucket, number> = { GK: 7, DEF: 5, MID: 4, FWD: 3 }
  const assistPts: Record<PosBucket, number> = { GK: 2, DEF: 2, MID: 2, FWD: 2 }
  const csPts:     Record<PosBucket, number> = { GK: 4, DEF: 4, MID: 1, FWD: 0 }
  const winPts:    Record<PosBucket, number> = { GK: 0.3, DEF: 0.3, MID: 0.3, FWD: 0.3 }
  const lossPts:   Record<PosBucket, number> = { GK: -0.3, DEF: -0.3, MID: -0.3, FWD: -0.3 }

  const minFrac = minutes / 90

  let points = 0
  points += goals        * goalPts[pos]
  points += assists      * assistPts[pos]
  points -= ownGoals     * 6
  points -= penaltiesMissed * 2
  if (pos === 'GK') points += penaltiesSaved * 5
  if (effectiveCleanSheet)    points += csPts[pos]
  if (won)                    points += winPts[pos]  * minFrac
  if (!won && !drew)          points += lossPts[pos] * minFrac
  points -= yellowCards  * 1.0
  points -= redCards     * 5
  if (minutes >= 88)     points += 0.75

  // Defensive multiplier score — only signals NOT already in base points
  let defScore = 0
  if (pos === 'GK') {
    defScore += saves * 0.3
    defScore -= effectiveGoalsConceded * 0.5
  } else if (pos === 'DEF') {
    defScore += cbi * 0.2 + tackles * 0.2 + recoveries * 0.05
    defScore -= effectiveGoalsConceded * 0.3
  } else if (pos === 'MID') {
    defScore += cbi * 0.1 + tackles * 0.1 + recoveries * 0.05
    defScore -= effectiveGoalsConceded / 6
    defScore += (goals - xG) * 1.5
    defScore += xA
  } else if (pos === 'FWD') {
    defScore += (goals - xG) * 1.5
    defScore += xA
  }

  const multiplier = defScore >= 3 ? 1.3 : defScore >= 2 ? 1.15 : defScore >= 1 ? 1.1 : defScore >= 0.5 ? 1.05 : defScore >= 0 ? 1.0 : defScore >= -1 ? 0.95 : 0.9
  points *= multiplier

  const rawPoints = Math.round(points * 100) / 100
  const delta     = Math.max(-0.12, Math.min(0.12, points / 35))
  return { delta, rawPoints }
}

function normaliseName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

// Players whose DB name can't be derived from their FPL legal name by word-subset matching.
// Key = normalised DB name, value = normalised FPL full name.
const NAME_ALIASES: Record<string, string> = {
  'joao costinha': 'joao pedro loureiro da costa',
}

// Returns true if every word (>2 chars) of the shorter name appears in the longer FPL full name.
// Handles FPL's habit of storing full legal names (e.g. "Bruno Borges Fernandes" vs DB "Bruno Fernandes").
function nameWordsMatch(dbNorm: string, fplNorm: string): boolean {
  const words = dbNorm.split(/\s+/).filter(w => w.length > 2)
  return words.length > 0 && words.every(w => fplNorm.includes(w))
}

export type UpdateResult = {
  updated: number
  errors: number
  fixturesProcessed: number
  skipped?: string
}

type FplFixture = {
  id: number
  event: number
  finished: boolean
  kickoff_time: string
  team_h: number
  team_a: number
  team_h_score: number
  team_a_score: number
}

type FplHistoryEntry = {
  fixture: number
  round: number
  was_home: boolean
  kickoff_time: string
  minutes: number
  goals_scored: number
  assists: number
  clean_sheets: number
  goals_conceded: number
  yellow_cards: number
  red_cards: number
  saves: number
  clearances_blocks_interceptions: number
  tackles: number
  starts: number
  own_goals: number
  penalties_missed: number
  penalties_saved: number
  recoveries: number
  expected_goals: string
  expected_assists: string
  total_points: number
  team_h_score: number
  team_a_score: number
}

type FplBootstrap = {
  elements: Array<{
    id: number
    first_name: string
    second_name: string
    element_type: number
    team: number
  }>
  teams: Array<{ id: number; name: string }>
}

// Cache scoped to a single runUpdate() call — cleared between cron runs
let fplHistoryCache: Map<number, FplHistoryEntry[]> | null = null

async function fetchFplHistory(fplId: number): Promise<FplHistoryEntry[]> {
  if (fplHistoryCache!.has(fplId)) return fplHistoryCache!.get(fplId)!
  try {
    const res = await fetch(`https://fantasy.premierleague.com/api/element-summary/${fplId}/`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    })
    if (!res.ok) return []
    const data = await res.json() as { history: FplHistoryEntry[] }
    fplHistoryCache!.set(fplId, data.history)
    return data.history
  } catch {
    return []
  }
}

const MIN_KICKOFF_DATE = '2026-12-01'  // PLX data collection start date

export async function runUpdate(options: {
  supabaseUrl?: string
  serviceRoleKey?: string
  targetRound?: number
  verbose?: boolean
}): Promise<UpdateResult> {
  const supabaseUrl    = options.supabaseUrl    ?? process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = options.serviceRoleKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceRoleKey) throw new Error('Missing Supabase credentials')

  const supabase = createClient(supabaseUrl, serviceRoleKey)
  const log      = options.verbose !== false

  fplHistoryCache = new Map()

  // --- FPL bootstrap ---
  if (log) console.log('Fetching FPL bootstrap...')
  const bootstrapRes = await fetch('https://fantasy.premierleague.com/api/bootstrap-static/', {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  })
  if (!bootstrapRes.ok) throw new Error('FPL bootstrap failed')
  const bootstrap = await bootstrapRes.json() as FplBootstrap

  const teamNameById = new Map(bootstrap.teams.map(t => [t.id, t.name]))
  const fplById      = new Map(bootstrap.elements.map(e => [e.id, e]))
  const fplByName    = new Map<string, typeof bootstrap.elements[0]>()
  for (const el of bootstrap.elements) {
    fplByName.set(normaliseName(`${el.first_name} ${el.second_name}`), el)
  }
  if (log) console.log(`FPL bootstrap: ${bootstrap.elements.length} players, ${bootstrap.teams.length} teams`)

  // --- Determine which GWs to process ---
  // Fetch all fixtures at once (no event filter) — use fixture-level finished flag, not the
  // event-level flag which FPL updates lazily and inconsistently.
  let finishedFixtures: FplFixture[]
  if (options.targetRound != null) {
    const res = await fetch(`https://fantasy.premierleague.com/api/fixtures/?event=${options.targetRound}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    })
    if (!res.ok) throw new Error('FPL fixtures fetch failed')
    const all = await res.json() as FplFixture[]
    finishedFixtures = all.filter(f => f.finished)
    console.log(`GW${options.targetRound} (targeted): ${all.length} fixtures total, ${finishedFixtures.length} finished`)
  } else {
    const res = await fetch('https://fantasy.premierleague.com/api/fixtures/', {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    })
    if (!res.ok) throw new Error('FPL fixtures fetch failed')
    const all = await res.json() as FplFixture[]
    finishedFixtures = all.filter(f => f.finished)
    // Determine GW range from fixture event numbers
    const gwNums = [...new Set(finishedFixtures.map(f => f.event))].sort((a, b) => a - b)
    console.log(`All fixtures: ${all.length} total, ${finishedFixtures.length} finished across GWs ${gwNums[0]}–${gwNums[gwNums.length - 1]}`)
  }

  // Drop fixtures before PLX data collection started (2026-12-01)
  if (options.targetRound == null) {
    const before = finishedFixtures.length
    finishedFixtures = finishedFixtures.filter(f => f.kickoff_time.slice(0, 10) >= MIN_KICKOFF_DATE)
    if (finishedFixtures.length < before) {
      console.log(`Filtered out ${before - finishedFixtures.length} fixtures before ${MIN_KICKOFF_DATE}`)
    }
  }

  if (finishedFixtures.length === 0) {
    return { updated: 0, errors: 0, fixturesProcessed: 0, skipped: 'No finished fixtures found' }
  }

  // Sort by kickoff time so price compounds in chronological order
  finishedFixtures.sort((a, b) => a.kickoff_time.localeCompare(b.kickoff_time))

  // --- Load PLX players ---
  const { data: players, error: playersError } = await supabase.from('players').select('id, name, price, status, market_value, position')
  if (playersError) throw playersError
  if (log) console.log(`${players.length} PLX players loaded`)

  // Reset price_change_24h to 0 for all players — will be set only for players who feature this GW
  await supabase.from('players').update({ price_change_24h: 0 }).neq('id', '00000000-0000-0000-0000-000000000000')

  const playerByName = new Map<string, typeof players[0]>()
  for (const p of players) playerByName.set(normaliseName(p.name), p)

  // Live price map — updated after each fixture write so multi-fixture days compound correctly
  const livePrice = new Map<string, number>()
  for (const p of players) livePrice.set(p.id, Number(p.price))

  // --- Bulk idempotency: fetch all already-processed fixture IDs in one query ---
  // This avoids one Supabase round-trip per fixture (was ~400ms × N fixtures = timeout)
  const { data: processedRows } = await supabase
    .from('player_performance_history')
    .select('match_data->>fixture_id')
    .not('match_data->fixture_id', 'is', null)
  const processedFixtureIds = new Set(
    (processedRows ?? []).map((r: Record<string, string>) => r['fixture_id']).filter(Boolean)
  )
  console.log(`Already-processed fixture IDs: ${processedFixtureIds.size}`)

  const allSeenIds = new Set<string>()
  let totalUpdated = 0
  let totalErrors  = 0

  // --- Pre-fetch FPL player histories in parallel for all relevant teams ---
  // Only fetch players whose team appears in a fixture we're going to process.
  // Batched in groups of 20 to avoid hammering the FPL API.
  const relevantTeamIds = new Set(finishedFixtures.flatMap(f => [f.team_h, f.team_a]))
  const relevantFplIds  = bootstrap.elements
    .filter(el => relevantTeamIds.has(el.team))
    .map(el => el.id)

  console.log(`Pre-fetching FPL histories for ${relevantFplIds.length} players across ${relevantTeamIds.size} teams...`)
  const BATCH = 20
  for (let i = 0; i < relevantFplIds.length; i += BATCH) {
    await Promise.all(relevantFplIds.slice(i, i + BATCH).map(id => fetchFplHistory(id)))
  }
  console.log(`FPL history pre-fetch complete (${fplHistoryCache!.size} cached)`)


  for (const fixture of finishedFixtures) {
    const homeTeamName = teamNameById.get(fixture.team_h) ?? `Team ${fixture.team_h}`
    const awayTeamName = teamNameById.get(fixture.team_a) ?? `Team ${fixture.team_a}`
    const kickoffDate  = fixture.kickoff_time.slice(0, 10)
    const recordedAt   = `${kickoffDate}T23:00:00.000Z`

    if (log) console.log(`\n  ${homeTeamName} ${fixture.team_h_score}-${fixture.team_a_score} ${awayTeamName} (${kickoffDate})`)

    // Idempotency: skip if already processed (in-memory check — no extra round-trip)
    if (processedFixtureIds.has(String(fixture.id))) {
      if (log) console.log(`    GW${fixture.event} fixture ${fixture.id}: already processed, skipping`)
      continue
    }

    let matched = 0

    // Find all FPL players who have a history entry for this fixture
    for (const fplEl of bootstrap.elements) {
      const fplFullName  = normaliseName(`${fplEl.first_name} ${fplEl.second_name}`)
      const fplFirstWord = fplEl.first_name ? normaliseName(fplEl.first_name).split(' ')[0] : ''

      // 1. Exact full-name match
      // 2. Mononym fallback (Estêvão etc) — first word of FPL first_name
      // 3. Alias map — for players whose DB name can't be derived from FPL name by word-subset
      // 4. Word-subset: every significant word in the DB name appears in the FPL full name
      let dbPlayer = playerByName.get(fplFullName)
        ?? (fplFirstWord ? playerByName.get(fplFirstWord) : undefined)
      if (!dbPlayer) {
        const aliasKey = Object.keys(NAME_ALIASES).find(k => NAME_ALIASES[k] === fplFullName)
        if (aliasKey) dbPlayer = playerByName.get(aliasKey)
      }
      if (!dbPlayer) {
        for (const [dbNorm, candidate] of playerByName) {
          if (nameWordsMatch(dbNorm, fplFullName)) {
            dbPlayer = candidate
            break
          }
        }
      }
      if (!dbPlayer) continue

      // Only process players from the two teams in this fixture
      if (fplEl.team !== fixture.team_h && fplEl.team !== fixture.team_a) continue

      const history = await fetchFplHistory(fplEl.id)
      const entry   = history.find(h => h.fixture === fixture.id)
      if (!entry) continue
      // Skip players not in the squad at all (no entry means not selected)
      // Players with minutes=0 and starts=0 were named in squad but didn't come on — record as benched

      allSeenIds.add(dbPlayer.id)

      const isHome    = fplEl.team === fixture.team_h
      const teamScore = isHome ? fixture.team_h_score : fixture.team_a_score
      const oppScore  = isHome ? fixture.team_a_score : fixture.team_h_score
      const opponent  = isHome ? awayTeamName : homeTeamName
      const won       = teamScore > oppScore
      const drew      = teamScore === oppScore
      const pos       = dbPosBucket(dbPlayer.position)
      const benched   = entry.minutes === 0 && entry.starts === 0

      if (benched) {
        // No price change for benched players — just record the appearance
        const priceBefore = livePrice.get(dbPlayer.id) ?? Number(dbPlayer.price)
        try {
          await supabase.from('player_performance_history').insert({
            player_id:             dbPlayer.id,
            recorded_at:           recordedAt,
            price_before:          priceBefore,
            price_after:           priceBefore,
            performance_delta_pct: 0,
            demand_delta_pct:      null,
            raw_points:            0,
            competition_weight:    COMPETITION_WEIGHT,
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
        } catch { /* non-blocking */ }
        matched++
        totalUpdated++
        continue
      }

      const { delta, rawPoints } = computePerformanceDelta(
        pos,
        entry.goals_scored,
        entry.assists,
        entry.clean_sheets === 1,
        entry.goals_conceded,
        entry.clearances_blocks_interceptions,
        entry.tackles,
        entry.saves,
        entry.yellow_cards,
        entry.red_cards,
        entry.minutes,
        teamScore,
        oppScore,
        entry.own_goals,
        entry.penalties_missed,
        entry.penalties_saved,
        entry.recoveries,
        parseFloat(entry.expected_goals),
        parseFloat(entry.expected_assists),
      )

      const priceBefore = livePrice.get(dbPlayer.id) ?? Number(dbPlayer.price)
      const priceAfter  = Math.round(Math.max(priceBefore * (1 + delta), 0.01) * 100) / 100
      const priceDiff   = Math.round((priceAfter - priceBefore) * 100) / 100

      const { error: updateError } = await supabase
        .from('players')
        .update({ price: priceAfter, price_change_24h: priceDiff, updated_at: recordedAt })
        .eq('id', dbPlayer.id)

      if (updateError) { totalErrors++; continue }
      livePrice.set(dbPlayer.id, priceAfter)

      await supabase.from('price_history').insert({
        player_id:   dbPlayer.id,
        price:       priceAfter,
        recorded_at: recordedAt,
      })

      try {
        await supabase.from('player_performance_history').insert({
          player_id:             dbPlayer.id,
          recorded_at:           recordedAt,
          price_before:          priceBefore,
          price_after:           priceAfter,
          performance_delta_pct: delta,
          demand_delta_pct:      null,
          raw_points:            rawPoints,
          competition_weight:    COMPETITION_WEIGHT,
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
      } catch (err) {
        console.error(`Perf history insert failed for ${dbPlayer.id}:`, err)
      }

      matched++
      totalUpdated++
    }

    if (log) console.log(`    ${matched} PLX players updated`)
  }

  if (log) console.log(`\nTotal: ${totalUpdated} updated, ${totalErrors} errors`)

  // --- Clear stale injury status ---
  if (allSeenIds.size > 0) {
    const toActivate = Array.from(allSeenIds).filter(id => {
      const p = players.find(pl => pl.id === id)
      return p && p.status !== 'active'
    })
    if (toActivate.length > 0) {
      await supabase.from('players').update({ status: 'active' }).in('id', toActivate)
      if (log) console.log(`Status cleared: ${toActivate.length} players`)
    }
  }

  // --- Demand nudge ---
  const NUDGE_PER_SHARE = 0.001
  const NUDGE_CAP       = 0.05
  const dayStart        = new Date()
  dayStart.setUTCHours(0, 0, 0, 0)

  const { data: dayTrades } = await supabase
    .from('trades')
    .select('player_id, side, shares')
    .gte('executed_at', dayStart.toISOString())
    .in('side', ['BUY', 'SELL', 'SHORT', 'COVER'])

  const volumeMap = new Map<string, number>()
  for (const t of dayTrades ?? []) {
    const isBuy = t.side === 'BUY' || t.side === 'COVER'
    volumeMap.set(t.player_id, (volumeMap.get(t.player_id) ?? 0) + (isBuy ? t.shares : -t.shares))
  }

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const affectedIds  = Array.from(volumeMap.keys())

  if (affectedIds.length > 0) {
    const { data: weekTrades } = await supabase
      .from('trades')
      .select('player_id, side, shares')
      .gte('executed_at', sevenDaysAgo)
      .in('player_id', affectedIds)
      .in('side', ['BUY', 'SELL', 'SHORT', 'COVER'])

    const weekVolumeMap = new Map<string, number>()
    for (const t of weekTrades ?? []) {
      const isBuy = t.side === 'BUY' || t.side === 'COVER'
      weekVolumeMap.set(t.player_id, (weekVolumeMap.get(t.player_id) ?? 0) + (isBuy ? t.shares : -t.shares))
    }

    const { data: affectedPlayers } = await supabase
      .from('players')
      .select('id, price, price_change_24h')
      .in('id', affectedIds)

    for (const p of affectedPlayers ?? []) {
      const netShares = volumeMap.get(p.id) ?? 0
      if (netShares === 0) continue
      const rawPct    = netShares * NUDGE_PER_SHARE
      const nudgePct  = Math.max(-NUDGE_CAP, Math.min(NUDGE_CAP, rawPct))
      const newPrice  = Math.max(Number(p.price) * (1 + nudgePct), 0.01)
      const rounded   = Math.round(newPrice * 100) / 100
      const priceDiff = rounded - Number(p.price)
      await supabase
        .from('players')
        .update({
          price:         rounded,
          net_volume_7d: weekVolumeMap.get(p.id) ?? 0,
          updated_at:    new Date().toISOString(),
        })
        .eq('id', p.id)
    }
    if (log) console.log(`Demand nudge: ${affectedIds.length} players`)
  }

  // --- Mean reversion ---
  const REVERSION_K         = 0.03
  const REVERSION_THRESHOLD = 1.15

  const { data: allPlayers } = await supabase
    .from('players')
    .select('id, price, market_value, net_volume_7d')

  let reverted = 0
  for (const p of allPlayers ?? []) {
    const price  = Number(p.price)
    const anchor = Number(p.market_value ?? 0) / 1_000_000
    const netVol = Number(p.net_volume_7d ?? 0)
    if (anchor <= 0) continue
    if (price > anchor * REVERSION_THRESHOLD && netVol < 0) {
      const revDelta     = -REVERSION_K * (price - anchor) / anchor
      const roundedPrice = Math.max(Math.round(price * (1 + revDelta) * 100) / 100, 0.01)
      await supabase
        .from('players')
        .update({ price: roundedPrice, updated_at: new Date().toISOString() })
        .eq('id', p.id)
      reverted++
    }
  }
  if (log && reverted > 0) console.log(`Mean reversion: ${reverted} players`)

  // --- Liquidation engine ---
  const { data: toLiquidate } = await supabase
    .from('holdings')
    .select('user_id, player_id, liquidation_price, players(price)')
    .gt('liquidation_price', 0)

  let liquidations = 0
  for (const h of toLiquidate ?? []) {
    const currentPrice = Number((h.players as unknown as { price: number })?.price ?? 0)
    if (currentPrice <= Number(h.liquidation_price)) {
      await supabase.rpc('liquidate_position', { p_user_id: h.user_id, p_player_id: h.player_id })
      liquidations++
    }
  }

  const { data: toShortLiq } = await supabase
    .from('short_positions')
    .select('id, user_id, liquidation_price, players(price)')

  for (const s of toShortLiq ?? []) {
    const currentPrice = Number((s.players as unknown as { price: number })?.price ?? 0)
    if (currentPrice >= Number(s.liquidation_price)) {
      await supabase.rpc('liquidate_short', { p_user_id: s.user_id, p_short_id: s.id })
      liquidations++
    }
  }
  if (log && liquidations > 0) console.log(`Liquidations: ${liquidations}`)

  // --- Auto-sell price targets ---
  const { data: targets } = await supabase
    .from('price_targets')
    .select('id, user_id, player_id, target_price, shares, players(price)')

  let autoSells = 0
  for (const t of targets ?? []) {
    const currentPrice = Number((t.players as unknown as { price: number })?.price ?? 0)
    if (currentPrice <= 0) continue
    if (currentPrice >= Number(t.target_price)) {
      try {
        await supabase.rpc('execute_trade', {
          p_player_id: t.player_id,
          p_side: 'SELL',
          p_shares: t.shares,
          p_price: currentPrice,
          p_leverage: 1,
        })
        await supabase.from('price_targets').delete().eq('id', t.id)
        autoSells++
      } catch {
        // skip — holding may have been sold already
      }
    }
  }
  if (log && autoSells > 0) console.log(`Auto-sells executed: ${autoSells}`)

  // --- Net worth snapshots ---
  const { data: portfolios } = await supabase.from('portfolios').select('user_id, cash')

  for (const portfolio of portfolios ?? []) {
    const { data: userHoldings } = await supabase
      .from('holdings')
      .select('shares, borrowed_amount, players(price)')
      .eq('user_id', portfolio.user_id)

    const { data: userShorts } = await supabase
      .from('short_positions')
      .select('shares, open_price, players(price)')
      .eq('user_id', portfolio.user_id)

    let holdingsValue = 0, borrowed = 0
    for (const h of userHoldings ?? []) {
      const price = Number((h.players as unknown as { price: number })?.price ?? 0)
      holdingsValue += h.shares * price
      borrowed      += Number(h.borrowed_amount ?? 0)
    }

    let shortPnl = 0
    for (const s of userShorts ?? []) {
      const price = Number((s.players as unknown as { price: number })?.price ?? 0)
      shortPnl += (s.open_price - price) * s.shares
    }

    await supabase.from('net_worth_history').insert({
      user_id:   portfolio.user_id,
      net_worth: Math.round((Number(portfolio.cash) + holdingsValue - borrowed + shortPnl) * 100) / 100,
    })
  }
  if (log) console.log(`Net worth snapshots: ${(portfolios ?? []).length} users`)

  return { updated: totalUpdated, errors: totalErrors, fixturesProcessed: finishedFixtures.length }
}
