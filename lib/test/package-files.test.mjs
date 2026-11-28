// package-files: every module the package's entry points load is in the
// `files` list of package.json. The other tests import from `dist/` in the
// working tree and pass whether or not a module would be published; a module
// missing from `files` breaks every consumer at import.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

/** Whether a path relative to the package root is covered by one `files` entry (`dir/`, `name.*`, or the path itself). */
const published = (path) => PKG.files.some((f) => f.endsWith('/') ? path.startsWith(f) : f.endsWith('.*') ? path.startsWith(f.slice(0, -1)) : path === f)

/** Every relative module a file imports or re-exports, statically or by import(). */
function importsOf (file) {
  const text = readFileSync(file, 'utf8')
  const out = []
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) out.push(resolve(dirname(file), m[1]))
  return out
}

test('every module reachable from an entry point of the package is published', () => {
  const entries = Object.values(PKG.exports).flatMap((e) => typeof e === 'string' ? [e] : [e.default, e.import].filter(Boolean))
  assert.ok(entries.length >= 5)
  const seen = new Set()
  const queue = entries.map((e) => join(ROOT, e))
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    queue.push(...importsOf(file))
  }
  assert.ok(seen.size > entries.length)
  const missing = [...seen].map((f) => relative(ROOT, f).split('\\').join('/')).filter((p) => !published(p)).sort()
  assert.deepEqual(missing, [])
})
