'use client'

import { useEffect, useState } from 'react'
import { type PerformanceHistoryRow } from '@/lib/market-data'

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

const th = 'px-1.5 py-2 font-medium whitespace-nowrap'
const td = 'px-1.5 py-2 whitespace-nowrap tabular-nums'

function posBucket(pos: string): 'GK' | 'DEF' | 'MID' | 'FWD' {
  const p = pos.toUpperCase()
  if (p === 'GK') return 'GK'
  if (['ST','CF','SS','FWD'].some(x => p.includes(x))) return 'FWD'
  if (['CB','RB','LB','RWB','LWB','DEF'].some(x => p.includes(x))) return 'DEF'
  return 'MID'
}

const CLUB_ABBR: Record<string, string> = {
  'Arsenal': 'ARS', 'Aston Villa': 'AVL', 'AFC Bournemouth': 'BOU', 'Bournemouth': 'BOU',
  'Brentford': 'BRE', 'Brighton & Hove Albion': 'BHA', 'Brighton': 'BHA',
  'Chelsea': 'CHE', 'Coventry City': 'COV', 'Crystal Palace': 'CRY',
  'Everton': 'EVE', 'Fulham': 'FUL', 'Hull City': 'HUL',
  'Ipswich Town': 'IPS', 'Ipswich': 'IPS',
  'Leeds United': 'LEE', 'Leeds': 'LEE',
  'Liverpool': 'LIV', 'Manchester City': 'MCI', 'Man City': 'MCI',
  'Manchester United': 'MUN', 'Man Utd': 'MUN',
  'Newcastle United': 'NEW', 'Newcastle': 'NEW',
  'Nottingham Forest': 'NFO', "Nott'm Forest": 'NFO',
  'Tottenham Hotspur': 'TOT', 'Spurs': 'TOT',
  'Sunderland': 'SUN',
}

function abbrevClub(name: string): string {
  return CLUB_ABBR[name] ?? name.slice(0, 3).toUpperCase()
}

function penSavedDisplay(m: PerformanceHistoryRow['match_data']): string {
  if (!m) return 'n/a'
  const penOccurred = (m.penalties_saved ?? 0) > 0 || (m.penalties_missed ?? 0) > 0
  if (!penOccurred) return 'n/a'
  return String(m.penalties_saved ?? 0)
}

// Column counts per position (for colSpan on the expanded detail row)
// Base: DATE, OPP, MIN, CARDS = 4
// Trailing: Δ% = 1
// GK pos cols: CS, GC, SV, PS = 4  → total 9
// DEF pos cols: G, A, CS, DEF(merged), xG, xA = 6 + expand btn = 7 → total 12
// MID pos cols: G, A, CS, DEF(merged), xG, xA = 6 + expand btn = 7 → total 12
// FWD pos cols: G, A, xG, xA = 4 → total 9
function totalCols(pos: 'GK'|'DEF'|'MID'|'FWD'): number {
  if (pos === 'GK') return 10
  return 12
}

export function PlayerStats({ playerId, position }: PlayerStatsProps) {
  const [rows, setRows]           = useState<PerformanceHistoryRow[]>([])
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState<string | null>(null)
  const [expandedRows, setExpanded] = useState<Set<string>>(new Set())

  const pos = posBucket(position)

  function toggleRow(id: string) {
    setExpanded(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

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
      <p className="font-mono text-base text-muted-foreground">Loading match history...</p>
    </div>
  )
  if (error) return (
    <div className="flex flex-1 items-center justify-center px-4 py-8">
      <p className="font-mono text-base text-loss">{error}</p>
    </div>
  )
  if (rows.length === 0) return (
    <div className="flex flex-1 items-center justify-center px-4 py-8">
      <p className="font-mono text-base text-muted-foreground text-center">
        No match history yet. Data accumulates from nightly price updates.
      </p>
    </div>
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-left">
          <thead className="sticky top-0 bg-card">
            <tr className="border-b border-border font-mono text-xs tracking-widest text-muted-foreground">
              <th scope="col" className={th}>DATE</th>
              <th scope="col" className={th}>OPP</th>
              <th scope="col" className={cn(th,'text-right')} title="Minutes played">MIN</th>
              <th scope="col" className={cn(th,'text-right')} title="Yellow card">YC</th>
              <th scope="col" className={cn(th,'text-right')} title="Red card">RC</th>

              {/* GK: CS, GC, SV, PS */}
              {pos === 'GK' && <>
                <th scope="col" className={cn(th,'text-right')} title="Clean sheet">CS</th>
                <th scope="col" className={cn(th,'text-right')} title="Goals conceded">GC</th>
                <th scope="col" className={cn(th,'text-right')} title="Saves">SV</th>
                <th scope="col" className={cn(th,'text-right')} title="Penalties saved">PS</th>
              </>}

              {/* DEF: G, A, CS, DEF▾, xG, xA */}
              {pos === 'DEF' && <>
                <th scope="col" className={cn(th,'text-right')} title="Goals">G</th>
                <th scope="col" className={cn(th,'text-right')} title="Assists">A</th>
                <th scope="col" className={cn(th,'text-right')} title="Clean sheet">CS</th>
                <th scope="col" className={cn(th,'text-right')} title="Defensive actions (TKL+CBI+REC) — expand row for breakdown">DEF</th>
                <th scope="col" className={cn(th,'text-right')} title="Expand defensive breakdown" />
                <th scope="col" className={cn(th,'text-right')} title="Expected goals">xG</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected assists">xA</th>
              </>}

              {/* MID: G, A, CS, DEF▾, xG, xA */}
              {pos === 'MID' && <>
                <th scope="col" className={cn(th,'text-right')} title="Goals">G</th>
                <th scope="col" className={cn(th,'text-right')} title="Assists">A</th>
                <th scope="col" className={cn(th,'text-right')} title="Clean sheet">CS</th>
                <th scope="col" className={cn(th,'text-right')} title="Defensive actions (TKL+CBI+REC) — expand row for breakdown">DEF</th>
                <th scope="col" className={cn(th,'text-right')} title="Expand defensive breakdown" />
                <th scope="col" className={cn(th,'text-right')} title="Expected goals">xG</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected assists">xA</th>
              </>}

              {/* FWD: G, A, xG, xA, DEF▾ */}
              {pos === 'FWD' && <>
                <th scope="col" className={cn(th,'text-right')} title="Goals">G</th>
                <th scope="col" className={cn(th,'text-right')} title="Assists">A</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected goals">xG</th>
                <th scope="col" className={cn(th,'text-right')} title="Expected assists">xA</th>
                <th scope="col" className={cn(th,'text-right')} title="Defensive actions (TKL+CBI+REC) — expand row for breakdown">DEF</th>
                <th scope="col" className={cn(th,'text-right')} title="Expand defensive breakdown" />
              </>}

              <th scope="col" className={cn(th,'text-right')}>Δ%</th>
            </tr>
          </thead>

          <tbody className="font-mono text-base">
            {rows.map(row => {
              const m        = row.match_data
              const benched  = m?.benched ?? false
              const isExpanded = expandedRows.has(row.id)
              const resultColor = m?.result?.endsWith('W') ? 'text-gain' : m?.result?.endsWith('L') ? 'text-loss' : 'text-muted-foreground'
              const dash     = <span className="text-muted-foreground/40">—</span>

              // Merged defensive actions total
              const defTotal = (m?.tackles ?? 0) + (m?.cbits ?? 0) + (m?.recoveries ?? 0)

              // GK rare-event badges
              const gkGoals   = m?.goals ?? 0
              const gkAssists = m?.assists ?? 0
              const gkOG      = m?.own_goals ?? 0

              return (
                <>
                  <tr key={row.id} className={cn('border-b border-border/60', benched && 'opacity-40 italic', isExpanded && 'border-border/20')}>

                    {/* DATE */}
                    <td className={cn(td,'text-muted-foreground')}>{formatDate(row.recorded_at)}</td>

                    {/* OPP */}
                    <td className={td}>
                      <span className="text-foreground">{m?.opponent ? abbrevClub(m.opponent) : '—'}</span>
                      {m?.result && <span className={cn('ml-1.5 text-xs', resultColor)}>{m.result}</span>}
                      {benched && <span className="ml-1.5 not-italic font-mono text-[11px] tracking-widest text-muted-foreground border border-border/60 px-1 rounded">BENCH</span>}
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

                    {/* GK */}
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
                    </>}

                    {/* DEF */}
                    {pos === 'DEF' && <>
                      <td className={cn(td,'text-right', !benched && gkGoals > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : m?.goals ?? 0}
                      </td>
                      <td className={cn(td,'text-right', !benched && (m?.assists ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : m?.assists ?? 0}
                      </td>
                      <td className={cn(td,'text-right', !benched && m?.clean_sheet ? 'text-gain font-semibold' : 'text-muted-foreground')}>
                        {benched ? dash : m?.clean_sheet ? '✓' : '—'}
                      </td>
                      <td className={cn(td,'text-right', !benched && defTotal > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : defTotal}
                      </td>
                      <td className={cn(td,'text-right')}>
                        {!benched && (
                          <button
                            onClick={() => toggleRow(row.id)}
                            className="text-muted-foreground/50 hover:text-foreground transition-colors"
                            title="Show TKL / CBI / REC breakdown"
                          >
                            {isExpanded ? '▴' : '▾'}
                          </button>
                        )}
                      </td>
                      <td className={cn(td,'text-right', !benched && (m?.xG ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : fmt1(m?.xG ?? 0)}
                      </td>
                      <td className={cn(td,'text-right', !benched && (m?.xA ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : fmt1(m?.xA ?? 0)}
                      </td>
                    </>}

                    {/* MID */}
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
                      <td className={cn(td,'text-right', !benched && defTotal > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : defTotal}
                      </td>
                      <td className={cn(td,'text-right')}>
                        {!benched && (
                          <button
                            onClick={() => toggleRow(row.id)}
                            className="text-muted-foreground/50 hover:text-foreground transition-colors"
                            title="Show TKL / CBI / REC breakdown"
                          >
                            {isExpanded ? '▴' : '▾'}
                          </button>
                        )}
                      </td>
                      <td className={cn(td,'text-right', !benched && (m?.xG ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : fmt1(m?.xG ?? 0)}
                      </td>
                      <td className={cn(td,'text-right', !benched && (m?.xA ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : fmt1(m?.xA ?? 0)}
                      </td>
                    </>}

                    {/* FWD */}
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
                      <td className={cn(td,'text-right', !benched && defTotal > 0 ? 'text-foreground' : 'text-muted-foreground')}>
                        {benched ? dash : defTotal}
                      </td>
                      <td className={cn(td,'text-right')}>
                        {!benched && (
                          <button
                            onClick={() => toggleRow(row.id)}
                            className="text-muted-foreground/50 hover:text-foreground transition-colors"
                            title="Show TKL / CBI / REC breakdown"
                          >
                            {isExpanded ? '▴' : '▾'}
                          </button>
                        )}
                      </td>
                    </>}

                    {/* Δ% */}
                    <td className={cn(td,'text-right', benched ? 'text-muted-foreground/40' : row.performance_delta_pct >= 0 ? 'text-gain' : 'text-loss')}>
                      {benched ? '—' : `${row.performance_delta_pct >= 0 ? '+' : ''}${(row.performance_delta_pct * 100).toFixed(2)}%`}
                    </td>
                  </tr>

                  {/* GK rare-event badges row */}
                  {pos === 'GK' && !benched && (gkGoals > 0 || gkAssists > 0 || gkOG > 0) && (
                    <tr key={`${row.id}-gk-events`} className="border-b border-border/60 bg-card/40">
                      <td colSpan={totalCols('GK')} className="px-3 py-1">
                        <div className="flex gap-2 flex-wrap">
                          {gkGoals > 0 && (
                            <span className="inline-flex items-center gap-1 rounded border border-gain/40 bg-gain/10 px-2 py-0.5 font-mono text-xs text-gain">
                              ⚽ {gkGoals} goal{gkGoals > 1 ? 's' : ''}
                            </span>
                          )}
                          {gkAssists > 0 && (
                            <span className="inline-flex items-center gap-1 rounded border border-foreground/20 bg-foreground/5 px-2 py-0.5 font-mono text-xs text-foreground">
                              🅰 {gkAssists} assist{gkAssists > 1 ? 's' : ''}
                            </span>
                          )}
                          {gkOG > 0 && (
                            <span className="inline-flex items-center gap-1 rounded border border-loss/40 bg-loss/10 px-2 py-0.5 font-mono text-xs text-loss">
                              ✗ {gkOG} own goal{gkOG > 1 ? 's' : ''}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}

                  {/* DEF/MID/FWD expanded breakdown row */}
                  {(pos === 'DEF' || pos === 'MID' || pos === 'FWD') && isExpanded && !benched && (
                    <tr key={`${row.id}-def-expanded`} className="border-b border-border/60 bg-card/40">
                      {/* leading empty cells: DATE, OPP, MIN, YC, RC, G, A, CS = 8 cols before DEF */}
                      <td colSpan={8} />
                      <td colSpan={totalCols(pos) - 8} className="py-1.5 pr-3">
                        <div className="flex gap-4 font-mono text-sm text-muted-foreground">
                          <span>
                            <span className="text-muted-foreground/60">TKL </span>
                            <span className={cn((m?.tackles ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground/40')}>{m?.tackles ?? 0}</span>
                          </span>
                          <span>
                            <span className="text-muted-foreground/60">CBI </span>
                            <span className={cn((m?.cbits ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground/40')}>{m?.cbits ?? 0}</span>
                          </span>
                          <span>
                            <span className="text-muted-foreground/60">REC </span>
                            <span className={cn((m?.recoveries ?? 0) > 0 ? 'text-foreground' : 'text-muted-foreground/40')}>{m?.recoveries ?? 0}</span>
                          </span>
                          {(pos === 'DEF' || pos === 'MID') && (
                            <span>
                              <span className="text-muted-foreground/60">GC </span>
                              <span className={cn((m?.goals_conceded ?? 0) > 0 ? 'text-loss' : 'text-muted-foreground/40')}>{m?.goals_conceded ?? 0}</span>
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="shrink-0 border-t border-border/40 px-3 py-1.5 font-mono text-xs text-muted-foreground/60">
        YC yellow card · RC red card (minute unavailable from data source)
        {pos === 'GK' && ' · CS clean sheet · GC goals conceded · SV saves · PS pen saved (n/a if no pen) · rare events shown as badges'}
        {pos === 'DEF' && ' · CS clean sheet · DEF total defensive actions (▾ for TKL/CBI/REC/GC breakdown) · xG/xA expected goals/assists'}
        {pos === 'MID' && ' · CS clean sheet · DEF total defensive actions (▾ for TKL/CBI/REC/GC breakdown) · xG/xA expected goals/assists'}
        {pos === 'FWD' && ' · xG expected goals · xA expected assists · DEF total defensive actions (▾ for TKL/CBI/REC breakdown)'}
      </p>
    </div>
  )
}
