/**
 * Deletes all player_performance_history rows for GW13–16 fixtures
 * so the backfill can recompute them with the updated pricing formula.
 */

import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
config({ path: resolve(__dirname, '../.env.local') })

const supabase = createClient(
  process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
)

// Fetch GW13–16 fixture IDs from FPL
const fixtureIds = []
for (let gw = 13; gw <= 16; gw++) {
  const res = await fetch(`https://fantasy.premierleague.com/api/fixtures/?event=${gw}`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  })
  const fixtures = await res.json()
  fixtureIds.push(...fixtures.map(f => String(f.id)))
  console.log(`GW${gw}: ${fixtures.length} fixtures (IDs: ${fixtures.map(f => f.id).join(', ')})`)
}

console.log(`\nDeleting rows for ${fixtureIds.length} fixture IDs...`)

// Delete rows where match_data->fixture_id is in our list
// Supabase doesn't support JSON contains with 'in', so delete per fixture
let deleted = 0
for (const fid of fixtureIds) {
  const { error, count } = await supabase
    .from('player_performance_history')
    .delete({ count: 'exact' })
    .eq('match_data->>fixture_id', fid)
  if (error) console.error(`Error deleting fixture ${fid}:`, error.message)
  else { deleted += count ?? 0; console.log(`Fixture ${fid}: deleted ${count} rows`) }
}

console.log(`\nTotal deleted: ${deleted} rows`)
