'use client'

import { useState, useMemo } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { type ChartPoint, type Holding, type Player, type ShortPosition, type Trade, formatPct, formatUSD } from '@/lib/market-data'
import { cn } from '@/lib/utils'
import { MODES, type ModeId } from './modes'
import { MoversPanel } from './movers-panel'
import { PortfolioPanel } from './portfolio-panel'
import { PriceChart } from './price-chart'

type NwTimeframe = '7D' | '1M' | '3M' | '1Y' | 'ALL'
const NW_TIMEFRAMES: { id: NwTimeframe; label: string; limit: number }[] = [
  { id: '7D',  label: '7D',  limit: 7 },
  { id: '1M',  label: '1M',  limit: 30 },
  { id: '3M',  label: '3M',  limit: 90 },
  { id: '1Y',  label: '1Y',  limit: 365 },
  { id: 'ALL', label: 'ALL', limit: Infinity },
]

type HomeHubProps = {
  players: Player[]
  holdings: Holding[]
  trades: Trade[]
  shortPositions: ShortPosition[]
  cash: number
  holdingsValue: number
  pnl24h: number
  displayName: string
  netWorthHistory: ChartPoint[]
  onModeChange: (mode: ModeId) => void
  onQuickSell: (playerId: string) => void
  onQuickCover: (playerId: string) => void
  onSelectPlayer: (id: string) => void
}

export function HomeHub({ players, holdings, trades, shortPositions, cash, holdingsValue, pnl24h, displayName, netWorthHistory, onModeChange, onQuickSell, onQuickCover, onSelectPlayer }: HomeHubProps) {
  const [nwTimeframe, setNwTimeframe] = useState<NwTimeframe>('1M')
  const netWorth = cash + holdingsValue
  const pnlPct = holdingsValue - pnl24h > 0 ? (pnl24h / (holdingsValue - pnl24h)) * 100 : 0
  const pnlPositive = pnl24h >= 0
  const gameModes = MODES.filter((m) => m.id !== 'home')

  const realisedPnl = useMemo(() => trades
    .filter(t => t.status === 'FILLED')
    .reduce((sum, t) => {
      if (t.side === 'SELL')  return sum + t.price * t.shares - t.fee
      if (t.side === 'BUY')   return sum - (t.price * t.shares / t.leverage + t.fee)
      if (t.side === 'COVER') return sum + t.price * t.shares - t.fee
      if (t.side === 'SHORT') return sum - (t.price * t.shares + t.fee)
      return sum
    }, 0), [trades])

  const nwLimit = NW_TIMEFRAMES.find(t => t.id === nwTimeframe)?.limit ?? 30
  const nwSlice = useMemo(
    () => nwLimit === Infinity ? netWorthHistory : netWorthHistory.slice(-nwLimit),
    [netWorthHistory, nwLimit],
  )

  return (
    <div className="flex h-full min-h-0 overflow-hidden">

      {/* Left — portfolio + modes */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden border-r border-border">

        {/* Top band — net worth dominant */}
        <section className="shrink-0 border-b border-border bg-card px-6 py-5" aria-label="Portfolio overview">
          <div className="flex items-end justify-between gap-8">
            <div>
              <p className="font-mono text-xs tracking-widest text-muted-foreground mb-2">NET WORTH</p>
              <p className="font-mono text-5xl font-semibold tabular-nums text-foreground leading-none">
                {formatUSD(netWorth)}
              </p>
              <p className={cn('mt-2 font-mono text-base tabular-nums', pnlPositive ? 'text-gain' : 'text-loss')}>
                {pnlPositive ? '+' : ''}{formatUSD(pnl24h)}
                <span className="ml-1.5 text-muted-foreground text-sm">{formatPct(pnlPct)} today</span>
              </p>
            </div>

            <dl className="flex items-end gap-8 font-mono pb-0.5">
              <div className="text-right">
                <dt className="text-xs tracking-widest text-muted-foreground mb-1">CASH</dt>
                <dd className="text-lg font-medium text-foreground tabular-nums">{formatUSD(cash)}</dd>
              </div>
              <div className="text-right">
                <dt className="text-xs tracking-widest text-muted-foreground mb-1">HOLDINGS</dt>
                <dd className="text-lg font-medium text-foreground tabular-nums">{formatUSD(holdingsValue)}</dd>
              </div>
              <div className="text-right">
                <dt className="text-xs tracking-widest text-muted-foreground mb-1">POSITIONS</dt>
                <dd className="text-lg font-medium text-foreground tabular-nums">{holdings.length + shortPositions.length}</dd>
              </div>
              <div className="text-right">
                <dt className="text-xs tracking-widest text-muted-foreground mb-1">REALISED P&amp;L</dt>
                <dd className={cn('text-lg font-medium tabular-nums', realisedPnl >= 0 ? 'text-gain' : 'text-loss')}>
                  {realisedPnl >= 0 ? '+' : ''}{formatUSD(realisedPnl)}
                </dd>
              </div>
            </dl>
          </div>

          {/* Net worth chart */}
          <div className="mt-4 pl-1">
            <div className="flex justify-end mb-1.5 gap-0.5">
              {NW_TIMEFRAMES.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setNwTimeframe(id)}
                  aria-pressed={nwTimeframe === id}
                  className={cn(
                    'rounded-sm px-2 py-0.5 font-mono text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    nwTimeframe === id ? 'text-foreground bg-secondary' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {nwSlice.length >= 2 ? (
              <div className="h-48">
                <PriceChart data={nwSlice} />
              </div>
            ) : (
              <div className="h-48 flex items-center justify-center rounded-md border border-border/40 bg-secondary/20">
                <p className="font-mono text-xs text-muted-foreground">Not enough data yet — chart builds over time.</p>
              </div>
            )}
          </div>
        </section>

        {/* Mode cards */}
        <section aria-label="Modes" className="shrink-0 grid grid-cols-2 gap-px border-b border-border bg-border">
          {gameModes.map((m) => {
            const Icon = m.icon
            const active = m.status === 'active'
            return (
              <article key={m.id} className="flex flex-col gap-3 bg-card px-5 py-4">
                <div className="flex items-center justify-between">
                  <div className={cn('flex size-7 items-center justify-center rounded-sm', active ? 'bg-gain/10' : 'bg-secondary')}>
                    <Icon className={cn('size-3.5', active ? 'text-gain' : 'text-muted-foreground')} aria-hidden="true" />
                  </div>
                  <span className={cn('font-mono text-[11px] font-medium tracking-widest', active ? 'text-gain' : 'text-muted-foreground/50')}>
                    {active ? 'LIVE' : m.tag ?? 'SOON'}
                  </span>
                </div>
                <div>
                  <h2 className={cn('text-base font-semibold', active ? 'text-foreground' : 'text-muted-foreground')}>{m.title}</h2>
                  <p className="mt-0.5 text-sm text-muted-foreground leading-relaxed">{m.description}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onModeChange(m.id)}
                  className={cn(
                    'mt-auto flex h-7 items-center justify-center gap-1 rounded-sm text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active
                      ? 'bg-gain text-black hover:bg-gain/90'
                      : 'border border-border text-muted-foreground/60 cursor-default',
                  )}
                  disabled={!active}
                >
                  {active ? (
                    <><span>Open</span><ArrowUpRight className="size-3" aria-hidden="true" /></>
                  ) : 'Coming soon'}
                </button>
              </article>
            )
          })}
        </section>

        {/* Portfolio table */}
        <div className="flex min-h-0 flex-1 flex-col">
          <PortfolioPanel
            players={players}
            allPlayers={players}
            holdings={holdings}
            trades={trades}
            shortPositions={shortPositions}
            onQuickSell={onQuickSell}
            onQuickCover={onQuickCover}
            title="PORTFOLIO"
          />
        </div>
      </div>

      {/* Right — movers */}
      <div className="hidden lg:flex w-72 shrink-0 flex-col p-3">
        <MoversPanel players={players} onSelect={(id) => { onSelectPlayer(id); onModeChange('spot') }} />
      </div>
    </div>
  )
}
