// The test run names every test file: what test/run.mjs lists is exactly the *.test.mjs files of this folder
// (this file among them), with or without a shell that expands patterns, and the `test` script calls it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { testFiles } from './run.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))

test('the test run lists every *.test.mjs of lib/test, and nothing else', () => {
  const onDisk = readdirSync(here).filter((f) => /\.test\.mjs$/.test(f)).map((f) => `test/${f}`).sort()
  assert.ok(onDisk.length > 100, 'the folder holds the suite')
  assert.deepEqual(testFiles(), onDisk)
  assert.ok(testFiles().includes('test/test-run.test.mjs'))
  // run without any shell, as a process of its own: the same set
  const listed = execFileSync(process.execPath, [`${here}run.mjs`, '--list'], { encoding: 'utf8' }).trim().split('\n')
  assert.deepEqual(listed, onDisk)
})

test('the test script of the package is the test run, with no pattern a shell would have to expand', () => {
  const script = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.test
  assert.equal(script, 'node test/run.mjs')
})
