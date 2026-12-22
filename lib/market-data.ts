export type PlayerStatus = 'active' | 'injured' | 'suspended'

export type Player = {
  id: string
  name: string
  tickerName: string
  club: string
  nationality: string
  position: string
  price: number
  open: number
  marketValue: number
  netVolume7d: number
  status: PlayerStatus
}

export type Holding = {
  playerId: string
  shares: number
  avgPrice: number
  leverage: number
  borrowedAmount: number
  liquidationPrice: number
}

export type TradeSide = 'BUY' | 'SELL' | 'SHORT' | 'COVER'

export type Trade = {
  id: string
  timestamp: string
  side: TradeSide
  playerId: string
  shares: number
  price: number
  fee: number
  leverage: number
  status: 'FILLED' | 'REJECTED'
}

export type ShortPosition = {
  id: string
  playerId: string
  shares: number
  openPrice: number
  collateral: number
  liquidationPrice: number
  openedAt: string
}

export type Timeframe = '7D' | '1M' | '3M' | '1Y' | 'ALL'

export const TIMEFRAMES: Timeframe[] = ['7D', '1M', '3M', '1Y', 'ALL']

export const FEE_RATE = 0.005
export const INITIAL_CASH = 10_000

type PlayerSeed = Omit<Player, 'open' | 'netVolume7d'> & { change24h: number }

const seeds: PlayerSeed[] = [
  { id: 'salah',     name: 'Mohamed Salah',     tickerName: 'SLAH', club: 'Liverpool',      nationality: 'EGY', position: 'RW',  price: 85.00,  change24h:  1.2, status: 'active',    marketValue: 85_000_000 },
  { id: 'haaland',   name: 'Erling Haaland',    tickerName: 'HAAL', club: 'Man City',        nationality: 'NOR', position: 'ST',  price: 180.00, change24h:  0.5, status: 'active',    marketValue: 180_000_000 },
  { id: 'palmer',    name: 'Cole Palmer',        tickerName: 'PALM', club: 'Chelsea',         nationality: 'ENG', position: 'AM',  price: 100.00, change24h:  2.1, status: 'active',    marketValue: 100_000_000 },
  { id: 'saka',      name: 'Bukayo Saka',        tickerName: 'SAKA', club: 'Arsenal',         nationality: 'ENG', position: 'RW',  price: 150.00, change24h: -0.3, status: 'active',    marketValue: 150_000_000 },
  { id: 'mbappe',    name: 'Kylian Mbappé',      tickerName: 'MBAP', club: 'Real Madrid',     nationality: 'FRA', position: 'LW',  price: 180.00, change24h:  0.0, status: 'active',    marketValue: 180_000_000 },
  { id: 'vinicius',  name: 'Vinícius Jr.',       tickerName: 'VINI', club: 'Real Madrid',     nationality: 'BRA', position: 'LW',  price: 180.00, change24h:  0.8, status: 'active',    marketValue: 180_000_000 },
  { id: 'odegaard',  name: 'Martin Ødegaard',    tickerName: 'ODEG', club: 'Arsenal',         nationality: 'NOR', position: 'AM',  price: 120.00, change24h: -1.0, status: 'injured',   marketValue: 120_000_000 },
  { id: 'rashford',  name: 'Marcus Rashford',    tickerName: 'RASH', club: 'Man United',      nationality: 'ENG', position: 'LW',  price: 45.00,  change24h: -2.4, status: 'active',    marketValue: 45_000_000 },
  { id: 'trent',     name: 'Trent Alexander-Arnold', tickerName: 'TREN', club: 'Real Madrid', nationality: 'ENG', position: 'RB',  price: 80.00,  change24h:  0.4, status: 'active',    marketValue: 80_000_000 },
  { id: 'isak',      name: 'Alexander Isak',     tickerName: 'ISAK', club: 'Newcastle',       nationality: 'SWE', position: 'ST',  price: 110.00, change24h:  1.8, status: 'active',    marketValue: 110_000_000 },
]

export const INITIAL_PLAYERS: Player[] = seeds.map(({ change24h, ...p }) => ({
  ...p,
  netVolume7d: 0,
  open: Math.round((p.price / (1 + change24h / 100)) * 100) / 100,
}))

export const INITIAL_HOLDINGS: Holding[] = [
  { playerId: 'salah',   shares: 5, avgPrice: 82.50,  leverage: 1, borrowedAmount: 0, liquidationPrice: 0 },
  { playerId: 'haaland', shares: 2, avgPrice: 175.00, leverage: 1, borrowedAmount: 0, liquidationPrice: 0 },
]

export const INITIAL_TRADES: Trade[] = [
  { id: 't-1003', timestamp: '2026-11-10 14:22:09', side: 'BUY', playerId: 'haaland', shares: 2, price: 175.00, fee: 1.75, leverage: 1, status: 'FILLED' },
  { id: 't-1002', timestamp: '2026-11-09 10:05:55', side: 'BUY', playerId: 'salah',   shares: 3, price: 81.00,  fee: 1.22, leverage: 1, status: 'FILLED' },
  { id: 't-1001', timestamp: '2026-11-08 16:41:33', side: 'BUY', playerId: 'salah',   shares: 2, price: 84.00,  fee: 0.84, leverage: 1, status: 'FILLED' },
]

const TIMEFRAME_CONFIG: Record<Timeframe, { points: number; volatility: number; label: (i: number, points: number) => string }> = {
  '7D':  { points: 7,  volatility: 1.5,  label: (i, n) => { const d = new Date(); d.setDate(d.getDate() - (n - 1 - i)); return `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}` } },
  '1M':  { points: 30, volatility: 3.0,  label: (i, n) => { const d = new Date(); d.setDate(d.getDate() - (n - 1 - i)); return `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}` } },
  '3M':  { points: 90, volatility: 5.0,  label: (i, n) => { const d = new Date(); d.setDate(d.getDate() - (n - 1 - i)); return `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}` } },
  '1Y':  { points: 52, volatility: 8.0,  label: (i) => { const d = new Date(); d.setDate(d.getDate() - (51 - i) * 7); return `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}` } },
  ALL:   { points: 60, volatility: 15.0, label: (i) => { const d = new Date(); d.setMonth(d.getMonth() - (59 - i)); return `${String(d.getMonth()+1).padStart(2,'0')}.${d.getFullYear()}` } },
}

function seededRandom(seed: number) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

function hashString(value: string) {
  let h = 0
  for (let i = 0; i < value.length; i++) h = (h * 31 + value.charCodeAt(i)) | 0
  return Math.abs(h)
}

export type ChartPoint = { label: string; price: number; isGwUpdate?: boolean; gw?: number }

export type PerformanceMatchData = {
  fixture_id?: number
  gw?: number
  opponent: string
  result: string
  benched?: boolean
  goals: number
  assists: number
  minutes: number
  clean_sheet: boolean
  yellow_card: boolean
  red_card: boolean
  own_goals: number
  penalties_missed: number
  penalties_saved: number
  tackles: number
  saves: number
  goals_conceded: number
  cbits: number
  recoveries: number
  xG: number
  xA: number
}

export type PerformanceHistoryRow = {
  id: string
  player_id: string
  recorded_at: string
  price_before: number
  price_after: number
  performance_delta_pct: number
  demand_delta_pct: number | null
  raw_points: number
  competition_weight: number
  match_data: PerformanceMatchData | null
}

export function buildHistory(player: Player, timeframe: Timeframe): ChartPoint[] {
  const { points, volatility, label } = TIMEFRAME_CONFIG[timeframe]
  const rand = seededRandom(hashString(player.id + timeframe))
  const steps: number[] = []
  for (let i = 0; i < points - 1; i++) steps.push((rand() - 0.47) * volatility)

  const series: number[] = [player.price]
  for (let i = steps.length - 1; i >= 0; i--) series.unshift(series[0] - steps[i])

  return series.map((price, i) => ({
    label: label(i, points),
    price: Math.round(price * 100) / 100,
  }))
}

export const formatUSD = (value: number) =>
  value.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const formatNumber = (value: number) =>
  value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const formatPct = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`

export const changePct = (player: Player) => ((player.price - player.open) / player.open) * 100

export function formatTimestamp(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
