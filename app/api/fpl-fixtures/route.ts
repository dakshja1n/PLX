import { NextResponse } from 'next/server'

export const runtime = 'edge'
export const revalidate = 300 // cache 5 minutes

export async function GET() {
  try {
    const res = await fetch('https://fantasy.premierleague.com/api/fixtures/', {
      headers: { 'User-Agent': 'PLX/1.0' },
      next: { revalidate: 300 },
    })
    if (!res.ok) return NextResponse.json([], { status: 200 })
    const data = await res.json()
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' },
    })
  } catch {
    return NextResponse.json([], { status: 200 })
  }
}
