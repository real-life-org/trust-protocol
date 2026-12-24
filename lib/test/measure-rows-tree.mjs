#!/usr/bin/env node
// measure-rows-tree — what the tree over the state rows (src/rows-tree.ts) costs at stocks of any number of rows, and
// which SHA-256 it should use: WebCrypto's, or the library's own synchronous one (src/sha256.ts). Not part of `npm test`.
//
//   node test/measure-rows-tree.mjs 13000 45000 65000 90000            (from lib/, after `npm run build`)
//   node test/measure-rows-tree.mjs --runs 9 13000
//
// The keys are random, as derived ones are. Per size: the leaves and nodes hashed by a build and by a commit of five
// changes (three replacements, one new row, one deleted: so a size is at least 4) and their bytes; the time of both as
// the library runs them (WebCrypto); and the time of the hashing alone, over the very same inputs, by each of the two.
// Where the shape splits by a byte below the top instead of by four bits, the number of digests of a build is counted
// beside it. Times are medians of `--runs` runs after one warm-up run. The machine is shared: the load average is
// printed.
import os from 'node:os'
import { randomBytes } from 'node:crypto'
import { RowTree } from '../dist/rows-tree.js'
import { sha256Hex } from '../dist/sha256.js'
import { measureArgsOrExit } from './measure-args.mjs'

/** the standing rows a commit changes: three replaced, one deleted */
const CHANGED = 4
const USAGE = `usage: node test/measure-rows-tree.mjs [--runs <n>] <rows> …   (each at least ${CHANGED} rows)`
const { runs, sizes } = measureArgsOrExit(USAGE, { options: { runs: 7 } })
if (sizes.some((n) => n < CHANGED)) { console.error(USAGE); process.exit(2) }
const S = crypto.subtle
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
async function time (fn) {
  await fn()
  const t = []
  for (let i = 0; i < runs; i++) { const t0 = performance.now(); await fn(); t.push(performance.now() - t0) }
  return median(t).toFixed(2)
}
const load = () => os.loadavg().map((x) => x.toFixed(1)).join(' / ')
const groups = Array.from({ length: 40 }, () => randomBytes(6).toString('base64url'))
const mark = randomBytes(16).toString('hex')
const pair = (n) => ({ key: `r/${groups[n % groups.length]}/${randomBytes(24).toString('base64url')}`, id: `${mark}.${n % 100}` })
/** a WebCrypto that keeps what it hashes */
const recording = (inputs) => ({ digest: (a, b) => { inputs.push(new Uint8Array(b)); return S.digest(a, b) } })
/** the digests of a build whose nodes below the top split by the next byte too */
function byByte (pairs) {
  const count = (ps, at) => {
    if (at > 0 && ps.length <= 256) return ps.length === 0 ? 0 : 1
    const kids = new Map()
    for (const p of ps) { const b = p.h[at]; if (!kids.has(b)) kids.set(b, []); kids.get(b).push(p) }
    return 1 + [...kids.values()].reduce((n, k) => n + count(k, at + 1), 0)
  }
  return count(pairs.map((p) => ({ h: Buffer.from(p.key.slice(-32), 'base64url') })), 0)
}

console.log(`# load average at start (1/5/15 min): ${load()}; ${os.cpus().length} cpus; node ${process.versions.node}; ${runs} runs per median`)
console.log('\n| rows | what | digests | bytes hashed | as the library runs it, ms | hashing alone, WebCrypto, ms | hashing alone, the library\'s own, ms | digests if split by a byte |')
console.log('|---:|---|---:|---:|---:|---:|---:|---:|')
for (const size of sizes) {
  const made = Array.from({ length: size }, (_, i) => pair(i))
  const pairs = [...made].sort((a, b) => (a.key < b.key ? -1 : 1))
  const tree = await RowTree.of(pairs, S)
  // the first ones made: their places are random. Rows at even steps of the key order are not: the order is by group
  // first, and at the start of a group stand the smallest `<h>`, which all share one leaf
  const [gone, ...replaced] = made.slice(0, CHANGED).map((p) => p.key)
  const change = { set: [...replaced.map((key) => ({ key, id: 'x.1' })), pair(1)], del: [gone] }
  const seen = { build: [], commit: [] }
  await RowTree.of(pairs, recording(seen.build))
  await (await RowTree.of(pairs, { digest: (a, b) => { seen.commit.push(new Uint8Array(b)); return S.digest(a, b) } }).then((t) => { seen.commit.length = 0; return t })).after(change)
  for (const [what, inputs, run] of [['build', seen.build, () => RowTree.of(pairs, S)], ['commit of 5', seen.commit, () => tree.after(change)]]) {
    const texts = inputs.map((b) => Buffer.from(b.map((x) => x & 127)).toString('latin1')) // the same lengths: sha256.ts takes text
    const own = await time(() => { for (const t of texts) sha256Hex(t) })
    const web = await time(() => Promise.all(inputs.map((b) => S.digest('SHA-256', b))))
    console.log(`| ${size} | ${what} | ${inputs.length} | ${inputs.reduce((n, b) => n + b.length, 0)} | ${await time(run)} | ${web} | ${own} | ${what === 'build' ? byByte(pairs) : ''} |`)
  }
}
console.log(`\n# load average at the end (1/5/15 min): ${load()}`)
