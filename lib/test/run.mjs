// The library's test run: every test/*.test.mjs, each named to `node --test` as an argument of its own. The
// files are listed here and not by a pattern on the command line, because a pattern is expanded by the shell
// (not by every shell) or by node (not before Node 21): under Node 20 a pattern that arrives unexpanded names
// no file. The run fails when no test file is found. Further arguments go to node before the files
// (for example `npm test -- --test-name-pattern=cut`).
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('.', import.meta.url))
export const testFiles = () => readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => `test/${f}`)

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = testFiles()
  if (process.argv.includes('--list')) { console.log(files.join('\n')); process.exit(0) }
  if (files.length === 0) { console.error('test/run.mjs: no test file found in lib/test'); process.exit(1) }
  const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'inherit' })
  if (r.error) { console.error(`test/run.mjs: ${r.error.message}`); process.exit(1) }
  process.exit(r.status ?? 1)
}
