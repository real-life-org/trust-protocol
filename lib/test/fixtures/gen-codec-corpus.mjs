#!/usr/bin/env node
// gen-codec-corpus — records what today's codec says about every case of the corpus (../codec-corpus.mjs) in
// codec-corpus/outcomes.json: per case its outcome, per mutation kind the number of cases, and what no base could carry.
//
//   node test/fixtures/gen-codec-corpus.mjs           write the file (from lib/, after `npm run build`)
//   node test/fixtures/gen-codec-corpus.mjs --check   fail if the file differs from what the codec says
//
// codec-corpus.test.mjs holds the codec to the file. Rewrite it only for a change of the codec that is meant;
// the diff of the file is the list of what that change accepts or refuses differently.
import { readFileSync, writeFileSync } from 'node:fs'
import { generate, outcomeOf, MUTATIONS, EXPECTED } from '../codec-corpus.mjs'

const { cases, uncovered, bases } = await generate()
const counts = Object.fromEntries(Object.keys(MUTATIONS).map((k) => [k, 0]))
const out = {}
for (const c of cases) {
  if (Object.hasOwn(out, c.name)) throw new Error(`gen-codec-corpus: two cases named ${c.name}`)
  counts[c.kind]++
  out[c.name] = outcomeOf(c)
}
const accepted = Object.values(out).filter((o) => o.ok).length
// one case per line, so that a change of the codec shows as the lines of the cases it changes
const head = { about: 'what decodeState and encodeState say today about each case of test/codec-corpus.mjs (written by test/fixtures/gen-codec-corpus.mjs)', bases, counts, accepted, refused: cases.length - accepted, uncovered }
const text = JSON.stringify(head, null, 1).slice(0, -2) + ',\n "cases": {\n' + Object.entries(out).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n') + '\n }\n}\n'
if (process.argv.includes('--check')) {
  if (readFileSync(EXPECTED, 'utf8') !== text) { console.error('codec-corpus/outcomes.json differs from what the codec says'); process.exit(1) }
} else {
  writeFileSync(EXPECTED, text)
  console.log(`${cases.length} cases, ${accepted} accepted; uncovered: ${uncovered.length}`)
}
