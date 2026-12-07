import { NextResponse } from 'next/server'

export const runtime = 'edge'
export const revalidate = 3600 // cache 1 hour — teams don't change

export async function GET() {
  try {
    const res = await fetch('https://fantasy.premierleague.com/api/bootstrap-static/', {
      headers: { 'User-Agent': 'PLX/1.0' },
      next: { revalidate: 3600 },
    })
    if (!res.ok) return NextResponse.json({ teams: [] }, { status: 200 })
    const data = await res.json()
    // Only return teams — no need to send 2MB of player data to the browser
    return NextResponse.json({ teams: data.teams }, {
      headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200' },
    })
  } catch {
    return NextResponse.json({ teams: [] }, { status: 200 })
  }
}
