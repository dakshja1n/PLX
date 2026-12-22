'use client'

import { useMemo } from 'react'
import { Area, ComposedChart, CartesianGrid, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { type ChartPoint, formatUSD } from '@/lib/market-data'

type PriceChartProps = {
  data: ChartPoint[]
  globalDomain?: [number, number]
  compareData?: ChartPoint[]
  compareLabel?: string
}

export function PriceChart({ data, globalDomain, compareData, compareLabel }: PriceChartProps) {
  const merged = useMemo(() => {
    if (!compareData || compareData.length === 0) return data.map(p => ({ ...p, compare: undefined as number | undefined }))
    return data.map(p => ({
      label: p.label,
      price: p.price,
      isGwUpdate: p.isGwUpdate,
      gw: p.gw,
      compare: compareData.find(c => c.label === p.label)?.price ?? undefined,
    }))
  }, [data, compareData])

  const domain = useMemo<[number, number]>(() => {
    if (globalDomain) return globalDomain
    const prices = data.map(d => d.price)
    const all = compareData ? [...prices, ...compareData.map(d => d.price)] : prices
    const min = Math.min(...all)
    const max = Math.max(...all)
    // Log scale requires strictly positive domain
    return [Math.max(0.01, min * 0.85), max * 1.15]
  }, [data, compareData, globalDomain])

  // Fixed reference ticks at meaningful market value levels ($1=€1M, $10=€10M, $50=€50M, $100=€100M)
  const LOG_TICKS = [0.1, 1, 10, 50, 100, 250]

  return (
    <div className="h-full min-h-0 w-full flex-1" role="img" aria-label="Player price history chart">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={merged} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
          <defs>
            <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#818cf8" stopOpacity={0.25} />
              <stop offset="100%" stopColor="#818cf8" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="#1f2937" strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fill: '#8391a7', fontSize: 10, fontFamily: 'var(--font-geist-mono)' }}
            tickLine={false}
            axisLine={{ stroke: '#1f2937' }}
            minTickGap={40}
            interval="preserveStartEnd"
          />
          <YAxis
            orientation="right"
            scale="log"
            domain={domain}
            ticks={LOG_TICKS}
            tick={{ fill: '#8391a7', fontSize: 10, fontFamily: 'var(--font-geist-mono)' }}
            tickLine={false}
            axisLine={false}
            width={56}
            tickFormatter={(v: number) => v >= 1 ? `$${v.toFixed(0)}` : `$${v.toFixed(2)}`}
          />
          <Tooltip
            cursor={{ stroke: '#818cf8', strokeOpacity: 0.4, strokeDasharray: '3 3' }}
            contentStyle={{
              background: '#090d16',
              border: '1px solid #253045',
              borderRadius: 6,
              fontFamily: 'var(--font-geist-mono)',
              fontSize: 12,
            }}
            labelStyle={{ color: '#8391a7' }}
            labelFormatter={(label, payload) => {
              const point = payload?.[0]?.payload as { gw?: number; label: string } | undefined
              if (point?.gw != null) return `GW${point.gw}`
              return label as string
            }}
            formatter={(value, name) => {
              const label = name === 'compare' ? (compareLabel ?? 'Compare') : 'Price'
              return [formatUSD(Number(value)), label]
            }}
          />
          <Area
            type="monotone"
            dataKey="price"
            stroke="#818cf8"
            strokeWidth={2}
            fill="url(#priceFill)"
            dot={(props) => {
              const { cx, cy, payload } = props as { cx: number; cy: number; payload: { isGwUpdate?: boolean } }
              if (!payload.isGwUpdate) return <g key={`${cx}-${cy}`} />
              return (
                <circle
                  key={`${cx}-${cy}`}
                  cx={cx}
                  cy={cy}
                  r={4}
                  fill="#818cf8"
                  stroke="#090d16"
                  strokeWidth={2}
                />
              )
            }}
            activeDot={{ r: 4, fill: '#818cf8', stroke: '#090d16', strokeWidth: 2 }}
            isAnimationActive={false}
            connectNulls={false}
          />
          {compareData && compareData.length > 0 && (
            <Line
              type="monotone"
              dataKey="compare"
              stroke="#f59e0b"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, fill: '#f59e0b', stroke: '#090d16', strokeWidth: 2 }}
              isAnimationActive={false}
              connectNulls={false}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}
