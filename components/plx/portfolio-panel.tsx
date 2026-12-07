'use client'

import { useState, useMemo, useEffect } from 'react'
import { Briefcase, History, TrendingDown, PieChart, Search, Download, Star, Bell, X } from 'lucide-react'
import { PieChart as RechartsPie, Pie, Cell, Tooltip, ResponsiveContainer, Legend } from 'recharts'
import { type Holding, type Player, type ShortPosition, type Trade, FEE_RATE, changePct, formatNumber, formatPct, formatUSD } from '@/lib/market-data'
import { cn } from '@/lib/utils'

type PortfolioPanelProps = {
  players: Player[]
  allPlayers: Player[]
  holdings: Holding[]
  trades: Trade[]
  shortPositions?: ShortPosition[]
  onQuickSell: (playerId: string) => void
  onQuickCover?: (playerId: string) => void
  title?: string
}

type AlertEntry = { above?: number; below?: number }
type TriggeredAlert = { playerName: string; direction: 'above' | 'below'; target: number }

const th = 'px-4 py-2 font-medium whitespace-nowrap'
const td = 'px-4 py-2 whitespace-nowrap'

const SIDE_COLOR: Record<string, string> = {
  BUY:   'bg-gain/15 text-gain',
  SELL:  'bg-loss/15 text-loss',
  SHORT: 'bg-amber-500/15 text-amber-400',
  COVER: 'bg-sky-500/15 text-sky-400',
}

function posBucket(pos: string): 'GK' | 'DEF' | 'MID' | 'FWD' {
  const p = pos.toUpperCase()
  if (p === 'GK') return 'GK'
  if (['ST','CF','SS','FWD','RW','LW','LF','RF'].some(x => p.includes(x))) return 'FWD'
  if (['CB','RB','LB','RWB','LWB','DEF'].some(x => p.includes(x))) return 'DEF'
  return 'MID'
}

const PIE_COLORS = ['#22c55e', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#f97316', '#ec4899']
const POS_COLORS: Record<string, string> = { GK: '#f59e0b', DEF: '#3b82f6', MID: '#22c55e', FWD: '#ef4444' }

export function PortfolioPanel({ players, allPlayers, holdings, trades, shortPositions = [], onQuickSell, onQuickCover, title }: PortfolioPanelProps) {
  const [tab, setTab] = useState<'holdings' | 'shorts' | 'chart' | 'audit' | 'watch'>('holdings')
  const [search, setSearch] = useState('')
  const [pieView, setPieView] = useState<'player' | 'position'>('player')
  const [auditView, setAuditView] = useState<'trades' | 'by-player'>('trades')
  const [auditPlayer, setAuditPlayer] = useState<string>('all')

  // Watchlist — persisted in localStorage
  const [watchlist, setWatchlist] = useState<Set<string>>(new Set())
  useEffect(() => {
    try {
      const raw = localStorage.getItem('plx_watchlist')
      if (raw) setWatchlist(new Set(JSON.parse(raw) as string[]))
    } catch {}
  }, [])
  const toggleWatch = (id: string) => {
    setWatchlist(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      try { localStorage.setItem('plx_watchlist', JSON.stringify([...next])) } catch {}
      return next
    })
  }

  // Price alerts — persisted in localStorage
  const [alerts, setAlerts] = useState<Record<string, AlertEntry>>({})
  const [alertPopover, setAlertPopover] = useState<string | null>(null)
  const [alertInput, setAlertInput] = useState('')
  const [alertDir, setAlertDir] = useState<'above' | 'below'>('above')
  const [triggeredAlerts, setTriggeredAlerts] = useState<TriggeredAlert[]>([])

  useEffect(() => {
    try {
      const raw = localStorage.getItem('plx_alerts')
      if (raw) setAlerts(JSON.parse(raw) as Record<string, AlertEntry>)
    } catch {}
  }, [])

  // Check alerts whenever player prices change
  useEffect(() => {
    const fired: TriggeredAlert[] = []
    const remaining: Record<string, AlertEntry> = {}
    for (const [pid, entry] of Object.entries(alerts)) {
      const p = allPlayers.find(pl => pl.id === pid)
      if (!p) { remaining[pid] = entry; continue }
      const updated: AlertEntry = {}
      if (entry.above !== undefined) {
        if (p.price >= entry.above) fired.push({ playerName: p.name, direction: 'above', target: entry.above })
        else updated.above = entry.above
      }
      if (entry.below !== undefined) {
        if (p.price <= entry.below) fired.push({ playerName: p.name, direction: 'below', target: entry.below })
        else updated.below = entry.below
      }
      if (Object.keys(updated).length > 0) remaining[pid] = updated
    }
    if (fired.length > 0) {
      setTriggeredAlerts(prev => [...prev, ...fired])
      setAlerts(remaining)
      try { localStorage.setItem('plx_alerts', JSON.stringify(remaining)) } catch {}
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allPlayers])

  const saveAlert = (playerId: string) => {
    const val = parseFloat(alertInput)
    if (!isFinite(val) || val <= 0) return
    const updated = { ...alerts, [playerId]: { ...alerts[playerId], [alertDir]: val } }
    setAlerts(updated)
    try { localStorage.setItem('plx_alerts', JSON.stringify(updated)) } catch {}
    setAlertPopover(null)
    setAlertInput('')
  }

  const removeAlert = (playerId: string) => {
    const updated = { ...alerts }
    delete updated[playerId]
    setAlerts(updated)
    try { localStorage.setItem('plx_alerts', JSON.stringify(updated)) } catch {}
  }

  const byId = new Map(players.map((p) => [p.id, p]))
  const allById = new Map(allPlayers.map((p) => [p.id, p]))

  const tabs = [
    { id: 'holdings' as const, label: 'Holdings',      icon: Briefcase,    count: holdings.length },
    { id: 'shorts'   as const, label: 'Shorts',        icon: TrendingDown, count: shortPositions.length },
    { id: 'chart'    as const, label: 'Allocation',    icon: PieChart,     count: null },
    { id: 'audit'    as const, label: 'Audit Log',     icon: History,      count: trades.length },
    { id: 'watch'    as const, label: 'Watchlist',     icon: Star,         count: watchlist.size || null },
  ]

  // P&L summary across all holdings
  const pnlSummary = useMemo(() => {
    const byPos: Record<string, { pnl: number; value: number }> = {}
    let totalPnl = 0
    let totalValue = 0
    for (const h of holdings) {
      const p = byId.get(h.playerId)
      if (!p) continue
      const value = h.shares * p.price
      const pnl = value - h.shares * h.avgPrice
      const bucket = posBucket(p.position)
      if (!byPos[bucket]) byPos[bucket] = { pnl: 0, value: 0 }
      byPos[bucket].pnl += pnl
      byPos[bucket].value += value
      totalPnl += pnl
      totalValue += value
    }
    return { totalPnl, totalValue, byPos }
  }, [holdings, byId])

  // Filtered holdings by search
  const filteredHoldings = useMemo(() => {
    if (!search.trim()) return holdings
    const q = search.toLowerCase()
    return holdings.filter(h => byId.get(h.playerId)?.name.toLowerCase().includes(q))
  }, [holdings, search, byId])

  // Pie chart data
  const pieData = useMemo(() => {
    if (pieView === 'player') {
      return holdings.map(h => {
        const p = byId.get(h.playerId)
        if (!p) return null
        return { name: p.name, value: Math.round(h.shares * p.price * 100) / 100 }
      }).filter(Boolean) as { name: string; value: number }[]
    }
    return Object.entries(pnlSummary.byPos).map(([pos, { value }]) => ({ name: pos, value: Math.round(value * 100) / 100 }))
  }, [holdings, byId, pieView, pnlSummary])

  // By-player audit grouping
  const playerAuditRows = useMemo(() => {
    const map = new Map<string, typeof trades>()
    for (const t of trades) {
      if (!map.has(t.playerId)) map.set(t.playerId, [])
      map.get(t.playerId)!.push(t)
    }
    return Array.from(map.entries()).map(([playerId, playerTrades]) => {
      const buys  = playerTrades.filter(t => t.side === 'BUY')
      const sells = playerTrades.filter(t => t.side === 'SELL')
      const sellRevenue  = sells.reduce((s, t) => s + t.price * t.shares - t.fee, 0)
      const buyCost      = buys.reduce((s, t)  => s + t.price * t.shares / (t.leverage || 1) + t.fee, 0)
      const boughtShares = buys.reduce((s, t)  => s + t.shares, 0)
      const soldShares   = sells.reduce((s, t) => s + t.shares, 0)
      const realisedCost = boughtShares > 0 ? buyCost * (soldShares / boughtShares) : 0
      const realisedPnl  = sellRevenue - realisedCost
      const held = holdings.find(h => h.playerId === playerId)?.shares ?? 0
      return { playerId, name: byId.get(playerId)?.name ?? playerId, buys: buys.length, sells: sells.length, held, realisedPnl }
    }).sort((a, b) => a.name.localeCompare(b.name))
  }, [trades, holdings, byId])

  // Audit: unique players for filter dropdown, filtered trades
  const auditPlayerOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const t of trades) {
      if (!seen.has(t.playerId)) {
        const name = byId.get(t.playerId)?.name ?? allById.get(t.playerId)?.name ?? t.playerId
        seen.set(t.playerId, name)
      }
    }
    return [{ id: 'all', name: 'All Players' }, ...Array.from(seen.entries()).map(([id, name]) => ({ id, name }))]
  }, [trades, byId, allById])

  const filteredTrades = useMemo(() =>
    auditPlayer === 'all' ? trades : trades.filter(t => t.playerId === auditPlayer),
    [trades, auditPlayer])

  // Watched players resolved from allPlayers
  const watchedPlayers = useMemo(() =>
    [...watchlist].map(id => allById.get(id)).filter(Boolean) as Player[],
    [watchlist, allById])

  const exportCSV = () => {
    const headers = ['Timestamp', 'Side', 'Player', 'Shares', 'Price', 'Fee', 'Leverage', 'Status']
    const rows = trades.map(t => [
      t.timestamp, t.side, byId.get(t.playerId)?.name ?? t.playerId,
      t.shares, t.price.toFixed(2), t.fee.toFixed(2), t.leverage ?? 1, t.status,
    ])
    const csv = [headers, ...rows].map(r => r.join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'plx_trades.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-lg border border-border bg-card" aria-label={title ?? 'Portfolio and audit trail'}>

      {/* Triggered price alert banners */}
      {triggeredAlerts.length > 0 && (
        <div className="shrink-0 flex flex-col gap-1 border-b border-border bg-amber-500/5 px-3 py-2">
          {triggeredAlerts.map((a, i) => (
            <div key={i} className="flex items-center justify-between gap-2 font-mono text-xs text-amber-400">
              <span>⚡ {a.playerName} crossed ${a.target.toFixed(2)} ({a.direction})</span>
              <button type="button" onClick={() => setTriggeredAlerts(prev => prev.filter((_, j) => j !== i))} className="text-muted-foreground hover:text-foreground">
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2" role="tablist">
        {title && (
          <h2 className="mr-3 ml-2 font-mono text-sm font-semibold tracking-widest text-foreground">{title}</h2>
        )}
        {tabs.map(({ id, label, icon: Icon, count }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`panel-${id}`}
            onClick={() => setTab(id)}
            className={cn(
              '-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-base font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              tab === id ? 'border-gain text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            {label}
            {count !== null && <span className="rounded-sm bg-secondary px-1.5 font-mono text-xs text-muted-foreground">{count}</span>}
          </button>
        ))}
      </div>

      {/* P&L summary bar — holdings tab only */}
      {tab === 'holdings' && holdings.length > 0 && (
        <div className="shrink-0 border-b border-border px-4 py-2.5 flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-sm">
          <div className="flex items-center gap-2">
            <span className="text-xs tracking-widest text-muted-foreground">TOTAL P&amp;L</span>
            <span className={cn('font-semibold tabular-nums', pnlSummary.totalPnl >= 0 ? 'text-gain' : 'text-loss')}>
              {pnlSummary.totalPnl >= 0 ? '+' : ''}{formatUSD(pnlSummary.totalPnl)}
            </span>
          </div>
          <div className="h-3 w-px bg-border" />
          {(['GK','DEF','MID','FWD'] as const).map(pos => {
            const data = pnlSummary.byPos[pos]
            if (!data) return null
            return (
              <div key={pos} className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground">{pos}</span>
                <span className={cn('tabular-nums text-xs font-medium', data.pnl >= 0 ? 'text-gain' : 'text-loss')}>
                  {data.pnl >= 0 ? '+' : ''}{formatUSD(data.pnl)}
                </span>
              </div>
            )
          })}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto [&_thead]:sticky [&_thead]:top-0 [&_thead]:bg-card">

        {tab === 'holdings' && (
          <>
            {/* Search */}
            <div className="sticky top-0 z-10 border-b border-border/60 bg-card px-3 py-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="Filter holdings…"
                  className="h-7 w-full rounded border border-input bg-background pl-7 pr-3 font-mono text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
            </div>
            <table id="panel-holdings" role="tabpanel" aria-labelledby="tab-holdings" className="w-full text-left">
              <thead>
                <tr className="border-b border-border font-mono text-xs tracking-wider text-muted-foreground">
                  <th scope="col" className={th}>PLAYER</th>
                  <th scope="col" className={cn(th, 'text-right')}>SHARES</th>
                  <th scope="col" className={cn(th, 'text-right')}>AVG COST</th>
                  <th scope="col" className={cn(th, 'text-right')}>CURRENT</th>
                  <th scope="col" className={cn(th, 'text-right')}>LEVERAGE</th>
                  <th scope="col" className={cn(th, 'text-right')}>LIQ. PRICE</th>
                  <th scope="col" className={cn(th, 'text-right')}>UNREALIZED P&amp;L</th>
                  <th scope="col" className={cn(th, 'text-right')}>BREAK-EVEN</th>
                  <th scope="col" className={cn(th, 'text-right')}>ACTION</th>
                </tr>
              </thead>
              <tbody className="font-mono text-base">
                {filteredHoldings.map((h) => {
                  const p = byId.get(h.playerId)
                  if (!p) return null
                  const value = h.shares * p.price
                  const pnl = value - h.shares * h.avgPrice
                  const pnlPct = ((p.price - h.avgPrice) / h.avgPrice) * 100
                  const nearLiq = h.liquidationPrice > 0 && p.price <= h.liquidationPrice * 1.15
                  const breakEven = h.avgPrice * (1 + FEE_RATE) / (1 - FEE_RATE)
                  return (
                    <tr key={h.playerId} className={cn('border-b border-border/60 last:border-0', nearLiq && 'bg-amber-500/5 shadow-[inset_2px_0_0_0_theme(colors.amber.500)]')}>
                      <td className={cn(td, 'font-sans font-medium text-foreground')}>
                        <div className="flex items-center gap-1.5">
                          <button type="button" onClick={() => toggleWatch(h.playerId)} title={watchlist.has(h.playerId) ? 'Remove from watchlist' : 'Add to watchlist'} className="shrink-0 focus-visible:outline-none">
                            <Star className={cn('size-3.5', watchlist.has(h.playerId) ? 'fill-amber-400 text-amber-400' : 'text-muted-foreground/40 hover:text-amber-400')} />
                          </button>
                          {p.name}
                        </div>
                      </td>
                      <td className={cn(td, 'text-right tabular-nums')}>{h.shares}</td>
                      <td className={cn(td, 'text-right tabular-nums text-muted-foreground')}>{formatNumber(h.avgPrice)}</td>
                      <td className={cn(td, 'text-right tabular-nums')}>{formatNumber(p.price)}</td>
                      <td className={cn(td, 'text-right tabular-nums')}>
                        {h.leverage > 1 ? (
                          <span className="text-amber-400">{h.leverage}×</span>
                        ) : '1×'}
                      </td>
                      <td className={cn(td, 'text-right tabular-nums')}>
                        {h.liquidationPrice > 0 ? (
                          <>
                            <span className="text-loss">{formatUSD(h.liquidationPrice)}</span>
                            {nearLiq && <span className="ml-1.5 rounded-sm bg-amber-500/20 px-1 py-0.5 font-mono text-[11px] font-bold text-amber-400">NEAR LIQ</span>}
                          </>
                        ) : '—'}
                      </td>
                      <td className={cn(td, 'text-right tabular-nums', pnl >= 0 ? 'text-gain' : 'text-loss')}>
                        {pnl >= 0 ? '+' : '-'}{formatUSD(Math.abs(pnl))} / {formatPct(pnlPct)}
                      </td>
                      <td className={cn(td, 'text-right tabular-nums', p.price > breakEven ? 'text-gain' : 'text-loss')}>
                        {formatUSD(breakEven)}
                      </td>
                      <td className={cn(td, 'text-right')}>
                        <button
                          type="button"
                          onClick={() => onQuickSell(h.playerId)}
                          className="rounded-sm border border-loss/40 bg-loss/10 px-3 py-1 font-sans text-sm font-semibold text-loss transition-colors hover:bg-loss/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Sell
                        </button>
                      </td>
                    </tr>
                  )
                })}
                {filteredHoldings.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center font-sans text-base text-muted-foreground">
                      {holdings.length === 0 ? 'No open positions. Buy shares from the order ticket to get started.' : 'No holdings match your search.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </>
        )}

        {tab === 'shorts' && (
          <table id="panel-shorts" role="tabpanel" aria-labelledby="tab-shorts" className="w-full text-left">
            <thead>
              <tr className="border-b border-border font-mono text-xs tracking-wider text-muted-foreground">
                <th scope="col" className={th}>PLAYER</th>
                <th scope="col" className={cn(th, 'text-right')}>SHARES</th>
                <th scope="col" className={cn(th, 'text-right')}>OPEN PRICE</th>
                <th scope="col" className={cn(th, 'text-right')}>CURRENT</th>
                <th scope="col" className={cn(th, 'text-right')}>LIQ. PRICE</th>
                <th scope="col" className={cn(th, 'text-right')}>UNREALIZED P&amp;L</th>
                <th scope="col" className={cn(th, 'text-right')}>ACTION</th>
              </tr>
            </thead>
            <tbody className="font-mono text-base">
              {shortPositions.map((s) => {
                const p = byId.get(s.playerId)
                if (!p) return null
                const pnl = (s.openPrice - p.price) * s.shares
                const pnlPct = ((s.openPrice - p.price) / s.openPrice) * 100
                const nearLiq = p.price >= s.liquidationPrice * 0.85
                return (
                  <tr key={s.id} className={cn('border-b border-border/60 last:border-0', nearLiq && 'bg-amber-500/5 shadow-[inset_2px_0_0_0_theme(colors.amber.500)]')}>
                    <td className={cn(td, 'font-sans font-medium text-foreground')}>{p.name}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{s.shares}</td>
                    <td className={cn(td, 'text-right tabular-nums text-muted-foreground')}>{formatNumber(s.openPrice)}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{formatNumber(p.price)}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>
                      <span className="text-loss">{formatUSD(s.liquidationPrice)}</span>
                      {nearLiq && <span className="ml-1.5 rounded-sm bg-amber-500/20 px-1 py-0.5 font-mono text-[11px] font-bold text-amber-400">NEAR LIQ</span>}
                    </td>
                    <td className={cn(td, 'text-right tabular-nums', pnl >= 0 ? 'text-gain' : 'text-loss')}>
                      {pnl >= 0 ? '+' : '-'}{formatUSD(Math.abs(pnl))} / {formatPct(pnlPct)}
                    </td>
                    <td className={cn(td, 'text-right')}>
                      <button
                        type="button"
                        onClick={() => onQuickCover?.(s.playerId)}
                        className="rounded-sm border border-sky-500/40 bg-sky-500/10 px-3 py-1 font-sans text-sm font-semibold text-sky-400 transition-colors hover:bg-sky-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        Cover
                      </button>
                    </td>
                  </tr>
                )
              })}
              {shortPositions.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center font-sans text-base text-muted-foreground">
                    No open short positions.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {tab === 'chart' && (
          <div id="panel-chart" role="tabpanel" aria-labelledby="tab-chart" className="flex flex-col gap-4 p-4">
            {holdings.length === 0 ? (
              <p className="py-8 text-center text-base text-muted-foreground">No holdings to display.</p>
            ) : (
              <>
                {/* Toggle */}
                <div className="flex gap-1 self-start rounded-md border border-border p-0.5">
                  {(['player', 'position'] as const).map(v => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setPieView(v)}
                      className={cn(
                        'rounded-sm px-3 py-1 font-mono text-xs font-medium transition-colors capitalize',
                        pieView === v ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {v}
                    </button>
                  ))}
                </div>

                <div className="h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <RechartsPie>
                      <Pie
                        data={pieData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius="45%"
                        outerRadius="70%"
                        paddingAngle={2}
                        isAnimationActive={false}
                      >
                        {pieData.map((entry, i) => (
                          <Cell
                            key={entry.name}
                            fill={pieView === 'position' ? POS_COLORS[entry.name] ?? PIE_COLORS[i % PIE_COLORS.length] : PIE_COLORS[i % PIE_COLORS.length]}
                          />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={{ background: '#0c1120', border: '1px solid #1a2235', borderRadius: 4, fontFamily: 'var(--font-geist-mono)', fontSize: 12 }}
                        itemStyle={{ color: '#e2e8f0' }}
                        formatter={(v: unknown) => [formatUSD(Number(v)), 'Value']}
                      />
                      <Legend
                        iconType="circle"
                        iconSize={8}
                        formatter={(value) => <span style={{ color: '#8899b4', fontSize: 12, fontFamily: 'var(--font-geist-mono)' }}>{value}</span>}
                      />
                    </RechartsPie>
                  </ResponsiveContainer>
                </div>

                {/* Position breakdown table */}
                {pieView === 'position' && (
                  <div className="border border-border rounded-md overflow-hidden">
                    <table className="w-full font-mono text-sm">
                      <thead>
                        <tr className="border-b border-border text-xs tracking-wider text-muted-foreground">
                          <th className="px-4 py-2 text-left font-medium">POSITION</th>
                          <th className="px-4 py-2 text-right font-medium">VALUE</th>
                          <th className="px-4 py-2 text-right font-medium">P&amp;L</th>
                          <th className="px-4 py-2 text-right font-medium">SHARE</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(['GK','DEF','MID','FWD'] as const).map(pos => {
                          const data = pnlSummary.byPos[pos]
                          if (!data) return null
                          const share = pnlSummary.totalValue > 0 ? (data.value / pnlSummary.totalValue) * 100 : 0
                          return (
                            <tr key={pos} className="border-b border-border/60 last:border-0">
                              <td className="px-4 py-2">
                                <span className="inline-flex size-2 rounded-full mr-2" style={{ background: POS_COLORS[pos] }} />
                                {pos}
                              </td>
                              <td className="px-4 py-2 text-right tabular-nums">{formatUSD(data.value)}</td>
                              <td className={cn('px-4 py-2 text-right tabular-nums', data.pnl >= 0 ? 'text-gain' : 'text-loss')}>
                                {data.pnl >= 0 ? '+' : ''}{formatUSD(data.pnl)}
                              </td>
                              <td className="px-4 py-2 text-right tabular-nums text-muted-foreground">{share.toFixed(1)}%</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {tab === 'audit' && (
          <>
            {/* Audit controls */}
            <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border/60 bg-card px-3 py-2">
              <div className="flex gap-1">
                {(['trades', 'by-player'] as const).map(v => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setAuditView(v)}
                    className={cn(
                      'rounded-sm px-2.5 py-0.5 font-mono text-xs font-semibold transition-colors',
                      auditView === v ? 'bg-foreground text-background' : 'bg-secondary text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {v === 'trades' ? 'Trades' : 'By Player'}
                  </button>
                ))}
              </div>
              {auditView === 'trades' && (
                <select
                  value={auditPlayer}
                  onChange={e => setAuditPlayer(e.target.value)}
                  className="h-6 rounded border border-input bg-background px-1.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {auditPlayerOptions.map(opt => (
                    <option key={opt.id} value={opt.id}>{opt.name}</option>
                  ))}
                </select>
              )}
              {trades.length > 0 && (
                <button
                  type="button"
                  onClick={exportCSV}
                  className="ml-auto flex items-center gap-1 rounded-sm border border-border/60 bg-secondary px-2 py-0.5 font-mono text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <Download className="size-3" />
                  Export CSV
                </button>
              )}
            </div>

            {auditView === 'trades' ? (
              <table id="panel-audit" role="tabpanel" aria-labelledby="tab-audit" className="w-full text-left">
                <thead>
                  <tr className="border-b border-border font-mono text-xs tracking-wider text-muted-foreground">
                    <th scope="col" className={th}>TIMESTAMP</th>
                    <th scope="col" className={th}>TYPE</th>
                    <th scope="col" className={th}>PLAYER</th>
                    <th scope="col" className={cn(th, 'text-right')}>SHARES</th>
                    <th scope="col" className={cn(th, 'text-right')}>PRICE</th>
                    <th scope="col" className={cn(th, 'text-right')}>LEVERAGE</th>
                    <th scope="col" className={cn(th, 'text-right')}>FEE</th>
                    <th scope="col" className={cn(th, 'text-right')}>STATUS</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-base">
                  {filteredTrades.map((t) => (
                    <tr key={t.id} className="border-b border-border/60 last:border-0">
                      <td className={cn(td, 'text-sm text-muted-foreground tabular-nums')}>{t.timestamp}</td>
                      <td className={td}>
                        <span className={cn('rounded-sm px-1.5 py-0.5 text-xs font-bold', SIDE_COLOR[t.side] ?? 'bg-secondary text-foreground')}>
                          {t.side}
                        </span>
                      </td>
                      <td className={cn(td, 'font-sans text-foreground')}>{byId.get(t.playerId)?.name ?? allById.get(t.playerId)?.name ?? t.playerId}</td>
                      <td className={cn(td, 'text-right tabular-nums')}>{t.shares}</td>
                      <td className={cn(td, 'text-right tabular-nums')}>{formatUSD(t.price)}</td>
                      <td className={cn(td, 'text-right tabular-nums')}>
                        {(t.leverage ?? 1) > 1 ? <span className="text-amber-400">{t.leverage}×</span> : '1×'}
                      </td>
                      <td className={cn(td, 'text-right tabular-nums text-muted-foreground')}>{formatUSD(t.fee)}</td>
                      <td className={cn(td, 'text-right')}>
                        <span className="text-xs font-semibold tracking-wider text-gain">{t.status}</span>
                      </td>
                    </tr>
                  ))}
                  {filteredTrades.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center font-sans text-base text-muted-foreground">
                        {trades.length === 0 ? 'No trades yet.' : 'No trades for this player.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-border font-mono text-xs tracking-wider text-muted-foreground">
                    <th scope="col" className={th}>PLAYER</th>
                    <th scope="col" className={cn(th, 'text-right')}>BUYS</th>
                    <th scope="col" className={cn(th, 'text-right')}>SELLS</th>
                    <th scope="col" className={cn(th, 'text-right')}>HELD</th>
                    <th scope="col" className={cn(th, 'text-right')}>REALISED P&amp;L</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-base">
                  {playerAuditRows.map(row => (
                    <tr key={row.playerId} className="border-b border-border/60 last:border-0">
                      <td className={cn(td, 'font-sans font-medium text-foreground')}>{row.name}</td>
                      <td className={cn(td, 'text-right tabular-nums text-muted-foreground')}>{row.buys}</td>
                      <td className={cn(td, 'text-right tabular-nums text-muted-foreground')}>{row.sells}</td>
                      <td className={cn(td, 'text-right tabular-nums text-muted-foreground')}>{row.held}</td>
                      <td className={cn(td, 'text-right tabular-nums', row.realisedPnl >= 0 ? 'text-gain' : row.realisedPnl < 0 ? 'text-loss' : 'text-muted-foreground')}>
                        {row.realisedPnl === 0 ? '—' : `${row.realisedPnl >= 0 ? '+' : ''}${formatUSD(row.realisedPnl)}`}
                      </td>
                    </tr>
                  ))}
                  {playerAuditRows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center font-sans text-base text-muted-foreground">
                        No trades yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </>
        )}

        {tab === 'watch' && (
          <div id="panel-watch" role="tabpanel" aria-labelledby="tab-watch">
            {watchedPlayers.length === 0 ? (
              <p className="px-4 py-8 text-center font-sans text-base text-muted-foreground">
                No players starred. Click the ★ next to any holding to add it to your watchlist.
              </p>
            ) : (
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-border font-mono text-xs tracking-wider text-muted-foreground">
                    <th scope="col" className={th}>PLAYER</th>
                    <th scope="col" className={cn(th, 'text-right')}>PRICE</th>
                    <th scope="col" className={cn(th, 'text-right')}>24H</th>
                    <th scope="col" className={cn(th, 'text-right')}>ALERT</th>
                    <th scope="col" className={cn(th, 'text-right')}>ACTION</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-base">
                  {watchedPlayers.map(p => {
                    const pct = changePct(p)
                    const alert = alerts[p.id]
                    return (
                      <tr key={p.id} className="border-b border-border/60 last:border-0 relative">
                        <td className={cn(td, 'font-sans font-medium text-foreground')}>{p.name}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{formatNumber(p.price)}</td>
                        <td className={cn(td, 'text-right tabular-nums', pct >= 0 ? 'text-gain' : 'text-loss')}>
                          {formatPct(pct)}
                        </td>
                        <td className={cn(td, 'text-right')}>
                          {alert ? (
                            <div className="flex items-center justify-end gap-1">
                              {alert.above !== undefined && <span className="rounded-sm bg-gain/10 px-1.5 py-0.5 text-xs text-gain">↑ ${alert.above.toFixed(2)}</span>}
                              {alert.below !== undefined && <span className="rounded-sm bg-loss/10 px-1.5 py-0.5 text-xs text-loss">↓ ${alert.below.toFixed(2)}</span>}
                              <button type="button" onClick={() => removeAlert(p.id)} className="ml-0.5 text-muted-foreground hover:text-loss focus-visible:outline-none" aria-label="Remove alert">
                                <X className="size-3" />
                              </button>
                            </div>
                          ) : (
                            <div className="relative flex justify-end">
                              <button
                                type="button"
                                onClick={() => { setAlertPopover(alertPopover === p.id ? null : p.id); setAlertInput(''); setAlertDir('above') }}
                                className={cn(
                                  'flex items-center gap-1 rounded-sm border px-2 py-0.5 font-mono text-xs transition-colors focus-visible:outline-none',
                                  alertPopover === p.id ? 'border-amber-500/40 bg-amber-500/10 text-amber-400' : 'border-border text-muted-foreground hover:text-foreground',
                                )}
                              >
                                <Bell className="size-3" />
                                Set alert
                              </button>
                              {alertPopover === p.id && (
                                <div className="absolute right-0 top-full z-50 mt-1 w-52 rounded-md border border-border bg-card p-3 shadow-lg">
                                  <div className="flex gap-1 mb-2">
                                    {(['above', 'below'] as const).map(d => (
                                      <button
                                        key={d}
                                        type="button"
                                        onClick={() => setAlertDir(d)}
                                        className={cn(
                                          'flex-1 rounded-sm py-0.5 font-mono text-xs font-semibold transition-colors',
                                          alertDir === d ? 'bg-foreground text-background' : 'bg-secondary text-muted-foreground hover:text-foreground',
                                        )}
                                      >
                                        {d === 'above' ? '↑ Above' : '↓ Below'}
                                      </button>
                                    ))}
                                  </div>
                                  <div className="flex gap-1">
                                    <div className="relative flex-1">
                                      <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 font-mono text-sm text-muted-foreground">$</span>
                                      <input
                                        autoFocus
                                        type="number"
                                        min="0"
                                        step="0.1"
                                        value={alertInput}
                                        onChange={e => setAlertInput(e.target.value)}
                                        onKeyDown={e => { if (e.key === 'Enter') saveAlert(p.id) }}
                                        placeholder="0.00"
                                        className="h-7 w-full rounded border border-input bg-background pl-5 pr-2 font-mono text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                      />
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => saveAlert(p.id)}
                                      className="rounded-sm bg-gain px-2 py-0.5 font-mono text-xs font-semibold text-black hover:bg-gain/90 focus-visible:outline-none"
                                    >
                                      Save
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className={cn(td, 'text-right')}>
                          <button
                            type="button"
                            onClick={() => toggleWatch(p.id)}
                            className="rounded-sm border border-border/60 bg-secondary px-2 py-0.5 font-mono text-xs text-muted-foreground transition-colors hover:text-loss focus-visible:outline-none"
                          >
                            Unstar
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

      </div>
    </section>
  )
}
