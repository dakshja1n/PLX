'use client'

import { useState } from 'react'
import Image from 'next/image'
import { type ChartPoint, type Player, type Timeframe, TIMEFRAMES, changePct, formatPct, formatUSD } from '@/lib/market-data'
import { cn } from '@/lib/utils'
import { PriceChart } from './price-chart'
import { PlayerStats } from './player-stats'
import { StatusBadge } from './status-badge'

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

type PlayerDetailProps = {
  player: Player
  timeframe: Timeframe
  onTimeframeChange: (tf: Timeframe) => void
  priceHistory?: ChartPoint[]
  globalPriceRange?: [number, number]
}

export function PlayerDetail({ player, timeframe, onTimeframeChange, priceHistory, globalPriceRange }: PlayerDetailProps) {
  const [view, setView] = useState<'chart' | 'stats'>('chart')
  const pct = changePct(player)
  const pnl = player.price - player.open
  const today = new Date()
  const fmtDate = (d: Date) => `${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}`
  const yesterday = new Date(today); yesterday.setUTCDate(today.getUTCDate() - 1)
  const flatLine: ChartPoint[] = [
    { label: fmtDate(yesterday), price: player.price },
    { label: fmtDate(today),     price: player.price },
  ]
  const data: ChartPoint[] = priceHistory && priceHistory.length >= 2 ? priceHistory : flatLine

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card" aria-labelledby="player-name">

      {/* Header: name left, price right — price is the number that matters */}
      <div className="shrink-0 px-5 pt-4 pb-3 border-b border-border">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            {clubBadgeUrl(player.club) && (
              <Image
                src={clubBadgeUrl(player.club)!}
                alt={player.club}
                width={40}
                height={40}
                className="shrink-0 object-contain"
                unoptimized
              />
            )}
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
            <p className={cn('mt-1.5 font-mono text-sm tabular-nums', pct >= 0 ? 'text-gain' : 'text-loss')}>
              {pnl >= 0 ? '+' : ''}{formatUSD(pnl)}
              <span className="ml-1 opacity-70">{formatPct(pct)}</span>
            </p>
            <div className="mt-1.5 flex justify-end">
              <StatusBadge status={player.status} />
            </div>
          </div>
        </div>

        {/* Stats as a plain inline row — no boxes */}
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
        </dl>
      </div>

      {/* Chart / Stats tab switcher */}
      <div className="flex shrink-0 items-center justify-between border-b border-border px-4" role="tablist" aria-label="Player view">
        <div className="flex">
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
          <PriceChart data={data} globalDomain={globalPriceRange} />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <PlayerStats playerId={player.id} position={player.position} />
        </div>
      )}
    </section>
  )
}
