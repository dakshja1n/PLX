'use client'

import { useEffect, useState } from 'react'
import { type PerformanceHistoryRow, formatUSD } from '@/lib/market-data'
import { fetchPlayerPerformanceHistory } from '@/lib/supabase/queries'
import { cn } from '@/lib/utils'

type PlayerStatsProps = {
  playerId: string
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  const dd = String(d.getUTCDate()).padStart(2, '0')
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
  return `${dd}.${mm}`
}

const th = 'px-2 py-2 font-medium whitespace-nowrap'
const td = 'px-2 py-2 whitespace-nowrap tabular-nums'

export function PlayerStats({ playerId }: PlayerStatsProps) {
  const [rows, setRows] = useState<PerformanceHistoryRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchPlayerPerformanceHistory(playerId)
      .then((data) => { if (!cancelled) { setRows(data); setLoading(false) } })
      .catch((e) => { if (!cancelled) { setError(e?.message ?? 'Failed to load'); setLoading(false) } })
    return () => { cancelled = true }
  }, [playerId])

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 py-8">
        <p className="font-mono text-sm text-muted-foreground">Loading match history...</p>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 py-8">
        <p className="font-mono text-sm text-loss">{error}</p>
      </div>
    )
  }

  if (rows.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 py-8">
        <p className="font-mono text-sm text-muted-foreground text-center">
          No match history yet. Data accumulates from nightly price updates.
        </p>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-left">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b border-border font-mono text-[10px] tracking-widest text-muted-foreground">
              <th scope="col" className={th}>DATE</th>
              <th scope="col" className={th}>OPPONENT</th>
              <th scope="col" className={cn(th, 'text-right')} title="Minutes played">MIN</th>
              <th scope="col" className={cn(th, 'text-right')} title="Goals">G</th>
              <th scope="col" className={cn(th, 'text-right')} title="Assists">A</th>
              <th scope="col" className={cn(th, 'text-right')} title="Own goals">OG</th>
              <th scope="col" className={cn(th, 'text-right')} title="Clean sheet">CS</th>
              <th scope="col" className={cn(th, 'text-right')} title="Tackles">TKL</th>
              <th scope="col" className={cn(th, 'text-right')} title="Saves (GK)">SV</th>
              <th scope="col" className={cn(th, 'text-right')} title="Clearances, blocks & interceptions">CBI</th>
              <th scope="col" className={cn(th, 'text-right')}>PRICE</th>
            </tr>
          </thead>
          <tbody className="font-mono text-sm">
            {rows.map((row) => {
              const priceDelta = row.price_after - row.price_before
              const positive   = priceDelta >= 0
              const m          = row.match_data

              const resultColor = m?.result?.endsWith('W')
                ? 'text-gain'
                : m?.result?.endsWith('L')
                ? 'text-loss'
                : 'text-muted-foreground'

              return (
                <tr key={row.id} className="border-b border-border/60 last:border-0">
                  <td className={cn(td, 'text-xs text-muted-foreground')}>
                    {formatDate(row.recorded_at)}
                  </td>
                  <td className={td}>
                    <span className="text-foreground">{m?.opponent ?? '—'}</span>
                    {m?.result && (
                      <span className={cn('ml-2 text-xs', resultColor)}>{m.result}</span>
                    )}
                    {m?.yellow_card && <span className="ml-1 text-[10px]" title="Yellow card">🟨</span>}
                    {m?.red_card    && <span className="ml-1 text-[10px]" title="Red card">🟥</span>}
                  </td>
                  {/* MIN: full 90 = foreground, partial = muted, 0 = dimmer muted */}
                  <td className={cn(td, 'text-right', (m?.minutes ?? 0) >= 88 ? 'text-foreground' : (m?.minutes ?? 0) > 0 ? 'text-muted-foreground' : 'text-muted-foreground/50')}>
                    {m?.minutes ?? 0}
                  </td>
                  {/* G: scored = gain, 0 = muted */}
                  <td className={cn(td, 'text-right', (m?.goals ?? 0) > 0 ? 'text-gain font-semibold' : 'text-muted-foreground')}>
                    {m?.goals ?? 0}
                  </td>
                  <td className={cn(td, 'text-right', (m?.assists ?? 0) > 0 ? 'text-gain font-semibold' : 'text-muted-foreground')}>
                    {m?.assists ?? 0}
                  </td>
                  {/* OG: own goal = loss red, 0 = muted */}
                  <td className={cn(td, 'text-right', (m?.own_goals ?? 0) > 0 ? 'text-loss font-semibold' : 'text-muted-foreground')}>
                    {(m?.own_goals ?? 0) > 0 ? m!.own_goals : '—'}
                  </td>
                  {/* CS: tick = gain, dash = muted */}
                  <td className={cn(td, 'text-right', m?.clean_sheet ? 'text-gain font-semibold' : 'text-muted-foreground')}>
                    {m?.clean_sheet ? '✓' : '—'}
                  </td>
                  {/* TKL/SV/CBI: 0 = muted, >0 = foreground */}
                  <td className={cn(td, 'text-right', (m?.tackles ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                    {m?.tackles ?? 0}
                  </td>
                  <td className={cn(td, 'text-right', (m?.saves ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                    {m?.saves ?? 0}
                  </td>
                  <td className={cn(td, 'text-right', (m?.cbits ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                    {m?.cbits ?? 0}
                  </td>
                  <td className={cn(td, 'text-right text-xs', positive ? 'text-gain' : 'text-loss')}>
                    {positive ? '+' : ''}{formatUSD(priceDelta)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {/* Key */}
      <p className="shrink-0 border-t border-border/40 px-3 py-1.5 font-mono text-[10px] text-muted-foreground/60">
        CS clean sheet · OG own goal · TKL tackles · SV saves (GK) · CBI clearances/blocks/interceptions
      </p>
    </div>
  )
}
