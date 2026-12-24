#!/usr/bin/env node
// measure-text-bytes — what it costs to count the UTF-8 bytes of 32 MiB of record values: unit by unit
// (text-bytes.mjs) and as the library counts (`recordTextBytes`), and to check and measure one commit of them
// (`recordCommitMeasure`). Not part of `npm test`. No arguments:
//
//   node --expose-gc --max-semi-space-size=1024 test/measure-text-bytes.mjs     (from lib/, after `npm run build`)
//
// Values of 192 KiB, as the fragments of a large row, and of 300 bytes, in the scripts a state has. Times are medians
// of seven runs after two that are not counted. Memory is what one more run adds to the heap and to the buffers beside
// it, from a collected heap on; it is what the run allocates as long as nothing is collected meanwhile, which the large
// young generation is for. Without `--expose-gc` it is not measured.
import { recordCommitMeasure, recordTextBytes } from '../dist/record-store.js'
import { plainTextBytes } from './text-bytes.mjs'

const TOTAL = 32 * 1024 * 1024, RUNS = 7
const random = (n) => { let s = ''; while (s.length < n) s += Math.random().toString(36).slice(2); return s.slice(0, n) }
/** a flat string, as one read from JSON is */
const flat = (s) => JSON.parse(JSON.stringify(s))
const KINDS = {
  'ASCII, 192 KiB each': () => random(192 * 1024),
  'ASCII, 300 bytes each': () => random(300),
  'one letter in 36 of two bytes, 192 KiB': () => random(190 * 1024).replaceAll('a', 'é'),
  'ASCII and one €, 192 KiB': () => random(192 * 1024 - 3) + '€',
  'half of the bytes in emoji, 192 KiB': () => 'abcd😀'.repeat(24 * 1024),
}
const median = (fn) => {
  const t = []
  for (let i = 0; i < RUNS + 2; i++) { const a = performance.now(); fn(); if (i > 1) t.push(performance.now() - a) }
  return t.sort((a, b) => a - b)[RUNS >> 1].toFixed(1)
}
const used = () => { const m = process.memoryUsage(); return m.heapUsed + m.external }
const memory = (fn) => {
  if (typeof globalThis.gc !== 'function') return '-'
  globalThis.gc()
  const before = used()
  fn()
  return ((used() - before) / 1024).toFixed(0)
}
const cost = (fn) => `${median(fn)} | ${memory(fn)}`
const sum = (count, values) => { let n = 0; for (const v of values) n += count(v); return n }

console.log('| 32 MiB of values | values | unit by unit ms | KiB | recordTextBytes ms | KiB | recordCommitMeasure of all ms | KiB |')
console.log('|---|---:|---:|---:|---:|---:|---:|---:|')
for (const [name, make] of Object.entries(KINDS)) {
  const values = []
  for (let bytes = 0; bytes < TOTAL;) { const v = flat(make()); values.push(v); bytes += Buffer.byteLength(v) }
  if (sum(plainTextBytes, values) !== sum(recordTextBytes, values)) throw new Error(`${name}: the counts differ`)
  const change = { kind: 'write', head: 'h', put: values.map((value, i) => ({ key: `r/${i}`, value })) }
  const costs = [() => sum(plainTextBytes, values), () => sum(recordTextBytes, values), () => recordCommitMeasure('t', change)].map(cost)
  console.log(`| ${name} | ${values.length} | ${costs.join(' | ')} |`)
}
