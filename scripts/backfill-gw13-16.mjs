/**
 * Backfill GW13–16 sequentially using the shared runUpdate logic.
 * Run from the PlX root:
 *   node --import tsx/esm scripts/backfill-gw13-16.mjs
 */

import { runUpdate } from '../lib/update-prices.js'
import { config } from 'dotenv'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
config({ path: resolve(__dirname, '../.env.local') })

const GW_START = 13
const GW_END   = 16

for (let gw = GW_START; gw <= GW_END; gw++) {
  console.log(`\n${'='.repeat(50)}`)
  console.log(`Processing GW${gw}...`)
  console.log('='.repeat(50))
  try {
    const result = await runUpdate({
      targetRound: gw,
      verbose: true,
    })
    console.log(`\nGW${gw} done:`, result)
  } catch (err) {
    console.error(`GW${gw} failed:`, err)
    process.exit(1)
  }
}

console.log('\nAll done.')
