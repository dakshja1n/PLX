/**
 * Core price-update logic shared between the CLI script and the Vercel cron route.
 * Uses ESPN site.api.espn.com — public, no auth, full historical data.
 * PL fixtures additionally use FPL API for defensive stats (cbits, tackles, saves).
 */

import { createClient } from '@supabase/supabase-js'

// ESPN league slugs → competition weights
const LEAGUES: Array<{ slug: string; weight: number; id: string; useFpl: boolean }> = [
  { slug: 'eng.1',          weight: 1.2, id: 'PL',  useFpl: true  },
  { slug: 'uefa.champions', weight: 1.5, id: 'UCL', useFpl: false },
  { slug: 'eng.league_cup', weight: 0.8, id: 'EFL', useFpl: false },
  { slug: 'eng.fa_cup',     weight: 0.8, id: 'FAC', useFpl: false },
]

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

// ESPN-only proxy multiplier (non-PL fixtures): goal contributions + shots on target.
function espnProxyMultiplier(goals: number, assists: number, shotsOnTarget: number): number {
  const contributions = goals + assists + shotsOnTarget * 0.3
  if (contributions >= 3)   return 1.3
  if (contributions >= 1.5) return 1.1
  if (contributions >= 0.3) return 1.0
  return 0.9
}

// FPL-based multiplier (PL fixtures only): position-aware defensive contribution score.
function fplMultiplier(
  pos: PosBucket,
  goals: number,
  assists: number,
  cleanSheet: boolean,
  goalsConceded: number,
  cbi: number,       // clearances_blocks_interceptions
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
  // FWD: goals + assists only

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
  elementType: number   // 1=GK 2=DEF 3=MID 4=FWD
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
  competitionWeight: number,
  fplStats?: FplStats,
): { delta: number; rawPoints: number } {
  const pos     = fplStats ? fplElementTypeToPos(fplStats.elementType) : positionBucket(posAbbr)
  const goals   = stats.totalGoals
  const assists = stats.goalAssists
  const yellows = stats.yellowCards
  const reds    = stats.redCards

  // Derive minutes played
  let minutes: number
  if (!starter && !subbedIn) {
    minutes = 0
  } else if (starter && !subbedOut) {
    minutes = 90
  } else if (starter && subbedOut) {
    minutes = subbedOutMinute > 0 ? subbedOutMinute : 60
  } else {
    minutes = subbedOutMinute > 0
      ? subbedOutMinute - subbedInMinute
      : 90 - subbedInMinute
  }

  if (minutes === 0) return { delta: 0, rawPoints: 0 }

  const won  = teamScore > oppScore
  const drew = teamScore === oppScore
  const cleanSheet = oppScore === 0

  const goalPts: Record<PosBucket, number>   = { GK: 8, DEF: 6, MID: 4, FWD: 5 }
  const assistPts: Record<PosBucket, number> = { GK: 3, DEF: 3, MID: 3, FWD: 3 }
  const csPts: Record<PosBucket, number>     = { GK: 4, DEF: 3, MID: 1, FWD: 0 }
  const winPts: Record<PosBucket, number>    = { GK: 2, DEF: 2, MID: 1, FWD: 1 }
  const lossPts: Record<PosBucket, number>   = { GK: -2, DEF: -2, MID: -1, FWD: -1 }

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
    ? fplMultiplier(
        pos,
        goals,
        assists,
        cleanSheet,
        fplStats.goalsConceded,
        fplStats.clearancesBlocksInterceptions,
        fplStats.tackles,
        fplStats.saves,
        yellows,
        reds,
      )
    : espnProxyMultiplier(goals, assists, stats.shotsOnTarget)

  points *= multiplier

  const rawPoints = Math.round(points * 100) / 100
  // Cap per-match price delta at ±5% to prevent runaway compounding across fixtures
  const rawDelta = (points / 10) * competitionWeight
  const delta    = Math.max(-0.05, Math.min(0.05, rawDelta))
  return { delta, rawPoints }
}

function normaliseName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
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

// Cache of fplId → per-GW history (fetched lazily, one per matched PL player)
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
    elementType: 0, // filled by caller
    round,
    clearancesBlocksInterceptions: gw.clearances_blocks_interceptions,
    tackles: gw.tackles,
    saves: gw.saves,
    goalsConceded: gw.goals_conceded,
  }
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
  const log = options.verbose !== false

  // Build the date window to scan. The cron fires at midnight UTC, so "today"
  // has no completed fixtures yet. We scan yesterday + the day before to catch
  // both single-day midweek fixtures and double-matchday GW weekends.
  const datesToScan: string[] = options.targetDate
    ? [options.targetDate]
    : [
        new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
        new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      ]

  if (log) console.log(`Running price update for dates: ${datesToScan.join(', ')}`)

  // Load all players from DB
  const { data: players, error: playersError } = await supabase
    .from('players')
    .select('id, name, price, status')

  if (playersError) throw playersError
  if (log) console.log(`${players.length} players loaded`)

  // Build name lookup: normalised full name → player row
  const playerByName = new Map<string, typeof players[0]>()
  for (const p of players) {
    playerByName.set(normaliseName(p.name), p)
  }

  // FPL bootstrap: name → fplId (PL players only, used for defensive stats)
  const fplByName = await fetchFplBootstrap()
  if (log) console.log(`FPL bootstrap: ${fplByName.size} players loaded`)

  let currentFplRound: number | null = null

  // Tracks players seen in any completed fixture — used to clear stale injury status
  const seenPlayerIds = new Set<string>()

  // Accumulate per-player deltas across all dates + leagues
  type PlayerEntry = {
    totalDelta: number
    bestWeight: number
    bestStats: EspnPlayerStats
    bestIsHome: boolean
    bestTeamScore: number
    bestOppScore: number
    bestOpponent: string
    bestLeagueId: string
    bestStarter: boolean
    bestSubbedOut: boolean
    bestSubbedIn: boolean
    bestSubbedOutMinute: number
    bestSubbedInMinute: number
    bestPosAbbr: string
    rawPoints: number
    bestFplTackles: number
    bestFplSaves: number
    bestFplGoalsConceded: number
    bestFplCbits: number
  }
  const playerDeltas = new Map<string, PlayerEntry>()
  let fixturesProcessed = 0

  for (const dateStr of datesToScan) {
    const espnDate = dateStr.replace(/-/g, '')
    if (log) console.log(`Scanning ${dateStr}...`)

  for (const league of LEAGUES) {
    const scoreboardRes = await fetch(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.slug}/scoreboard?dates=${espnDate}`,
      { headers: { 'Accept-Encoding': 'gzip' } }
    )
    if (!scoreboardRes.ok) continue
    const scoreboard = await scoreboardRes.json() as { events?: unknown[] }
    const events = (scoreboard.events ?? []) as Array<{
      id: string
      status: { type: { completed: boolean } }
    }>

    const completedEvents = events.filter(e => e.status.type.completed)
    if (log && completedEvents.length > 0) {
      console.log(`  ${league.id}: ${completedEvents.length} completed fixture(s)`)
    }

    for (const event of completedEvents) {
      await sleep(100)
      const summaryRes = await fetch(
        `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.slug}/summary?event=${event.id}`,
        { headers: { 'Accept-Encoding': 'gzip' } }
      )
      if (!summaryRes.ok) continue

      const summary = await summaryRes.json() as {
        rosters?: unknown[]
        header?: unknown
        keyEvents?: unknown[]
      }

      // Extract score
      const header = summary.header as {
        competitions?: Array<{
          competitors: Array<{ homeAway: string; score: string; team: { displayName: string } }>
        }>
      } | undefined
      const competitors = header?.competitions?.[0]?.competitors ?? []
      const homeTeam = competitors.find(c => c.homeAway === 'home')
      const awayTeam = competitors.find(c => c.homeAway === 'away')
      const homeScore = parseInt(homeTeam?.score ?? '0', 10)
      const awayScore = parseInt(awayTeam?.score ?? '0', 10)

      // Build sub minute map from keyEvents: athleteId → { outMinute, inMinute }
      const subOutMinute = new Map<string, number>()
      const subInMinute  = new Map<string, number>()
      const keyEvents = (summary.keyEvents ?? []) as Array<{
        type: { type: string }
        clock?: { displayValue: string }
        participants?: Array<{ athlete: { id: string } }>
      }>
      for (const ke of keyEvents) {
        if (ke.type.type !== 'substitution') continue
        const minute = parseInt((ke.clock?.displayValue ?? '0').replace("'", ''), 10) || 0
        const parts  = ke.participants ?? []
        if (parts[0]) subInMinute.set(parts[0].athlete.id, minute)   // player coming on
        if (parts[1]) subOutMinute.set(parts[1].athlete.id, minute)  // player going off
      }

      const rosters = (summary.rosters ?? []) as Array<{
        homeAway: string
        team: { displayName: string }
        roster: Array<{
          athlete: { id: string; fullName: string }
          position: { abbreviation: string }
          starter: boolean
          subbedIn: boolean
          subbedOut: boolean
          stats: Array<{ name: string; value: number }>
        }>
      }>

      const homeTeamName = homeTeam?.team?.displayName ?? ''
      const awayTeamName = awayTeam?.team?.displayName ?? ''

      // For PL fixtures, determine current FPL round once per scoreboard pass
      if (league.useFpl && currentFplRound === null) {
        // Use the most recent completed GW: find any PL player and check their latest history round
        const sampleFplEntry = fplByName.values().next().value as FplPlayerEntry | undefined
        if (sampleFplEntry) {
          try {
            const res = await fetch(`https://fantasy.premierleague.com/api/element-summary/${sampleFplEntry.id}/`, {
              headers: { 'User-Agent': 'Mozilla/5.0' },
            })
            if (res.ok) {
              const data = await res.json() as { history: Array<{ round: number }> }
              fplHistoryCache.set(sampleFplEntry.id, data.history as Array<{ round: number; clearances_blocks_interceptions: number; tackles: number; saves: number; goals_conceded: number }>)
              const history = data.history
              if (history.length > 0) currentFplRound = history[history.length - 1].round
            }
          } catch {}
        }
        if (log) console.log(`  FPL current round: ${currentFplRound ?? 'unknown'}`)
      }

      let matched = 0
      for (const teamRoster of rosters) {
        const isHome    = teamRoster.homeAway === 'home'
        const teamScore = isHome ? homeScore : awayScore
        const oppScore  = isHome ? awayScore : homeScore
        const opponent  = isHome ? awayTeamName : homeTeamName

        for (const rosterPlayer of teamRoster.roster) {
          if (!rosterPlayer.starter && !rosterPlayer.subbedIn) continue

          const dbPlayer = playerByName.get(normaliseName(rosterPlayer.athlete.fullName))
          if (!dbPlayer) continue
          seenPlayerIds.add(dbPlayer.id)

          const statMap: Record<string, number> = {}
          for (const s of rosterPlayer.stats) statMap[s.name] = s.value

          const espnStats: EspnPlayerStats = {
            totalGoals:    statMap['totalGoals']    ?? 0,
            goalAssists:   statMap['goalAssists']   ?? 0,
            yellowCards:   statMap['yellowCards']   ?? 0,
            redCards:      statMap['redCards']      ?? 0,
            shotsOnTarget: statMap['shotsOnTarget'] ?? 0,
          }

          const athleteId        = rosterPlayer.athlete.id
          const subbedOutMinute  = subOutMinute.get(athleteId) ?? 0
          const subbedInMinute   = subInMinute.get(athleteId)  ?? 0

          // For PL, try to fetch FPL defensive stats
          let fplStats: FplStats | undefined
          if (league.useFpl && currentFplRound !== null) {
            const fplEntry = fplByName.get(normaliseName(rosterPlayer.athlete.fullName))
            if (fplEntry) {
              await sleep(50)
              const gwStats = await fetchFplGwStats(fplEntry.id, currentFplRound)
              if (gwStats) {
                fplStats = { ...gwStats, elementType: fplEntry.elementType }
              }
            }
          }

          const { delta, rawPoints } = computePerformanceDelta(
            espnStats,
            rosterPlayer.position.abbreviation,
            rosterPlayer.starter,
            rosterPlayer.subbedOut,
            rosterPlayer.subbedIn,
            subbedOutMinute,
            subbedInMinute,
            teamScore,
            oppScore,
            league.weight,
            fplStats,
          )

          const existing = playerDeltas.get(dbPlayer.id)
          if (!existing) {
            playerDeltas.set(dbPlayer.id, {
              totalDelta: delta, bestWeight: league.weight,
              bestStats: espnStats, bestIsHome: isHome,
              bestTeamScore: teamScore, bestOppScore: oppScore,
              bestOpponent: opponent,
              bestLeagueId: league.id,
              bestStarter: rosterPlayer.starter,
              bestSubbedOut: rosterPlayer.subbedOut,
              bestSubbedIn: rosterPlayer.subbedIn,
              bestSubbedOutMinute: subbedOutMinute,
              bestSubbedInMinute: subbedInMinute,
              bestPosAbbr: rosterPlayer.position.abbreviation,
              rawPoints,
              bestFplTackles:       fplStats?.tackles       ?? 0,
              bestFplSaves:         fplStats?.saves         ?? 0,
              bestFplGoalsConceded: fplStats?.goalsConceded ?? 0,
              bestFplCbits:         fplStats?.clearancesBlocksInterceptions ?? 0,
            })
          } else {
            existing.totalDelta += delta
            if (league.weight >= existing.bestWeight) {
              existing.bestWeight          = league.weight
              existing.bestStats           = espnStats
              existing.bestIsHome          = isHome
              existing.bestTeamScore       = teamScore
              existing.bestOppScore        = oppScore
              existing.bestOpponent        = opponent
              existing.bestLeagueId        = league.id
              existing.bestStarter         = rosterPlayer.starter
              existing.bestSubbedOut       = rosterPlayer.subbedOut
              existing.bestSubbedIn        = rosterPlayer.subbedIn
              existing.bestSubbedOutMinute = subbedOutMinute
              existing.bestSubbedInMinute  = subbedInMinute
              existing.bestPosAbbr         = rosterPlayer.position.abbreviation
              existing.rawPoints           = rawPoints
              existing.bestFplTackles       = fplStats?.tackles       ?? 0
              existing.bestFplSaves         = fplStats?.saves         ?? 0
              existing.bestFplGoalsConceded = fplStats?.goalsConceded ?? 0
              existing.bestFplCbits         = fplStats?.clearancesBlocksInterceptions ?? 0
            }
          }
          matched++
        }
      }

      if (log) console.log(`    Event ${event.id}: ${matched} PLX players matched`)
      fixturesProcessed++
    }
  }
  } // end datesToScan loop

  // Apply price updates
  let updated = 0
  let errors  = 0

  for (const [dbId, entry] of playerDeltas) {
    const dbPlayer = players.find(p => p.id === dbId)
    if (!dbPlayer) continue

    const previousPrice  = Number(dbPlayer.price)
    const newPrice       = Math.max(previousPrice * (1 + entry.totalDelta), 0.01)
    const roundedPrice   = Math.round(newPrice * 100) / 100
    const priceChange24h = Math.round((roundedPrice - previousPrice) * 100) / 100

    const { error: updateError } = await supabase
      .from('players')
      .update({
        price:            roundedPrice,
        price_change_24h: priceChange24h,
        updated_at:       new Date().toISOString(),
      })
      .eq('id', dbId)

    if (updateError) { errors++; continue }

    await supabase
      .from('price_history')
      .insert({ player_id: dbId, price: roundedPrice })

    // Performance history row
    try {
      const e          = entry
      const won        = e.bestTeamScore > e.bestOppScore
      const drew       = e.bestTeamScore === e.bestOppScore
      const resultStr  = `${e.bestTeamScore}-${e.bestOppScore} ${won ? 'W' : drew ? 'D' : 'L'}`

      await supabase.from('player_performance_history').insert({
        player_id:             dbId,
        price_before:          previousPrice,
        price_after:           roundedPrice,
        performance_delta_pct: entry.totalDelta,
        demand_delta_pct:      null,
        raw_points:            entry.rawPoints,
        competition_weight:    entry.bestWeight,
        match_data: {
            opponent:        e.bestOpponent,
            result:          resultStr,
            goals:           e.bestStats.totalGoals,
            assists:         e.bestStats.goalAssists,
            minutes:         (() => {
              if (!e.bestStarter && !e.bestSubbedIn) return 0
              if (e.bestStarter && !e.bestSubbedOut) return 90
              if (e.bestStarter) return e.bestSubbedOutMinute || 60
              return e.bestSubbedOutMinute > 0
                ? e.bestSubbedOutMinute - e.bestSubbedInMinute
                : 90 - e.bestSubbedInMinute
            })(),
            clean_sheet:     e.bestOppScore === 0,
            yellow_card:     e.bestStats.yellowCards > 0,
            red_card:        e.bestStats.redCards > 0,
            shots_on_target: e.bestStats.shotsOnTarget,
            tackles:         e.bestFplTackles,
            saves:           e.bestFplSaves,
            goals_conceded:  e.bestFplGoalsConceded,
            cbits:           e.bestFplCbits,
          },
      })
    } catch (histErr) {
      console.error(`Performance history insert failed for ${dbId}:`, histErr)
    }

    updated++
  }

  if (log) console.log(`\nPrice updates: ${updated} updated, ${errors} errors, ${fixturesProcessed} fixtures processed`)

  // Clear stale injured/suspended status for any player who appeared in a completed fixture
  if (seenPlayerIds.size > 0) {
    const idsToActivate = Array.from(seenPlayerIds).filter(id => {
      const p = players.find(pl => pl.id === id)
      return p && p.status !== 'active'
    })
    if (idsToActivate.length > 0) {
      await supabase
        .from('players')
        .update({ status: 'active' })
        .in('id', idsToActivate)
      if (log) console.log(`Status cleared: ${idsToActivate.length} players set to active`)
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
      const rawPct   = netShares * NUDGE_PER_SHARE
      const nudgePct = Math.max(-NUDGE_CAP, Math.min(NUDGE_CAP, rawPct))
      const newPrice = Math.max(Number(p.price) * (1 + nudgePct), 0.01)
      const rounded  = Math.round(newPrice * 100) / 100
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
    const anchor = Number(p.market_value ?? 0)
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

  return { updated, errors, dates: datesToScan, fixturesProcessed }
}
