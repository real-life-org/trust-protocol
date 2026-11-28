// Probes for scripts/check-doc-specs.mjs.
//   usage: node --test scripts/check-doc-specs.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { parseSpecs, parseLibrary, checkDeclarations, pendingPages } from './check-doc-specs.mjs'

const DOCS = 'apps/site/src/content/docs'
const page = (specs) => `---\ntitle: T\ndescription: D\n${specs === undefined ? '' : `specs: ${specs}\n`}---\n\nBody with specs: [not, frontmatter]\n`

const repo = (pages, specFiles = ['access-layer', 'trust-layer', 'membership-tasks']) => {
  const root = mkdtempSync(join(tmpdir(), 'docspecs-'))
  mkdirSync(join(root, 'spec/archive'), { recursive: true })
  for (const s of specFiles) writeFileSync(join(root, 'spec', `${s}.md`), `# ${s}\n`)
  for (const [path, text] of Object.entries(pages)) {
    mkdirSync(join(root, DOCS, path, '..'), { recursive: true })
    writeFileSync(join(root, DOCS, path), text)
  }
  return root
}

test('the specs list is read from the frontmatter only', () => {
  assert.deepEqual(parseSpecs(page('[access-layer, trust-layer]')), ['access-layer', 'trust-layer'])
  assert.deepEqual(parseSpecs(page('[]')), [])
  assert.equal(parseSpecs(page(undefined)), null)
})

test('every page declares its specs, and only specifications that exist', () => {
  const root = repo({
    'understand/groups.md': page('[access-layer, membership-tasks]'),
    'get-started/try-it.md': page('[]'),
    'understand/trust.md': page(undefined),
    'reference/tasks.mdx': page('[access-layer, delivery-contract]'),
  })
  assert.deepEqual(checkDeclarations(root).map((e) => [e.file, e.msg]), [
    [`${DOCS}/reference/tasks.mdx`, 'specs names delivery-contract, which is no specification in spec/'],
    [`${DOCS}/understand/trust.md`, 'no specs: in the frontmatter (use [] for a page that rests on no specification)'],
  ])
})

// ── what makes a page pending ───────────────────────────────────────────

const block = (body) => `<!-- spec-status -->\n${body}\n<!-- /spec-status -->\n\n`
const boxed = (specs, box, text) => page(specs).replace('Body', `<!-- spec-box -->\n${box}\n<!-- /spec-box -->\n\n${text}`)

test('a specification whose frozen text changed makes its pages pending; a change of its status block alone does not', () => {
  const root = repo({ 'understand/groups.md': page('[access-layer]'), 'understand/trust.md': page('[trust-layer]') })
  writeFileSync(join(root, 'spec/access-layer.md'), `${block('new status')}# access-layer\nedited\n`)
  writeFileSync(join(root, 'spec/trust-layer.md'), `${block('new status')}# trust-layer\n`)
  const base = new Map([['spec/access-layer.md', `${block('old status')}# access-layer\n`], ['spec/trust-layer.md', `${block('old status')}# trust-layer\n`]])
  assert.deepEqual(pendingPages(root, ['spec/access-layer.md', 'spec/trust-layer.md', 'spec/archive/access-layer-0.56.md'], { base }), [
    { file: `${DOCS}/understand/groups.md`, specs: ['access-layer'] },
  ])
})

test('a specification whose state in spec/status.json changed makes its pages pending', () => {
  const root = repo({ 'get-started/try-it.md': page('[access-layer, trust-layer]'), 'understand/trust.md': page('[trust-layer]') })
  writeFileSync(join(root, 'spec/status.json'), JSON.stringify({ documents: [{ file: 'access-layer.md', state: 'Built' }, { file: 'trust-layer.md', state: 'Built' }] }))
  assert.deepEqual(pendingPages(root, ['spec/status.json'], { baseStates: new Map([['trust-layer.md', 'Built']]) }), [
    { file: `${DOCS}/get-started/try-it.md`, specs: ['access-layer'] },
  ])
})

test('a page whose generated regions changed while its handwritten text stayed is pending', () => {
  const file = `${DOCS}/understand/groups.md`
  const root = repo({ 'understand/groups.md': boxed('[access-layer]', 'Access: built.', 'Text.') })
  const base = new Map([[file, boxed('[access-layer]', 'Access: not built.', 'Text.')]])
  assert.deepEqual(pendingPages(root, ['spec/status.json', file], { base }), [{ file, specs: [], generated: true }])
})

test('a box set for the first time on a page otherwise unchanged makes it pending', () => {
  const file = `${DOCS}/understand/groups.md`
  const root = repo({ 'understand/groups.md': boxed('[access-layer]', 'Access: built.', 'Text.') })
  const base = new Map([[file, page('[access-layer]').replace('Body', 'Text.')]])
  assert.deepEqual(pendingPages(root, [file], { base }), [{ file, specs: [], generated: true }])
})

test('a page edited by hand, or new, is not pending, whatever else changed', () => {
  const file = `${DOCS}/understand/groups.md`
  const root = repo({ 'understand/groups.md': boxed('[access-layer]', 'Access: built.', 'Text, edited.'), 'understand/new.md': page('[access-layer]') })
  const base = new Map([[file, boxed('[access-layer]', 'Access: not built.', 'Text.')], [`${DOCS}/understand/new.md`, null]])
  assert.deepEqual(pendingPages(root, ['spec/access-layer.md', file, `${DOCS}/understand/new.md`], { base }), [])
})

// ── the repository's own mapping ────────────────────────────────────────

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const pendingFor = (spec) => pendingPages(ROOT, [`spec/${spec}.md`]).map((p) => p.file.slice(DOCS.length + 1))

test('pages that state protocol rules are pending when those specifications change', () => {
  for (const spec of ['encounter-layer', 'identity-layer', 'trust-layer', 'access-layer', 'membership-tasks', 'replication-contract', 'delivery-contract']) {
    assert.ok(pendingFor(spec).includes('understand/why.mdx'), `why.mdx for ${spec}`)
  }
  for (const spec of ['encounter-layer', 'trust-layer', 'access-layer', 'membership-tasks', 'delivery-contract']) {
    assert.ok(pendingFor(spec).includes('get-started/try-it.md'), `try-it.md for ${spec}`)
  }
  assert.ok(pendingFor('encounter-layer').includes('get-started/implement.md'))
  for (const spec of ['identity-layer', 'trust-layer', 'delivery-contract', 'adapter-vti-mediator']) assert.ok(pendingFor(spec).includes('get-started/implement.md'), `implement.md for ${spec}`)
})

test('pages that list registered task types are pending when a registering specification changes', () => {
  for (const spec of ['delivery-contract', 'membership-tasks', 'message-tasks', 'trust-layer', 'access-layer']) {
    for (const page of ['understand/foundations.md', 'reference/trust-tasks.md']) {
      assert.ok(pendingFor(spec).includes(page), `${page} for ${spec}`)
    }
  }
})

test('only the generated glossary rests on no specification', () => {
  const none = []
  for (const dir of ['understand', 'get-started', 'reference']) {
    for (const f of readdirSync(join(ROOT, DOCS, dir))) {
      if (parseSpecs(readFileSync(join(ROOT, DOCS, dir, f), 'utf8'))?.length === 0) none.push(`${dir}/${f}`)
    }
  }
  assert.deepEqual(none, ['reference/glossary.mdx'])
})

// ── library releases ────────────────────────────────────────────────────

const libPage = (specs, flag) => page(specs).replace('---\n\n', `library: ${flag}\n---\n\n`)

test('library: true in the frontmatter marks a page that describes the library', () => {
  assert.equal(parseLibrary(libPage('[]', 'true')), true)
  assert.equal(parseLibrary(page('[]')), false)
  const root = repo({ 'get-started/implement.md': libPage('[]', 'yes') })
  assert.deepEqual(checkDeclarations(root).map((e) => e.msg), ['library: must be true or false'])
})

test('a library release makes the library pages pending unless the same change touches them', () => {
  const root = repo({
    'get-started/implement.md': libPage('[trust-layer]', 'true'),
    'get-started/other.md': libPage('[]', 'true'),
    'understand/groups.md': page('[access-layer]'),
  })
  const changed = ['lib/package.json', `${DOCS}/get-started/other.md`]
  assert.deepEqual(pendingPages(root, changed, { release: true }), [
    { file: `${DOCS}/get-started/implement.md`, specs: [], library: true },
  ])
  assert.deepEqual(pendingPages(root, changed, { release: false }), [])
  assert.deepEqual(pendingPages(root, ['spec/trust-layer.md'], { release: true }), [
    { file: `${DOCS}/get-started/implement.md`, specs: ['trust-layer'], library: true },
    { file: `${DOCS}/get-started/other.md`, specs: [], library: true },
  ])
})

test('the Implement page follows every library release', () => {
  assert.ok(pendingPages(ROOT, ['lib/package.json'], { release: true }).some((p) => p.file.endsWith('get-started/implement.md')))
})
