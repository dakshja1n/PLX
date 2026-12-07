/**
 * Core price-update logic shared between the CLI script and the Vercel cron route.
 * Uses ESPN site.api.espn.com (PL only) + FPL API for defensive stats.
 *
 * Design: processes one date at a time. Each date gets its own price_history row
 * and player_performance_history row with the correct recorded_at timestamp.
 */

import { createClient } from '@supabase/supabase-js'

const LEAGUE = { slug: 'eng.1', weight: 1.2, id: 'PL' }

type PosBucket = 'GK' | 'DEF' | 'MID' | 'FWD'

function positionBucket(abbr: string | undefined): PosBucket {
  const p = (abbr ?? '').toUpperCase()
  if (p === 'G' || p === 'GK') return 'GK'
  if (p === 'D')                return 'DEF'
  if (p === 'M')                return 'MID'
  if (p === 'F')                return 'FWD'
  return 'MID'
}

function fplElementTypeToPos(elementType: number): PosBucket {
  if (elementType === 1) return 'GK'
  if (elementType === 2) return 'DEF'
  if (elementType === 3) return 'MID'
  return 'FWD'
}

function espnProxyMultiplier(goals: number, assists: number, shotsOnTarget: number): number {
  const contributions = goals + assists + shotsOnTarget * 0.3
  if (contributions >= 3)   return 1.3
  if (contributions >= 1.5) return 1.1
  if (contributions >= 0.3) return 1.0
  return 0.9
}

function fplMultiplier(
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
): number {
  let score = goals * 3 + assists * 1.5
  if (pos === 'GK') {
    if (cleanSheet) score += 4
    score -= goalsConceded * 0.5
    score += saves * 0.3
  } else if (pos === 'DEF') {
    if (cleanSheet) score += 3
    score -= goalsConceded * 0.3
    score += cbi * 0.2 + tackles * 0.2
  } else if (pos === 'MID') {
    if (cleanSheet) score += 1
    score += cbi * 0.1 + tackles * 0.1
  }
  score -= yellowCards * 1 + redCards * 3
  if (score >= 4)   return 1.3
  if (score >= 2)   return 1.1
  if (score >= 0.5) return 1.0
  return 0.9
}

type EspnPlayerStats = {
  totalGoals: number
  goalAssists: number
  yellowCards: number
  redCards: number
  shotsOnTarget: number
}

export type FplStats = {
  elementType: number
  round: number
  clearancesBlocksInterceptions: number
  tackles: number
  saves: number
  goalsConceded: number
}

export function computePerformanceDelta(
  stats: EspnPlayerStats,
  posAbbr: string | undefined,
  starter: boolean,
  subbedOut: boolean,
  subbedIn: boolean,
  subbedOutMinute: number,
  subbedInMinute: number,
  teamScore: number,
  oppScore: number,
  fplStats?: FplStats,
): { delta: number; rawPoints: number } {
  const pos     = fplStats ? fplElementTypeToPos(fplStats.elementType) : positionBucket(posAbbr)
  const goals   = stats.totalGoals
  const assists = stats.goalAssists
  const yellows = stats.yellowCards
  const reds    = stats.redCards

  let minutes: number
  if (!starter && !subbedIn)      minutes = 0
  else if (starter && !subbedOut) minutes = 90
  else if (starter && subbedOut)  minutes = subbedOutMinute > 0 ? subbedOutMinute : 60
  else minutes = subbedOutMinute > 0 ? subbedOutMinute - subbedInMinute : 90 - subbedInMinute

  if (minutes === 0) return { delta: 0, rawPoints: 0 }

  const won      = teamScore > oppScore
  const drew     = teamScore === oppScore
  const cleanSheet = oppScore === 0

  const goalPts:  Record<PosBucket, number> = { GK: 8, DEF: 6, MID: 4, FWD: 5 }
  const assistPts: Record<PosBucket, number> = { GK: 3, DEF: 3, MID: 3, FWD: 3 }
  const csPts:    Record<PosBucket, number> = { GK: 4, DEF: 3, MID: 1, FWD: 0 }
  const winPts:   Record<PosBucket, number> = { GK: 2, DEF: 2, MID: 1, FWD: 1 }
  const lossPts:  Record<PosBucket, number> = { GK: -2, DEF: -2, MID: -1, FWD: -1 }

  let points = 0
  points += goals   * goalPts[pos]
  points += assists * assistPts[pos]
  points -= yellows * 1.5
  points -= reds    * 5
  if (cleanSheet)        points += csPts[pos]
  if (won)               points += winPts[pos]
  if (!won && !drew)     points += lossPts[pos]
  if (minutes >= 88)     points += 0.5
  else if (minutes < 60) points -= 0.5

  const multiplier = fplStats
    ? fplMultiplier(pos, goals, assists, cleanSheet, fplStats.goalsConceded,
        fplStats.clearancesBlocksInterceptions, fplStats.tackles, fplStats.saves, yellows, reds)
    : espnProxyMultiplier(goals, assists, stats.shotsOnTarget)

  points *= multiplier

  const rawPoints = Math.round(points * 100) / 100
  // Cap per-match price delta at ±5%
  const rawDelta = (points / 10) * LEAGUE.weight
  const delta    = Math.max(-0.05, Math.min(0.05, rawDelta))
  return { delta, rawPoints }
}

function normaliseName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

export type UpdateResult = {
  updated: number
  errors: number
  dates: string[]
  fixturesProcessed: number
}

type FplPlayerEntry = { id: number; elementType: number }

async function fetchFplBootstrap(): Promise<Map<string, FplPlayerEntry>> {
  const nameMap = new Map<string, FplPlayerEntry>()
  try {
    const res = await fetch('https://fantasy.premierleague.com/api/bootstrap-static/', {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    })
    if (!res.ok) return nameMap
    const data = await res.json() as { elements: Array<{ id: number; first_name: string; second_name: string; element_type: number }> }
    for (const el of data.elements) {
      const full = normaliseName(`${el.first_name} ${el.second_name}`)
      nameMap.set(full, { id: el.id, elementType: el.element_type })
    }
  } catch {}
  return nameMap
}

const fplHistoryCache = new Map<number, Array<{ round: number; clearances_blocks_interceptions: number; tackles: number; saves: number; goals_conceded: number }>>()

async function fetchFplGwStats(fplId: number, round: number): Promise<FplStats | null> {
  if (!fplHistoryCache.has(fplId)) {
    try {
      const res = await fetch(`https://fantasy.premierleague.com/api/element-summary/${fplId}/`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
      })
      if (!res.ok) return null
      const data = await res.json() as { history: Array<{ round: number; clearances_blocks_interceptions: number; tackles: number; saves: number; goals_conceded: number }> }
      fplHistoryCache.set(fplId, data.history)
    } catch {
      return null
    }
  }
  const history = fplHistoryCache.get(fplId)!
  const gw = history.find(h => h.round === round)
  if (!gw) return null
  return {
    elementType: 0,
    round,
    clearancesBlocksInterceptions: gw.clearances_blocks_interceptions,
    tackles: gw.tackles,
    saves: gw.saves,
    goalsConceded: gw.goals_conceded,
  }
}

// Determine the current FPL round by sampling one player's history
async function fetchCurrentFplRound(fplByName: Map<string, FplPlayerEntry>): Promise<number | null> {
  const sample = fplByName.values().next().value as FplPlayerEntry | undefined
  if (!sample) return null
  try {
    const res = await fetch(`https://fantasy.premierleague.com/api/element-summary/${sample.id}/`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    })
    if (!res.ok) return null
    const data = await res.json() as { history: Array<{ round: number; clearances_blocks_interceptions: number; tackles: number; saves: number; goals_conceded: number }> }
    fplHistoryCache.set(sample.id, data.history)
    if (data.history.length > 0) return data.history[data.history.length - 1].round
  } catch {}
  return null
}

// Process all completed PL fixtures on a single date.
// Returns per-player results: delta, stats, match data — does NOT write to DB.
type MatchResult = {
  playerId: string
  delta: number
  rawPoints: number
  priceAfter: number
  priceBefore: number
  opponent: string
  result: string
  goals: number
  assists: number
  minutes: number
  cleanSheet: boolean
  yellowCard: boolean
  redCard: boolean
  shotsOnTarget: number
  tackles: number
  saves: number
  goalsConceded: number
  cbits: number
}

async function processDate(
  dateStr: string,
  playerByName: Map<string, { id: string; name: string; price: number; status: string }>,
  fplByName: Map<string, FplPlayerEntry>,
  currentFplRound: number | null,
  log: boolean,
): Promise<{ matches: MatchResult[]; seenIds: Set<string>; fixturesProcessed: number }> {
  const espnDate = dateStr.replace(/-/g, '')
  const matches: MatchResult[] = []
  const seenIds = new Set<string>()
  let fixturesProcessed = 0

  const scoreboardRes = await fetch(
    `https://site.api.espn.com/apis/site/v2/sports/soccer/${LEAGUE.slug}/scoreboard?dates=${espnDate}`,
    { headers: { 'Accept-Encoding': 'gzip' } }
  )
  if (!scoreboardRes.ok) return { matches, seenIds, fixturesProcessed }

  const scoreboard = await scoreboardRes.json() as { events?: unknown[] }
  const events = (scoreboard.events ?? []) as Array<{ id: string; status: { type: { completed: boolean } } }>
  const completedEvents = events.filter(e => e.status.type.completed)

  if (log && completedEvents.length > 0) {
    console.log(`  ${dateStr}: ${completedEvents.length} completed PL fixture(s)`)
  }

  // Accumulate per-player delta within this date (a player plays only once per day)
  const dayDeltas = new Map<string, MatchResult>()

  for (const event of completedEvents) {
    await sleep(100)
    const summaryRes = await fetch(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/${LEAGUE.slug}/summary?event=${event.id}`,
      { headers: { 'Accept-Encoding': 'gzip' } }
    )
    if (!summaryRes.ok) continue

    const summary = await summaryRes.json() as { rosters?: unknown[]; header?: unknown; keyEvents?: unknown[] }

    const header = summary.header as {
      competitions?: Array<{ competitors: Array<{ homeAway: string; score: string; team: { displayName: string } }> }>
    } | undefined
    const competitors = header?.competitions?.[0]?.competitors ?? []
    const homeTeam  = competitors.find(c => c.homeAway === 'home')
    const awayTeam  = competitors.find(c => c.homeAway === 'away')
    const homeScore = parseInt(homeTeam?.score ?? '0', 10)
    const awayScore = parseInt(awayTeam?.score ?? '0', 10)
    const homeTeamName = homeTeam?.team?.displayName ?? ''
    const awayTeamName = awayTeam?.team?.displayName ?? ''

    const subOutMinute = new Map<string, number>()
    const subInMinute  = new Map<string, number>()
    const keyEvents = (summary.keyEvents ?? []) as Array<{
      type: { type: string }; clock?: { displayValue: string }; participants?: Array<{ athlete: { id: string } }>
    }>
    for (const ke of keyEvents) {
      if (ke.type.type !== 'substitution') continue
      const minute = parseInt((ke.clock?.displayValue ?? '0').replace("'", ''), 10) || 0
      const parts  = ke.participants ?? []
      if (parts[0]) subInMinute.set(parts[0].athlete.id, minute)
      if (parts[1]) subOutMinute.set(parts[1].athlete.id, minute)
    }

    const rosters = (summary.rosters ?? []) as Array<{
      homeAway: string
      roster: Array<{
        athlete: { id: string; fullName: string }
        position: { abbreviation: string }
        starter: boolean; subbedIn: boolean; subbedOut: boolean
        stats: Array<{ name: string; value: number }>
      }>
    }>

    let matched = 0
    for (const teamRoster of rosters) {
      const isHome    = teamRoster.homeAway === 'home'
      const teamScore = isHome ? homeScore : awayScore
      const oppScore  = isHome ? awayScore : homeScore
      const opponent  = isHome ? awayTeamName : homeTeamName

      for (const rp of teamRoster.roster) {
        if (!rp.starter && !rp.subbedIn) continue

        const dbPlayer = playerByName.get(normaliseName(rp.athlete.fullName))
        if (!dbPlayer) continue
        seenIds.add(dbPlayer.id)

        const statMap: Record<string, number> = {}
        for (const s of rp.stats) statMap[s.name] = s.value
        const espnStats: EspnPlayerStats = {
          totalGoals:    statMap['totalGoals']    ?? 0,
          goalAssists:   statMap['goalAssists']   ?? 0,
          yellowCards:   statMap['yellowCards']   ?? 0,
          redCards:      statMap['redCards']      ?? 0,
          shotsOnTarget: statMap['shotsOnTarget'] ?? 0,
        }

        const athleteId     = rp.athlete.id
        const subbedOutMin  = subOutMinute.get(athleteId) ?? 0
        const subbedInMin   = subInMinute.get(athleteId)  ?? 0

        let fplStats: FplStats | undefined
        if (currentFplRound !== null) {
          const fplEntry = fplByName.get(normaliseName(rp.athlete.fullName))
          if (fplEntry) {
            await sleep(50)
            const gwStats = await fetchFplGwStats(fplEntry.id, currentFplRound)
            if (gwStats) fplStats = { ...gwStats, elementType: fplEntry.elementType }
          }
        }

        const { delta, rawPoints } = computePerformanceDelta(
          espnStats, rp.position.abbreviation,
          rp.starter, rp.subbedOut, rp.subbedIn,
          subbedOutMin, subbedInMin,
          teamScore, oppScore, fplStats,
        )

        const minutes = (() => {
          if (!rp.starter && !rp.subbedIn) return 0
          if (rp.starter && !rp.subbedOut) return 90
          if (rp.starter) return subbedOutMin || 60
          return subbedOutMin > 0 ? subbedOutMin - subbedInMin : 90 - subbedInMin
        })()

        const won  = teamScore > oppScore
        const drew = teamScore === oppScore

        // A player can only play once per day — overwrite if same day (shouldn't happen)
        dayDeltas.set(dbPlayer.id, {
          playerId:       dbPlayer.id,
          delta,
          rawPoints,
          priceAfter:     0, // filled after price update
          priceBefore:    Number(dbPlayer.price),
          opponent,
          result:         `${teamScore}-${oppScore} ${won ? 'W' : drew ? 'D' : 'L'}`,
          goals:          espnStats.totalGoals,
          assists:        espnStats.goalAssists,
          minutes,
          cleanSheet:     oppScore === 0,
          yellowCard:     espnStats.yellowCards > 0,
          redCard:        espnStats.redCards > 0,
          shotsOnTarget:  espnStats.shotsOnTarget,
          tackles:        fplStats?.tackles ?? 0,
          saves:          fplStats?.saves   ?? 0,
          goalsConceded:  fplStats?.goalsConceded ?? 0,
          cbits:          fplStats?.clearancesBlocksInterceptions ?? 0,
        })
        matched++
      }
    }
    if (log) console.log(`    ${homeTeamName} vs ${awayTeamName}: ${matched} PLX players matched`)
    fixturesProcessed++
  }

  matches.push(...dayDeltas.values())
  return { matches, seenIds, fixturesProcessed }
}

export async function runUpdate(options: {
  supabaseUrl?: string
  serviceRoleKey?: string
  targetDate?: string
  verbose?: boolean
}): Promise<UpdateResult> {
  const supabaseUrl    = options.supabaseUrl    ?? process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = options.serviceRoleKey ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceRoleKey) throw new Error('Missing Supabase credentials')

  const supabase = createClient(supabaseUrl, serviceRoleKey)
  const log      = options.verbose !== false

  // The cron fires at midnight UTC. Scan yesterday + 2 days ago to catch
  // both single-day midweek fixtures and double-matchday GW weekends.
  const datesToScan: string[] = options.targetDate
    ? [options.targetDate]
    : [
        new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
        new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      ]

  if (log) console.log(`Running price update for: ${datesToScan.join(', ')}`)

  const { data: players, error: playersError } = await supabase
    .from('players')
    .select('id, name, price, status')
  if (playersError) throw playersError
  if (log) console.log(`${players.length} players loaded`)

  const playerByName = new Map<string, typeof players[0]>()
  for (const p of players) playerByName.set(normaliseName(p.name), p)

  const fplByName = await fetchFplBootstrap()
  if (log) console.log(`FPL bootstrap: ${fplByName.size} players`)

  const currentFplRound = await fetchCurrentFplRound(fplByName)
  if (log) console.log(`FPL current round: ${currentFplRound ?? 'unknown'}`)

  // Live price map — updated after each date so each day builds on the previous
  const livePrice = new Map<string, number>()
  for (const p of players) livePrice.set(p.id, Number(p.price))

  const allSeenIds    = new Set<string>()
  let totalUpdated    = 0
  let totalErrors     = 0
  let totalFixtures   = 0

  for (const dateStr of datesToScan) {
    // Skip if we already have price_history rows for this date (idempotent)
    const dateStart = `${dateStr}T00:00:00.000Z`
    const dateEnd   = `${dateStr}T23:59:59.999Z`
    const { count: existing } = await supabase
      .from('price_history')
      .select('*', { count: 'exact', head: true })
      .gte('recorded_at', dateStart)
      .lte('recorded_at', dateEnd)
    if ((existing ?? 0) > 0) {
      if (log) console.log(`${dateStr}: already processed (${existing} rows), skipping`)
      continue
    }

    // Build a playerByName map with live prices for this date
    const livePlayers = new Map<string, { id: string; name: string; price: number; status: string }>()
    for (const p of players) {
      livePlayers.set(normaliseName(p.name), { ...p, price: livePrice.get(p.id) ?? Number(p.price) })
    }

    const { matches, seenIds, fixturesProcessed } = await processDate(
      dateStr, livePlayers, fplByName, currentFplRound, log
    )

    for (const id of seenIds) allSeenIds.add(id)
    totalFixtures += fixturesProcessed

    if (matches.length === 0) continue

    // The recorded_at for this batch = end of match day (23:00 UTC that date)
    const recordedAt = `${dateStr}T23:00:00.000Z`

    for (const m of matches) {
      const priceBefore = livePrice.get(m.playerId) ?? m.priceBefore
      const newPrice    = Math.max(priceBefore * (1 + m.delta), 0.01)
      const priceAfter  = Math.round(newPrice * 100) / 100
      const priceDiff   = Math.round((priceAfter - priceBefore) * 100) / 100

      const { error: updateError } = await supabase
        .from('players')
        .update({ price: priceAfter, price_change_24h: priceDiff, updated_at: recordedAt })
        .eq('id', m.playerId)

      if (updateError) { totalErrors++; continue }

      livePrice.set(m.playerId, priceAfter)

      await supabase
        .from('price_history')
        .insert({ player_id: m.playerId, price: priceAfter, recorded_at: recordedAt })

      try {
        await supabase.from('player_performance_history').insert({
          player_id:             m.playerId,
          recorded_at:           recordedAt,
          price_before:          priceBefore,
          price_after:           priceAfter,
          performance_delta_pct: m.delta,
          demand_delta_pct:      null,
          raw_points:            m.rawPoints,
          competition_weight:    LEAGUE.weight,
          match_data: {
            opponent:        m.opponent,
            result:          m.result,
            goals:           m.goals,
            assists:         m.assists,
            minutes:         m.minutes,
            clean_sheet:     m.cleanSheet,
            yellow_card:     m.yellowCard,
            red_card:        m.redCard,
            shots_on_target: m.shotsOnTarget,
            tackles:         m.tackles,
            saves:           m.saves,
            goals_conceded:  m.goalsConceded,
            cbits:           m.cbits,
          },
        })
      } catch (histErr) {
        console.error(`Perf history insert failed for ${m.playerId}:`, histErr)
      }

      totalUpdated++
    }

    if (log) console.log(`  ${dateStr}: ${matches.length} players updated`)
  }

  if (log) console.log(`\nTotal: ${totalUpdated} updated, ${totalErrors} errors, ${totalFixtures} fixtures`)

  // Clear stale injury status for anyone who played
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
          price:            rounded,
          price_change_24h: Math.round((Number(p.price_change_24h) + priceDiff) * 100) / 100,
          net_volume_7d:    weekVolumeMap.get(p.id) ?? 0,
          updated_at:       new Date().toISOString(),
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

  return { updated: totalUpdated, errors: totalErrors, dates: datesToScan, fixturesProcessed: totalFixtures }
}
