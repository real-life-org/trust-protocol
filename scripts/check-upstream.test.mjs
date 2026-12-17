// scripts/check-upstream.mjs over made-up sources: no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { checkRegister, compare, planIssue, newsOf, report, ourIssue, SCAN_MS, SOURCE_MS } from './check-upstream.mjs'

const task = (over = {}) => ({ id: 't', title: 'Task', ours: '0.1', evidence: [{ file: 'a.ts', text: "x/0.1'" }], source: { kind: 'task', slug: 'x' }, ...over })
const reg = (...entries) => ({ entries })
const files = { 'a.ts': "T = 'https://trusttasks.org/spec/x/0.1'" }
const offline = (r, library = [files['a.ts']]) => checkRegister(r, { read: (p) => files[p] ?? null, library })
const bytes = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v))
const dirs = (...names) => names.map((name) => ({ name, type: 'dir' }))
const io = (answers) => {
  const at = (key) => (key in answers ? { status: 200, bytes: bytes(answers[key]) } : { status: 404, bytes: bytes('') })
  return { net: { github: async (p) => at(p), url: async (u) => at(u) }, readBytes: () => bytes('copy') }
}
const X = 'repos/trustoverip/dtgwg-trust-tasks-tf/contents/specs/x'

test('the register must say what the files say', () => {
  assert.deepEqual(offline(reg(task())), [])
  assert.match(offline(reg(task({ ours: '0.2' })))[0], /does not name 0\.2/)
  assert.match(offline(reg(task({ ours: '0.2', evidence: [{ file: 'a.ts', text: "x/0.2'" }] })))[0], /no longer contains/)
  for (const other of ['0.10', '0.1.2', '10.1', '2.0.1']) {
    assert.match(checkRegister(reg(task({ evidence: [{ file: 'b', text: `x/${other}'` }] })), { read: () => `x/${other}'`, library: [] })[0] ?? '', /does not name 0\.1/, other)
  }
  // prerelease and build suffixes are part of the version
  const mediator = (ours, text) => checkRegister(reg({ id: 'm', title: 'M', ours, evidence: [{ file: 'f', text }], source: { kind: 'release', repo: 'o/r' } }), { read: () => text, library: [] })
  assert.deepEqual(mediator('v0.45.0', 'mediator:v0.45.0@'), [])
  assert.deepEqual(mediator('v0.45.0-rc.1', 'mediator:v0.45.0-rc.1@'), [])
  assert.match(mediator('v0.45.0', 'mediator:v0.45.0-rc.1@')[0] ?? '', /does not name/)
  assert.match(mediator('v0.45.0', 'mediator:v0.45.0+build.7@')[0] ?? '', /does not name/)
  assert.match(mediator('v0.45.0-rc.1', 'mediator:v0.45.0@')[0] ?? '', /does not name/)
  assert.match(mediator('v0.45.0', 'mediator:v10.45.0@')[0] ?? '', /does not name/)
  // the shared number of differently worded versions still counts
  assert.deepEqual(mediator('Release 1.0', '"TSP 1.0"'), [])
  assert.match(offline(reg(task({ evidence: [] })))[0], /evidence is required/)
  assert.match(offline(reg(task(), task()))[0], /used twice/)
  assert.match(offline(reg(task({ source: { kind: 'guess' } })))[0], /unknown source kind/)
})

test('a registry task named in the library without an entry is an error, with and without a version', () => {
  assert.match(offline(reg(task()), ["'https://trusttasks.org/spec/y/z/0.3'"])[0], /task y\/z,/)
  assert.match(offline(reg(task()), ["'https://trusttasks.org/spec/y/'"])[0], /task y,/)
})

test('the newest version is the highest number, not the last name', async () => {
  const [row] = await compare(reg(task({ ours: '0.9' })), io({ [X]: dirs('0.10', '0.2', '0.9', 'drafts') }))
  assert.deepEqual([row.upstream, row.state], ['0.10', 'new'])
})

test('known holds for that version only; quiet never counts as news', async () => {
  const known = { upstream: '0.2', note: 'read' }
  const states = async (...v) => (await compare(reg(task({ known }), task({ id: 'q', quiet: true })), io({ [X]: dirs(...v) }))).map((r) => r.state)
  assert.deepEqual(await states('0.1'), ['same', 'same'])
  assert.deepEqual(await states('0.1', '0.2'), ['known', 'quiet'])
  assert.deepEqual(await states('0.1', '0.2', '0.3'), ['new', 'quiet'])
})

test('a source that cannot be read is neither the same nor a difference', async () => {
  const text = { id: 'w', title: 'W', ours: '1.0', source: { kind: 'text', repo: 'o/r', path: 'p', pattern: 'V ([^\\n]+)' }, link: 'l' }
  const rows = await compare(reg(task(), text, { ...text, id: 'm' }), io({ 'repos/o/r/contents/p': 'V @someone [x](y)' }))
  assert.deepEqual(rows.map((r) => r.state), ['unread', 'unread', 'unread'])
  assert.ok(!report(rows).includes('@someone'), 'foreign text does not reach the issue')
})

test('the latest url stops at the first 404 and fails on any other answer', async () => {
  const e = { id: 'c', title: 'C', ours: 'v1', source: { kind: 'latest-url', url: 'u{n}' }, link: 'l' }
  assert.equal((await compare(reg(e), io({ u1: 'a', u2: 'b' })))[0].upstream, 'v2')
  const down = { net: { url: async (u) => ({ status: u === 'u1' ? 200 : 503, bytes: bytes('') }) } }
  assert.equal((await compare(reg(e), down))[0].state, 'unread')
})

test('a copy is compared byte for byte', async () => {
  const e = { id: 'c', title: 'C', ours: 'identical', source: { kind: 'copy', url: 'u', file: 'f' }, link: 'l' }
  assert.equal((await compare(reg(e), io({ u: 'copy' })))[0].state, 'same')
  const [one] = await compare(reg(e), io({ u: 'copy\n' }))
  assert.equal(one.state, 'new')
  // a change that was read stays known; the next one is news
  const known = { ...e, known: { upstream: one.upstream, note: 'read' } }
  assert.equal((await compare(reg(known), io({ u: 'copy\n' })))[0].state, 'known')
  assert.equal((await compare(reg(known), io({ u: 'copy again' })))[0].state, 'new')
})

const row = (id, state, upstream = '0.2') => ({ id, title: id, ours: '0.1', link: 'l', state, ...(state === 'unread' ? { error: 'x answered 503' } : { upstream }) })
const after = (rows, existing) => { const p = planIssue(rows, existing); return { number: 1, state: p.state, body: p.body } }

test('the issue: none without news, one comment per news, closed when settled', () => {
  assert.equal(planIssue([row('a', 'same'), row('b', 'quiet'), row('c', 'known')], null), null)
  const first = planIssue([row('a', 'new')], null)
  assert.deepEqual([first.state, first.comment], ['open', null])
  const one = after([row('a', 'new')], null)
  assert.equal(planIssue([row('a', 'new')], one).comment, null)
  assert.match(planIssue([row('a', 'new', '0.3')], one).comment, /0\.3/)
  const second = planIssue([row('a', 'new'), row('b', 'new')], one)
  assert.ok(second.comment.includes('[b]') && !second.comment.includes('[a]'))
  const settled = planIssue([row('a', 'known')], one)
  assert.deepEqual([settled.state, settled.comment], ['closed', null])
  assert.deepEqual([planIssue([row('a', 'new', '0.3')], after([row('a', 'known')], one)).state], ['open'])
})

test('an outage keeps the issue open and is no news when it ends', () => {
  const one = after([row('a', 'new')], null)
  const out = after([row('a', 'unread')], one)
  assert.equal(out.state, 'open')
  assert.equal(planIssue([row('a', 'new')], out).comment, null)
})

test('a mark edited by hand does not break the run', () => {
  assert.match(planIssue([row('a', 'new')], { number: 1, state: 'open', body: '<!-- upstream-check {oops -->' }).comment, /\[a\]/)
  assert.deepEqual(newsOf([row('b', 'new'), row('a', 'new')]), ['a=0.2', 'b=0.2'])
})

test('a slow source has its own share of the scan: the sources after it are still read', async () => {
  let clock = 0
  // each request takes 15 s, and the context answers every version
  const net = { github: async (p) => { clock += 15_000; return { status: p === X ? 200 : 404, bytes: bytes(dirs('0.1', '0.2')) } }, url: async () => { clock += 15_000; return { status: 200, bytes: bytes('{}') } } }
  const ctx = { id: 'ctx', title: 'Ctx', ours: 'v1', source: { kind: 'latest-url', url: 'u{n}' }, link: 'l' }
  const rows = await compare(reg(task(), ctx, task({ id: 'later' })), { net, now: () => clock, deadline: SCAN_MS })
  assert.deepEqual(rows.map((r) => r.state), ['new', 'unread', 'new'])
  assert.match(rows[1].error, /longer than one source may/)
  assert.ok(clock <= 15_000 + SOURCE_MS + 15_000 + 15_000, 'the slow source stops at its share')
})

test('the end of the scan holds for every source: what was read stays, the rest is unread, the issue is still written', async () => {
  let clock = 0
  const net = { github: async () => { clock += 15_000; return { status: 200, bytes: bytes(dirs('0.1', '0.2')) } } }
  const many = Array.from({ length: 40 }, (_, i) => task({ id: `t${i}` }))
  const rows = await compare(reg(...many), { net, now: () => clock, deadline: SCAN_MS })
  const read = rows.filter((r) => r.state === 'new').length
  assert.equal(read, SCAN_MS / 15_000)
  assert.ok(rows.slice(read).every((r) => r.state === 'unread' && /not reached/.test(r.error)))
  assert.ok(clock <= SCAN_MS, 'no request starts after the end')
  const plan = planIssue(rows, null)
  assert.equal(plan.state, 'open')
  assert.ok(plan.body.includes('ours 0.1, upstream **0.2**'), 'the findings read before the end are reported')
})

test('the issue is found by its mark after a new title, and by its title where no body has the mark', () => {
  const body = planIssue([row('a', 'new')], null).body
  const renamed = { number: 7, title: 'Something else', body }
  const pr = { number: 8, title: 'Upstream versions: differences to look at', body, pull_request: {} }
  const old = { number: 3, title: 'Upstream versions: differences to look at', body: 'no mark' }
  assert.equal(ourIssue([old, pr, renamed]).number, 7)
  assert.equal(ourIssue([old, pr]).number, 3)
  assert.equal(ourIssue([pr]), null)
  // the renamed issue is updated and closed like any other
  const settled = planIssue([row('a', 'known')], { ...renamed, state: 'open' })
  assert.equal(settled.state, 'closed')
})
