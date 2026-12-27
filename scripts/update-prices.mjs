/**
 * Manual price update script. Run after each matchday.
 *
 *   node --import tsx/esm scripts/update-prices.mjs
 *   node --import tsx/esm scripts/update-prices.mjs --round 17
 */

import { runUpdate } from '../lib/update-prices.js'

const roundArg = process.argv.indexOf('--round')
const targetRound = roundArg !== -1 ? Number(process.argv[roundArg + 1]) : undefined

runUpdate({ targetRound, verbose: true })
  .then(r => console.log('\nDone:', r))
  .catch(err => { console.error(err); process.exit(1) })
