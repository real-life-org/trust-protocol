#!/usr/bin/env node
// gen-flows — the stocks of views-flows.mjs as a library of codec 16 left them, and what each flow left when
// that library ran it: flows.json. It ran once, on the library at codec 16 (0.52.1, the commit before codec 17),
// and does not run with today's library: the stocks are kept as written, and trust-views.test.mjs runs today's
// library from them and holds it to what was recorded.
//
// Per stock: `world`, every person's pair sides and stored state with the documents held back (views-flows.mjs
// `frozen`); `left`, per flow what it said and A's sender sides after it (`outcomeOf`). Each flow ran over a world
// opened from the frozen one, as the test opens it. The holders draw their ids and keys at random: a second run
// writes other documents, and the same outcomes.
import { writeFileSync } from 'node:fs'
import { CODEC } from '../../../dist/internal.js'
import { STOCKS, FLOWS, frozen, thawed, outcomeOf } from '../../views-flows.mjs'

if (CODEC !== 16) throw new Error(`gen-flows: this ran at codec 16; the library is at codec ${CODEC}`)
const out = { about: 'the stocks of test/views-flows.mjs written by the library at codec 16 (0.52.1), and what each flow left under it (test/fixtures/views-v16/gen-flows.mjs)', stocks: {} }
for (const [stock, flows] of Object.entries(FLOWS)) {
  const world = await frozen(await STOCKS[stock]())
  const left = {}
  for (const [name, flow] of Object.entries(flows)) { const w = await thawed(world); left[name] = await outcomeOf(w, await flow(w)) }
  out.stocks[stock] = { world, left }
}
writeFileSync(new URL('./flows.json', import.meta.url), JSON.stringify(out) + '\n')
console.log(`flows.json written: ${Object.entries(out.stocks).map(([s, x]) => `${s} (${Object.keys(x.left).length} flows)`).join(', ')}`)
