// The measuring scripts read their arguments through one strict function (measure-args.mjs): the rule itself,
// and that every measure-*.mjs script that takes arguments ends with 2 on what the rule refuses, before it
// builds a stock.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { count, measureArgs } from './measure-args.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const NO_NUMBER = ['Infinity', '2.5', '0', '-1', 'NaN', 'abc', '9007199254740992', '1e1', '0x2', ' 2', '02', '', undefined]

test('a count is a positive safe integer in plain digits', () => {
  for (const t of NO_NUMBER) assert.equal(count(t), null, String(t))
  assert.deepEqual(['1', '15', '9007199254740991'].map(count), [1, 15, 9007199254740991])
})

test('measureArgs: defaults, switches, options with their operand, sizes once and ascending; anything else is null', () => {
  const spec = { switches: ['recognition', 'check'], options: { base: 100, runs: 15 } }
  assert.deepEqual(measureArgs(['300', '100', '300'], spec), { sizes: [100, 300], recognition: false, check: false, base: 100, runs: 15 })
  assert.deepEqual(measureArgs(['--check', '--base', '2', '4', '--runs', '1'], spec), { sizes: [4], recognition: false, check: true, base: 2, runs: 1 })
  assert.deepEqual(measureArgs(['7'], { switches: ['recognition'] }), { sizes: [7], recognition: false })
  const refused = [
    [], ['--runs', '1'], // no size
    ['2', '--runs'], ['2', '--base'], ['--runs', '--base', '2', '2'], // an option without its operand
    ['--runs', '1', '--runs', '1', '100'], ['--check', '--check', '100'], // twice
    ['--fast', '100'], ['two'], ['100', '--recognition=1'], // unknown, no number
    ['--base', '4', '2'], ['--base', '2', '3'], // off the base
    ...NO_NUMBER.filter((v) => v !== undefined).flatMap((v) => [['--runs', v, '100'], ['--base', v, '100'], [v]]),
  ]
  for (const argv of refused) assert.equal(measureArgs(argv, spec), null, JSON.stringify(argv))
  // an option of another script is unknown here
  assert.equal(measureArgs(['--runs', '1', '100'], { switches: ['recognition'] }), null)
})

test('every measuring script that reads arguments reads them through measureArgs and ends with 2 before building a stock', () => {
  const scripts = readdirSync(here).filter((f) => /^measure-.*\.mjs$/.test(f) && f !== 'measure-args.mjs' && !f.endsWith('.test.mjs'))
  const reading = scripts.filter((f) => readFileSync(here + f, 'utf8').includes('process.argv'))
  assert.deepEqual(reading, [], 'a measuring script reads process.argv itself instead of measureArgsOrExit')
  const using = scripts.filter((f) => readFileSync(here + f, 'utf8').includes('measureArgsOrExit('))
  assert.ok(using.length >= 4, `scripts through the one parser: ${using.join(', ')}`)
  for (const f of using) {
    for (const argv of [['--runs', 'Infinity', '100'], ['100', '--runs'], ['1.5'], []]) {
      const r = spawnSync(process.execPath, [here + f, ...argv], { encoding: 'utf8', timeout: 20000 })
      assert.equal(r.status, 2, `${f} ${argv.join(' ')}`)
      assert.equal(r.stdout, '', `${f} ${argv.join(' ')}: measures nothing`)
      assert.match(r.stderr, /^usage:/, f)
    }
  }
})

test('measure-rows-tree refuses a stock smaller than the four rows its commit changes, before building any, and measures the smallest it takes', () => {
  const run = (...argv) => spawnSync(process.execPath, [here + 'measure-rows-tree.mjs', '--runs', '1', ...argv], { encoding: 'utf8', timeout: 20000 })
  for (const argv of [['1'], ['3'], ['3', '1000']]) {
    const r = run(...argv)
    assert.deepEqual([r.status, r.stdout], [2, ''], argv.join(' '))
    assert.match(r.stderr, /^usage:.*at least 4 rows/, argv.join(' '))
  }
  const r = run('4', '5', '1000')
  assert.deepEqual([r.status, r.stderr], [0, ''])
  for (const size of [4, 5, 1000]) assert.match(r.stdout, new RegExp(`^\\| ${size} \\| commit of 5 \\|`, 'm'))
})
