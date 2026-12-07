'use client'

import { useEffect, useState } from 'react'
import { type PerformanceHistoryRow, formatUSD } from '@/lib/market-data'
import { fetchPlayerPerformanceHistory } from '@/lib/supabase/queries'
import { cn } from '@/lib/utils'

type PlayerStatsProps = {
  playerId: string
  position: string
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getUTCDate()).padStart(2,'0')}.${String(d.getUTCMonth()+1).padStart(2,'0')}`
}

function fmt1(n: number) { return n.toFixed(1) }

const th = 'px-2 py-2 font-medium whitespace-nowrap'
const td = 'px-2 py-2 whitespace-nowrap tabular-nums'

function posBucket(pos: string): 'GK' | 'DEF' | 'MID' | 'FWD' {
  const p = pos.toUpperCase()
  if (p === 'GK') return 'GK'
  if (['ST','CF','SS','FWD'].some(x => p.includes(x))) return 'FWD'
  if (['CB','RB','LB','RWB','LWB','DEF'].some(x => p.includes(x))) return 'DEF'
  return 'MID'
}

// Penalty stats are only meaningful if the match had a penalty event.
// We approximate: if penalties_saved > 0 for GK, or penalties_missed > 0, a pen occurred.
// Otherwise we show n/a.
function penSavedDisplay(m: PerformanceHistoryRow['match_data']): string {
  if (!m) return 'n/a'
  // If a pen was saved or missed, the match had a penalty
  const penOccurred = (m.penalties_saved ?? 0) > 0 || (m.penalties_missed ?? 0) > 0
  if (!penOccurred) return 'n/a'
  return String(m.penalties_saved ?? 0)
}

function penMissedDisplay(m: PerformanceHistoryRow['match_data']): string {
  if (!m) return 'n/a'
  const penOccurred = (m.penalties_saved ?? 0) > 0 || (m.penalties_missed ?? 0) > 0
  if (!penOccurred) return 'n/a'
  return String(m.penalties_missed ?? 0)
}

export function PlayerStats({ playerId, position }: PlayerStatsProps) {
  const [rows, setRows]         = useState<PerformanceHistoryRow[]>([])
  const [loading, setLoading]   = useState(true)
  const [error, setError]       = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)

  const pos = posBucket(position)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchPlayerPerformanceHistory(playerId)
      .then(data => { if (!cancelled) { setRows(data); setLoading(false) } })
      .catch(e   => { if (!cancelled) { setError(e?.message ?? 'Failed to load'); setLoading(false) } })
    return () => { cancelled = true }
  }, [playerId])

  if (loading) return (
    <div className="flex flex-1 items-center justify-center px-4 py-8">
      <p className="font-mono text-sm text-muted-foreground">Loading match history...</p>
    </div>
  )
  if (error) return (
    <div className="flex flex-1 items-center justify-center px-4 py-8">
      <p className="font-mono text-sm text-loss">{error}</p>
    </div>
  )
  if (rows.length === 0) return (
    <div className="flex flex-1 items-center justify-center px-4 py-8">
      <p className="font-mono text-sm text-muted-foreground text-center">
        No match history yet. Data accumulates from nightly price updates.
      </p>
    </div>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-left">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b border-border font-mono text-[10px] tracking-widest text-muted-foreground">

              {/* Always: date, opponent, min */}
              <th scope="col" className={th}>DATE</th>
              <th scope="col" className={th}>OPPONENT</th>
              <th scope="col" className={cn(th,'text-right')} title="Minutes played">MIN</th>
              {/* Cards always primary — minute not available from FPL */}
              <th scope="col" className={cn(th,'text-right')} title="Yellow card">YC</th>
              <th scope="col" className={cn(th,'text-right')} title="Red card">RC</th>

              {/* GK primary: CS, SV, GC, PS, xA */}
              {pos === 'GK' && <>
                <th scope="col" className={cn(th,'text-right')} title="Clean sheet">CS</th>
                <th scope="col" className={cn(th,'text-right')} title="Goals conceded">GC</th>
                <th scope="col" className={cn(th,'text-right')} title="Saves">SV</th>
                <th scope="col" className={cn(th,'text-right')} title="Penalties saved">PS</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected assists">xA</th>
              </>}
              {/* GK expanded: G, A, CBI, REC, OG */}
              {expanded && pos === 'GK' && <>
                <th scope="col" className={cn(th,'text-right')} title="Goals">G</th>
                <th scope="col" className={cn(th,'text-right')} title="Assists">A</th>
                <th scope="col" className={cn(th,'text-right')} title="Clearances, blocks & interceptions">CBI</th>
                <th scope="col" className={cn(th,'text-right')} title="Recoveries">REC</th>
                <th scope="col" className={cn(th,'text-right')} title="Own goals">OG</th>
              </>}

              {/* DEF primary: G, A, CS, GC, CBI, TKL, REC */}
              {pos === 'DEF' && <>
                <th scope="col" className={cn(th,'text-right')} title="Goals">G</th>
                <th scope="col" className={cn(th,'text-right')} title="Assists">A</th>
                <th scope="col" className={cn(th,'text-right')} title="Clean sheet">CS</th>
                <th scope="col" className={cn(th,'text-right')} title="Goals conceded">GC</th>
                <th scope="col" className={cn(th,'text-right')} title="Clearances, blocks & interceptions">CBI</th>
                <th scope="col" className={cn(th,'text-right')} title="Tackles">TKL</th>
                <th scope="col" className={cn(th,'text-right')} title="Recoveries">REC</th>
              </>}
              {/* DEF expanded: xG, xA, PM */}
              {expanded && pos === 'DEF' && <>
                <th scope="col" className={cn(th,'text-right')} title="Expected goals">xG</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected assists">xA</th>
                <th scope="col" className={cn(th,'text-right')} title="Penalties missed">PM</th>
              </>}

              {/* FWD primary: G, A, xG, xA, PM */}
              {pos === 'FWD' && <>
                <th scope="col" className={cn(th,'text-right')} title="Goals">G</th>
                <th scope="col" className={cn(th,'text-right')} title="Assists">A</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected goals">xG</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected assists">xA</th>
                <th scope="col" className={cn(th,'text-right')} title="Penalties missed">PM</th>
              </>}
              {/* FWD expanded: CS, GC, CBI, REC */}
              {expanded && pos === 'FWD' && <>
                <th scope="col" className={cn(th,'text-right')} title="Clean sheet">CS</th>
                <th scope="col" className={cn(th,'text-right')} title="Goals conceded">GC</th>
                <th scope="col" className={cn(th,'text-right')} title="Clearances, blocks & interceptions">CBI</th>
                <th scope="col" className={cn(th,'text-right')} title="Recoveries">REC</th>
              </>}

              {/* MID primary: G, A, CS, GC, TKL, PM, CBI, REC, xG, xA */}
              {pos === 'MID' && <>
                <th scope="col" className={cn(th,'text-right')} title="Goals">G</th>
                <th scope="col" className={cn(th,'text-right')} title="Assists">A</th>
                <th scope="col" className={cn(th,'text-right')} title="Clean sheet">CS</th>
                <th scope="col" className={cn(th,'text-right')} title="Goals conceded">GC</th>
                <th scope="col" className={cn(th,'text-right')} title="Tackles">TKL</th>
                <th scope="col" className={cn(th,'text-right')} title="Penalties missed">PM</th>
                <th scope="col" className={cn(th,'text-right')} title="Clearances, blocks & interceptions">CBI</th>
                <th scope="col" className={cn(th,'text-right')} title="Recoveries">REC</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected goals">xG</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected assists">xA</th>
              </>}
              {/* MID expanded: saves */}
              {expanded && pos === 'MID' && <>
                <th scope="col" className={cn(th,'text-right')} title="Saves">SV</th>
              </>}

              <th scope="col" className={cn(th,'text-right')}>
                <button
                  onClick={() => setExpanded(e => !e)}
                  className="font-mono text-[10px] tracking-widest border border-border/60 rounded px-1.5 py-0.5 text-muted-foreground hover:text-foreground hover:border-border transition-colors"
                  title={expanded ? 'Show fewer stats' : 'Show more stats'}
                >
                  {expanded ? '−' : '+'}
                </button>
              </th>
              <th scope="col" className={cn(th,'text-right')}>PRICE</th>
            </tr>
          </thead>

          <tbody className="font-mono text-sm">
            {rows.map(row => {
              const priceDelta  = row.price_after - row.price_before
              const positive    = priceDelta >= 0
              const m           = row.match_data
              const benched     = m?.benched ?? false
              const resultColor = m?.result?.endsWith('W') ? 'text-gain' : m?.result?.endsWith('L') ? 'text-loss' : 'text-muted-foreground'
              const dash        = <span className="text-muted-foreground/40">—</span>

              return (
                <tr key={row.id} className={cn('border-b border-border/60 last:border-0', benched && 'opacity-40 italic')}>

                  {/* DATE */}
                  <td className={cn(td,'text-xs text-muted-foreground')}>{formatDate(row.recorded_at)}</td>

                  {/* OPPONENT */}
                  <td className={td}>
                    <span className="text-foreground">{m?.opponent ?? '—'}</span>
                    {m?.result && <span className={cn('ml-2 text-xs', resultColor)}>{m.result}</span>}
                    {benched && <span className="ml-2 not-italic font-mono text-[9px] tracking-widest text-muted-foreground border border-border/60 px-1 rounded">BENCH</span>}
                  </td>

                  {/* MIN */}
                  <td className={cn(td,'text-right')}>
                    {benched ? dash : (m?.minutes ?? 0) >= 88
                      ? <span className="text-foreground">{m!.minutes}</span>
                      : (m?.minutes ?? 0) > 0
                        ? <span className="text-muted-foreground">{m!.minutes}</span>
                        : <span className="text-muted-foreground/50">0</span>}
                  </td>

                  {/* YC */}
                  <td className={cn(td,'text-right', !benched && m?.yellow_card ? 'text-yellow-400 font-semibold' : 'text-muted-foreground')}>
                    {benched ? dash : m?.yellow_card ? '1' : '—'}
                  </td>

                  {/* RC */}
                  <td className={cn(td,'text-right', !benched && m?.red_card ? 'text-loss font-semibold' : 'text-muted-foreground')}>
                    {benched ? dash : m?.red_card ? '1' : '—'}
                  </td>

                  {/* GK primary */}
                  {pos === 'GK' && <>
                    <td className={cn(td,'text-right', !benched && m?.clean_sheet ? 'text-gain font-semibold' : 'text-muted-foreground')}>
                      {benched ? dash : m?.clean_sheet ? '✓' : '—'}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.goals_conceded ?? 0) > 0 ? 'text-loss' : 'text-muted-foreground')}>
                      {benched ? dash : m?.goals_conceded ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.saves ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.saves ?? 0}
                    </td>
                    <td className={cn(td,'text-right',
                      benched ? 'text-muted-foreground' :
                      penSavedDisplay(m) === 'n/a' ? 'text-muted-foreground/40' :
                      Number(penSavedDisplay(m)) > 0 ? 'text-gain font-semibold' : 'text-muted-foreground'
                    )}>
                      {benched ? dash : penSavedDisplay(m)}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.xA ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : fmt1(m?.xA ?? 0)}
                    </td>
                  </>}
                  {expanded && pos === 'GK' && <>
                    <td className={cn(td,'text-right', !benched && (m?.goals ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.goals ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.assists ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.assists ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.cbits ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.cbits ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.recoveries ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.recoveries ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.own_goals ?? 0) > 0 ? 'text-loss font-semibold' : 'text-muted-foreground')}>
                      {benched ? dash : (m?.own_goals ?? 0) > 0 ? m!.own_goals : '—'}
                    </td>
                  </>}

                  {/* DEF primary */}
                  {pos === 'DEF' && <>
                    <td className={cn(td,'text-right', !benched && (m?.goals ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.goals ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.assists ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.assists ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && m?.clean_sheet ? 'text-gain font-semibold' : 'text-muted-foreground')}>
                      {benched ? dash : m?.clean_sheet ? '✓' : '—'}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.goals_conceded ?? 0) > 0 ? 'text-loss' : 'text-muted-foreground')}>
                      {benched ? dash : m?.goals_conceded ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.cbits ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.cbits ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.tackles ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.tackles ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.recoveries ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.recoveries ?? 0}
                    </td>
                  </>}
                  {expanded && pos === 'DEF' && <>
                    <td className={cn(td,'text-right', !benched && (m?.xG ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : fmt1(m?.xG ?? 0)}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.xA ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : fmt1(m?.xA ?? 0)}
                    </td>
                    <td className={cn(td,'text-right',
                      benched ? 'text-muted-foreground' :
                      penMissedDisplay(m) === 'n/a' ? 'text-muted-foreground/40' :
                      Number(penMissedDisplay(m)) > 0 ? 'text-loss font-semibold' : 'text-muted-foreground'
                    )}>
                      {benched ? dash : penMissedDisplay(m)}
                    </td>
                  </>}

                  {/* FWD primary */}
                  {pos === 'FWD' && <>
                    <td className={cn(td,'text-right', !benched && (m?.goals ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.goals ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.assists ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.assists ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.xG ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : fmt1(m?.xG ?? 0)}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.xA ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : fmt1(m?.xA ?? 0)}
                    </td>
                    <td className={cn(td,'text-right',
                      benched ? 'text-muted-foreground' :
                      penMissedDisplay(m) === 'n/a' ? 'text-muted-foreground/40' :
                      Number(penMissedDisplay(m)) > 0 ? 'text-loss font-semibold' : 'text-muted-foreground'
                    )}>
                      {benched ? dash : penMissedDisplay(m)}
                    </td>
                  </>}
                  {expanded && pos === 'FWD' && <>
                    <td className={cn(td,'text-right', !benched && m?.clean_sheet ? 'text-gain font-semibold' : 'text-muted-foreground')}>
                      {benched ? dash : m?.clean_sheet ? '✓' : '—'}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.goals_conceded ?? 0) > 0 ? 'text-loss' : 'text-muted-foreground')}>
                      {benched ? dash : m?.goals_conceded ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.cbits ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.cbits ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.recoveries ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.recoveries ?? 0}
                    </td>
                  </>}

                  {/* MID primary */}
                  {pos === 'MID' && <>
                    <td className={cn(td,'text-right', !benched && (m?.goals ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.goals ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.assists ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.assists ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && m?.clean_sheet ? 'text-gain font-semibold' : 'text-muted-foreground')}>
                      {benched ? dash : m?.clean_sheet ? '✓' : '—'}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.goals_conceded ?? 0) > 0 ? 'text-loss' : 'text-muted-foreground')}>
                      {benched ? dash : m?.goals_conceded ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.tackles ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.tackles ?? 0}
                    </td>
                    <td className={cn(td,'text-right',
                      benched ? 'text-muted-foreground' :
                      penMissedDisplay(m) === 'n/a' ? 'text-muted-foreground/40' :
                      Number(penMissedDisplay(m)) > 0 ? 'text-loss font-semibold' : 'text-muted-foreground'
                    )}>
                      {benched ? dash : penMissedDisplay(m)}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.cbits ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.cbits ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.recoveries ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.recoveries ?? 0}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.xG ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : fmt1(m?.xG ?? 0)}
                    </td>
                    <td className={cn(td,'text-right', !benched && (m?.xA ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : fmt1(m?.xA ?? 0)}
                    </td>
                  </>}
                  {expanded && pos === 'MID' && <>
                    <td className={cn(td,'text-right', !benched && (m?.saves ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                      {benched ? dash : m?.saves ?? 0}
                    </td>
                  </>}

                  {/* expand toggle spacer */}
                  <td />

                  {/* PRICE */}
                  <td className={cn(td,'text-right text-xs', benched ? 'text-muted-foreground/40' : positive ? 'text-gain' : 'text-loss')}>
                    {benched ? '—' : `${positive ? '+' : ''}${formatUSD(priceDelta)}`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="shrink-0 border-t border-border/40 px-3 py-1.5 font-mono text-[10px] text-muted-foreground/60">
        YC yellow card · RC red card (minute unavailable from data source)
        {pos === 'GK' && ' · CS clean sheet · GC goals conceded · SV saves · PS pen saved (n/a if no pen) · xA expected assists'}
        {pos === 'DEF' && ' · CS clean sheet · GC goals conceded · CBI clearances/blocks/interceptions · TKL tackles · REC recoveries'}
        {pos === 'FWD' && ' · xG expected goals · xA expected assists · PM pen missed (n/a if no pen)'}
        {pos === 'MID' && ' · CS clean sheet · GC goals conceded · TKL tackles · PM pen missed (n/a if no pen) · CBI clearances/blocks/interceptions · REC recoveries · xG/xA expected goals/assists'}
      </p>
    </div>
  )
}
