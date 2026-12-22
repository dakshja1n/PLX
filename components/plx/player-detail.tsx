'use client'

import { useState, useRef, useEffect } from 'react'
import Image from 'next/image'
import { GitCompare, X } from 'lucide-react'
import { type ChartPoint, type Player, type PerformanceHistoryRow, type Timeframe, TIMEFRAMES, formatPct, formatUSD } from '@/lib/market-data'
import { cn } from '@/lib/utils'
import { PriceChart } from './price-chart'
import { PlayerStats } from './player-stats'
import { StatusBadge } from './status-badge'
import { fetchPlayerPerformanceHistory } from '@/lib/supabase/queries'

const CLUB_FPL_CODE: Record<string, number> = {
  'Arsenal': 3, 'Aston Villa': 7, 'Brentford': 94,
  'Brighton & Hove Albion': 36, 'Brighton': 36,
  'Chelsea': 8, 'Coventry City': 9, 'Crystal Palace': 31,
  'Everton': 11, 'Fulham': 54, 'Hull City': 88, 'Ipswich Town': 40,
  'Leeds United': 2, 'Leeds': 2,
  'Liverpool': 14,
  'Manchester City': 43, 'Man City': 43,
  'Manchester United': 1, 'Man Utd': 1,
  'Newcastle United': 4, 'Newcastle': 4,
  "Nottingham Forest": 17, "Nott'm Forest": 17,
  'AFC Bournemouth': 91, 'Bournemouth': 91,
  'Tottenham Hotspur': 6, 'Spurs': 6,
  'Sunderland': 56,
}

function clubBadgeUrl(club: string): string | null {
  const code = CLUB_FPL_CODE[club]
  if (!code) return null
  return `https://resources.premierleague.com/premierleague/badges/t${code}.png`
}

type NextFixture = { opponent: string; isHome: boolean; difficulty: number } | null

type FplTeam = { id: number; name: string; short_name: string }
type FplFixture = { team_h: number; team_a: number; team_h_difficulty: number; team_a_difficulty: number; event: number | null; finished: boolean }

// Map DB club names → FPL team id (FPL 2026/27 season)
const DB_CLUB_TO_FPL_ID: Record<string, number> = {
  'Arsenal': 1, 'Aston Villa': 2, 'AFC Bournemouth': 3, 'Brentford': 4,
  'Brighton & Hove Albion': 5, 'Chelsea': 6, 'Coventry City': 7, 'Crystal Palace': 8,
  'Everton': 9, 'Fulham': 10, 'Hull City': 11, 'Ipswich Town': 12,
  'Leeds United': 13, 'Liverpool': 14, 'Manchester City': 15, 'Manchester United': 16,
  'Newcastle United': 17, "Nottingham Forest": 18, 'Tottenham Hotspur': 19, 'Sunderland': 20,
}

let allFixturesCache: FplFixture[] | null = null
let allFixturesPromise: Promise<FplFixture[]> | null = null

let teamsCache: FplTeam[] | null = null
let teamsPromise: Promise<FplTeam[]> | null = null

async function getFplTeams(): Promise<FplTeam[]> {
  if (teamsCache) return teamsCache
  if (!teamsPromise) {
    teamsPromise = fetch('/api/fpl-teams')
      .then(r => r.json())
      .then((data: { teams: FplTeam[] }) => {
        teamsCache = data.teams
        return data.teams
      })
  }
  return teamsPromise
}

async function getAllFixtures(): Promise<FplFixture[]> {
  if (allFixturesCache) return allFixturesCache
  if (!allFixturesPromise) {
    allFixturesPromise = fetch('/api/fpl-fixtures')
      .then(r => r.json())
      .then((data: FplFixture[]) => {
        allFixturesCache = data
        return data
      })
  }
  return allFixturesPromise
}


type PlayerDetailProps = {
  player: Player
  timeframe: Timeframe
  onTimeframeChange: (tf: Timeframe) => void
  priceHistory?: ChartPoint[]
  globalPriceRange?: [number, number]
  allPlayers?: Player[]
  comparePlayer?: Player
  comparePriceHistory?: ChartPoint[]
  onCompareSelect?: (id: string | null) => void
}

export function PlayerDetail({
  player, timeframe, onTimeframeChange, priceHistory, globalPriceRange,
  allPlayers, comparePlayer, comparePriceHistory, onCompareSelect,
}: PlayerDetailProps) {
  const [view, setView] = useState<'chart' | 'stats'>('chart')
  const [compareOpen, setCompareOpen] = useState(false)
  const [compareQuery, setCompareQuery] = useState('')
  const [nextFixtures, setNextFixtures] = useState<NextFixture[]>([])
  const [formHistory, setFormHistory] = useState<PerformanceHistoryRow[]>([])
  const searchRef = useRef<HTMLDivElement>(null)
  const fixtureCache = useRef<Map<string, NextFixture[]>>(new Map())

  // GW change: price movement from last non-benched performance row (pure performance, no demand)
  const lastGwRow = formHistory[0]
  const gwPct = lastGwRow
    ? ((Number(lastGwRow.price_after) - Number(lastGwRow.price_before)) / Number(lastGwRow.price_before)) * 100
    : null
  const gwPnl = lastGwRow ? Number(lastGwRow.price_after) - Number(lastGwRow.price_before) : null

  const today = new Date()
  const fmtDate = (d: Date) => `${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}`
  const yesterday = new Date(today); yesterday.setUTCDate(today.getUTCDate() - 1)
  const flatLine: ChartPoint[] = [
    { label: fmtDate(yesterday), price: player.price },
    { label: fmtDate(today),     price: player.price },
  ]
  const data: ChartPoint[] = priceHistory && priceHistory.length >= 2 ? priceHistory : flatLine

  useEffect(() => {
    const club = player.club
    if (fixtureCache.current.has(club)) {
      setNextFixtures(fixtureCache.current.get(club)!)
      return
    }
    setNextFixtures([])
    Promise.all([getFplTeams(), getAllFixtures()]).then(([teams, allFixtures]) => {
      const fplId = DB_CLUB_TO_FPL_ID[player.club]
      if (!fplId) { fixtureCache.current.set(club, []); return }
      // Get next 3 upcoming fixtures for this team sorted by event number
      const upcoming = allFixtures
        .filter(f => !f.finished && f.event !== null && (f.team_h === fplId || f.team_a === fplId))
        .sort((a, b) => (a.event ?? 0) - (b.event ?? 0))
        .slice(0, 3)
      const result: NextFixture[] = upcoming.map(fix => {
        const isHome = fix.team_h === fplId
        const oppId = isHome ? fix.team_a : fix.team_h
        const opp = teams.find(t => t.id === oppId)
        const difficulty = isHome ? fix.team_h_difficulty : fix.team_a_difficulty
        return opp ? { opponent: opp.short_name, isHome, difficulty } : null
      }).filter(Boolean) as NextFixture[]
      fixtureCache.current.set(club, result)
      setNextFixtures(result)
    }).catch(() => { fixtureCache.current.set(player.club, []) })
  }, [player.club])

  useEffect(() => {
    fetchPlayerPerformanceHistory(player.id, 10)
      .then(rows => setFormHistory(rows.filter(r => !r.match_data?.benched).slice(0, 5)))
      .catch(() => {})
  }, [player.id])

  // Click-outside to close compare dropdown
  useEffect(() => {
    if (!compareOpen) return
    const handler = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setCompareOpen(false)
        setCompareQuery('')
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [compareOpen])

  const compareResults = compareOpen && compareQuery.trim()
    ? (allPlayers ?? [])
        .filter(p => p.id !== player.id && p.name.toLowerCase().includes(compareQuery.toLowerCase()))
        .slice(0, 8)
    : []

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card" aria-labelledby="player-name">

      {/* Header */}
      <div className="shrink-0 px-5 pt-4 pb-3 border-b border-border">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            {/* Player photo + club badge side by side */}
            <div className="flex shrink-0 items-center gap-2">
              <div className="w-11 h-14 rounded bg-secondary overflow-hidden flex items-center justify-center">
                {player.fplCode ? (
                  <img
                    src={`https://resources.premierleague.com/premierleague/photos/players/110x140/p${player.fplCode}.png`}
                    alt={player.name}
                    width={44}
                    height={56}
                    className="w-full h-full object-cover object-top"
                    onError={(e) => {
                      const el = e.currentTarget
                      el.style.display = 'none'
                      const fallback = el.nextElementSibling as HTMLElement | null
                      if (fallback) fallback.style.display = 'flex'
                    }}
                  />
                ) : null}
                <span
                  className="text-xs font-semibold text-muted-foreground"
                  style={{ display: player.fplCode ? 'none' : 'flex' }}
                >
                  {player.name.split(' ').map(w => w[0]).slice(0, 2).join('')}
                </span>
              </div>
              {clubBadgeUrl(player.club) && (
                <Image
                  src={clubBadgeUrl(player.club)!}
                  alt={player.club}
                  width={44}
                  height={44}
                  className="object-contain"
                  unoptimized
                />
              )}
            </div>
            <div className="min-w-0 pt-0.5">
              <h2 id="player-name" className="text-lg font-semibold text-foreground leading-tight">
                {player.name}
              </h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {player.club}
                <span className="mx-1.5 text-border">·</span>
                {player.position}
                <span className="mx-1.5 text-border">·</span>
                <span className="font-mono">{player.tickerName}</span>
              </p>
            </div>
          </div>

          <div className="text-right shrink-0">
            <p className="font-mono text-3xl font-semibold text-foreground tabular-nums leading-none">
              {formatUSD(player.price)}
            </p>
            {gwPct !== null && gwPnl !== null ? (
              <p className={cn('mt-1.5 font-mono text-sm tabular-nums', gwPct >= 0 ? 'text-gain' : 'text-loss')}>
                {gwPnl >= 0 ? '+' : ''}{formatUSD(gwPnl)}
                <span className="ml-1 opacity-70">{formatPct(gwPct)}</span>
                <span className="ml-1 text-muted-foreground text-xs">GW</span>
              </p>
            ) : (
              <p className="mt-1.5 font-mono text-sm tabular-nums text-muted-foreground">—</p>
            )}
            <div className="mt-1.5 flex justify-end">
              <StatusBadge status={player.status} />
            </div>
          </div>
        </div>

        <dl className="mt-3 flex items-center gap-5 font-mono text-sm">
          <div>
            <dt className="text-[11px] tracking-widest text-muted-foreground">MKT VALUE</dt>
            <dd className="mt-0.5 font-medium text-foreground">${(player.marketValue / 1_000_000).toFixed(0)}M</dd>
          </div>
          <div className="h-3 w-px bg-border" aria-hidden="true" />
          <div>
            <dt className="text-[11px] tracking-widest text-muted-foreground">CLUB</dt>
            <dd className="mt-0.5 font-medium text-foreground">{player.club}</dd>
          </div>
          <div className="h-3 w-px bg-border" aria-hidden="true" />
          <div>
            <dt className="text-[11px] tracking-widest text-muted-foreground">NAT.</dt>
            <dd className="mt-0.5 font-medium text-foreground">{player.nationality}</dd>
          </div>
          {player.marketValue > 0 && (() => {
            const anchor = player.marketValue / 1_000_000
            const baselinePct = (player.price - anchor) / anchor * 100
            return (
              <>
                <div className="h-3 w-px bg-border" aria-hidden="true" />
                <div>
                  <dt className="text-[11px] tracking-widest text-muted-foreground">VS BASELINE</dt>
                  <dd className={cn('mt-0.5 font-medium tabular-nums', baselinePct >= 0 ? 'text-gain' : 'text-loss')}>
                    {baselinePct >= 0 ? '+' : ''}{baselinePct.toFixed(1)}%
                  </dd>
                </div>
              </>
            )
          })()}
          <div className="h-3 w-px bg-border" aria-hidden="true" />
          <div>
            <dt className="text-[11px] tracking-widest text-muted-foreground mb-1">FIXTURES</dt>
            <dd>
              {nextFixtures.length === 0 ? (
                <span className="font-mono text-sm text-muted-foreground">—</span>
              ) : (
                <div className="flex gap-1">
                  {nextFixtures.map((fix, i) => {
                    if (!fix) return null
                    const bg = fix.difficulty <= 2 ? 'bg-gain/20 text-gain' : fix.difficulty === 3 ? 'bg-amber-500/20 text-amber-400' : 'bg-loss/20 text-loss'
                    return (
                      <div key={i} className={cn('flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold', bg)}>
                        <span>{fix.isHome ? '⌂' : '✈'}</span>
                        <span>{fix.opponent}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </dd>
          </div>
          <div className="h-3 w-px bg-border" aria-hidden="true" />
          <div>
            <dt className="text-[11px] tracking-widest text-muted-foreground">FORM</dt>
            <dd className="mt-0.5 font-medium tabular-nums">
              {formHistory.length === 0 ? (
                <span className="text-muted-foreground">—</span>
              ) : (() => {
                const avg = formHistory.reduce((s, r) => s + r.performance_delta_pct, 0) / formHistory.length
                return (
                  <div className="flex flex-col gap-0.5">
                    <span className={cn('font-mono text-sm', avg >= 0 ? 'text-gain' : 'text-loss')}>
                      {avg >= 0 ? '+' : ''}{avg.toFixed(2)}%
                    </span>
                    <div className="flex gap-0.5">
                      {formHistory.map((r, i) => (
                        <span
                          key={i}
                          className={cn('inline-block size-1.5 rounded-full', r.performance_delta_pct > 0 ? 'bg-gain' : r.performance_delta_pct < 0 ? 'bg-loss' : 'bg-muted-foreground/40')}
                        />
                      ))}
                    </div>
                  </div>
                )
              })()}
            </dd>
          </div>
        </dl>
      </div>

      {/* Chart / Stats tab switcher */}
      <div className="flex shrink-0 items-center justify-between border-b border-border px-4" role="tablist" aria-label="Player view">
        <div className="flex items-center gap-2">
          {(['chart', 'stats'] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn(
                'relative flex h-9 items-center px-3 font-mono text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring capitalize',
                view === v
                  ? 'text-foreground after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[1.5px] after:bg-gain'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {v}
            </button>
          ))}

          {/* Compare controls — only on chart tab */}
          {view === 'chart' && onCompareSelect && (
            <div className="relative" ref={searchRef}>
              {comparePlayer ? (
                <span className="inline-flex items-center gap-1 rounded-sm border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-xs text-amber-400">
                  vs {comparePlayer.tickerName}
                  <button
                    type="button"
                    onClick={() => { onCompareSelect(null); setCompareOpen(false); setCompareQuery('') }}
                    className="ml-0.5 hover:text-amber-200 focus-visible:outline-none"
                    aria-label="Remove compare"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setCompareOpen(o => !o)}
                  className={cn(
                    'flex items-center gap-1 rounded-sm border px-2 py-0.5 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    compareOpen
                      ? 'border-gain/40 bg-gain/10 text-gain'
                      : 'border-border text-muted-foreground hover:text-foreground',
                  )}
                >
                  <GitCompare className="size-3" />
                  Compare
                </button>
              )}

              {/* Search dropdown */}
              {compareOpen && !comparePlayer && (
                <div className="absolute left-0 top-full z-50 mt-1 w-64 rounded-md border border-border bg-card shadow-lg">
                  <div className="p-2 border-b border-border">
                    <input
                      autoFocus
                      type="search"
                      value={compareQuery}
                      onChange={e => setCompareQuery(e.target.value)}
                      placeholder="Search player…"
                      className="h-7 w-full rounded border border-input bg-background px-2 font-mono text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                  {compareResults.length > 0 ? (
                    <ul className="max-h-48 overflow-y-auto py-1">
                      {compareResults.map(p => (
                        <li key={p.id}>
                          <button
                            type="button"
                            onClick={() => { onCompareSelect(p.id); setCompareOpen(false); setCompareQuery('') }}
                            className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-accent focus-visible:outline-none"
                          >
                            <span className="font-sans text-sm text-foreground truncate">{p.name}</span>
                            <span className="shrink-0 font-mono text-xs text-muted-foreground">{p.tickerName}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : compareQuery.trim() ? (
                    <p className="px-3 py-2 font-mono text-xs text-muted-foreground">No players found.</p>
                  ) : (
                    <p className="px-3 py-2 font-mono text-xs text-muted-foreground">Start typing a name…</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Timeframe selector — only visible on chart tab */}
        {view === 'chart' && (
          <div className="flex gap-0.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => onTimeframeChange(tf)}
                aria-pressed={tf === timeframe}
                className={cn(
                  'rounded-sm px-2 py-1 font-mono text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  tf === timeframe
                    ? 'text-foreground bg-secondary'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {tf}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Content — chart or stats */}
      {view === 'chart' ? (
        <div className="flex min-h-0 flex-1 px-1 pt-1 pb-2">
          <PriceChart
            data={data}
            globalDomain={comparePlayer ? undefined : globalPriceRange}
            compareData={comparePriceHistory}
            compareLabel={comparePlayer?.tickerName}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <PlayerStats playerId={player.id} position={player.position} />
        </div>
      )}
    </section>
  )
}
