// rows-tree — the tree over the pairs (row key, row id) of the state rows of the logical rows test format
// (src/rows-tree.ts), held to a model formed apart from it (rows-tree-model.mjs). What must hold:
//
//   - the root is a function of the set of pairs: not of their order, not of the way the tree came to hold them;
//   - a tree moved on by any sequence of changes has the root of a tree built from the pairs it then holds, over the
//     bound of a leaf in both directions and at any depth;
//   - any other set of pairs has another root;
//   - the encoding is the one stated (pinned roots).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { LEAF_PAIRS, RowTree, isTreeRoot, rootOf } from '../dist/rows-tree.js'
import { modelRoot } from './rows-tree-model.mjs'

const T = { timeout: 240_000 }
const S = crypto.subtle

/** a seeded generator (mulberry32): [0, 1) */
function seeded (seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** a key whose `<h>` begins with the hexadecimal digits `at` and is otherwise the digest of `n`; its group from `n` too */
function keyAt (at, n) {
  const d = createHash('sha256').update(String(n)).digest('hex')
  return `r/${Buffer.from(d.slice(52, 64), 'hex').toString('base64url')}/${Buffer.from((at + d).slice(0, 48), 'hex').toString('base64url')}`
}
const pairsAt = (at, from, count, id = 'm.0') => Array.from({ length: count }, (_, i) => ({ key: keyAt(at, from + i), id }))
/** where crafted keys go: anywhere, one top byte, one child of it, one grandchild, and a place 7 nodes down */
const PLACES = ['', '5a', '5a3', '5a3f', '5a3f0c1d']
const shuffled = (xs, R) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }

test('tree: the root equals the model at every size around the bounds, in one place of any depth and spread; whatever the order of the input', T, async () => {
  assert.equal(LEAF_PAIRS, 256)
  const R = seeded(1)
  const seen = new Set()
  for (const at of PLACES) for (const n of [0, 1, 2, 255, 256, 257, 258, 600]) {
    const pairs = pairsAt(at, 0, n), want = modelRoot(pairs)
    assert.equal(await rootOf(pairs, S), want, `${n} at ${at}`)
    assert.equal(await rootOf(shuffled(pairs, R), S), want, `${n} at ${at}, in another order`)
    assert.equal(await rootOf([...pairs].reverse(), S), want, `${n} at ${at}, backwards`)
    assert.ok(isTreeRoot(want))
    if (n > 0) { assert.ok(!seen.has(want)); seen.add(want) }
  }
  // several full places beside each other, at once
  const mixed = PLACES.flatMap((at, i) => pairsAt(at, 10_000 * i, 300))
  assert.equal(await rootOf(shuffled(mixed, R), S), modelRoot(mixed))
})

test('tree: the encoding, pinned — the empty tree, one pair, a leaf of two in key order, a split', T, async () => {
  const sha = (b) => createHash('sha256').update(b).digest()
  const empty = await rootOf([], S)
  assert.equal(empty, sha(Buffer.concat([Buffer.from([1]), Buffer.alloc(256 * 32)])).toString('base64url'))
  assert.equal(empty, 'i0n83JchFodP53mPZLFtOGLulaqN_ikGcKSuFmTjEB8')
  const [a, b] = [`r/AAAAAAAA/${'B'.repeat(32)}`, `r/CCCCCCCC/${'B'.repeat(32)}`] // `<h>` begins with 00000100: top byte 4
  const top = (leaf) => sha(Buffer.concat([Buffer.from([1]), Buffer.alloc(4 * 32), leaf, Buffer.alloc(251 * 32)])).toString('base64url')
  assert.equal(await rootOf([{ key: a, id: 'm.0' }], S), top(sha(`\u000043:${a}3:m.0`)))
  assert.equal(await rootOf([{ key: b, id: 'm.12' }, { key: a, id: 'm.0' }], S), top(sha(`\u000043:${a}3:m.043:${b}4:m.12`)))
  assert.equal(await rootOf(pairsAt('5a', 0, 257), S), '8U4GAu1BegaKE0HEgREbXfFA-gLfaOiNzwMuZIt1ZbA')
})

/** a random change of the pairs `held` (a Map key → id): adds in the places given, replacements, deletions */
function change (held, R, { adds, puts, dels }, next) {
  const del = [], set = [], keys = shuffled([...held.keys()], R)
  for (let i = 0; i < dels && keys.length > 0; i++) del.push(keys.pop())
  for (let i = 0; i < puts && keys.length > 0; i++) set.push({ key: keys.pop(), id: next.id() })
  for (let i = 0; i < adds; i++) set.push({ key: keyAt(PLACES[Math.floor(R() * PLACES.length)], `new ${next.n++}`), id: next.id() })
  return { set: shuffled(set, R), del }
}
const apply = (held, { set, del }) => { for (const k of del) held.delete(k); for (const p of set) held.set(p.key, p.id) }
const pairsOf = (held) => [...held].map(([key, id]) => ({ key, id }))

test('tree: moved on by generated sequences of adds, replacements and deletions it has the root of the tree built from what it holds, and the tree it was moved on from is unchanged', T, async (t) => {
  let commits = 0, crossed = 0
  for (let seed = 1; seed <= 40; seed++) {
    const R = seeded(seed), held = new Map()
    const next = { n: 0, c: 0, id: () => `m.${next.c++}` }
    // begins near a bound: 256 pairs less or more in one place
    const at = PLACES[seed % PLACES.length]
    for (const p of pairsAt(at, 0, [0, 1, 250, 256, 257, 262, 520][seed % 7])) held.set(p.key, p.id)
    let tree = await RowTree.of(pairsOf(held), S)
    for (let i = 0; i < 25; i++) {
      const before = tree, was = tree.root, size = held.size
      // now growing, now shrinking, now both; now a few, now hundreds
      const big = R() < 0.2 ? 200 : 6
      const grow = R() < 0.5
      const c = change(held, R, { adds: grow ? Math.floor(R() * big) : 0, puts: Math.floor(R() * 5), dels: grow ? Math.floor(R() * 2) : Math.floor(R() * big) }, next)
      apply(held, c)
      tree = await tree.after(c)
      commits++
      if ((size > 256) !== (held.size > 256)) crossed++
      const label = `seed ${seed}, change ${i}`
      assert.equal(tree.root, await rootOf(pairsOf(held), S), label)
      if (i % 8 === 0) assert.equal(tree.root, modelRoot(pairsOf(held)), `${label}: the model`)
      assert.equal(tree.size, held.size, label)
      assert.equal(before.root, was, label)
      assert.equal(before.size, size, label)
    }
    // down to nothing: the root of the empty tree again
    tree = await tree.after({ set: [], del: [...held.keys()] })
    assert.equal(tree.root, await rootOf([], S))
  }
  t.diagnostic(`${commits} changes, ${crossed} over the bound of one leaf in the number of all pairs`)
  assert.ok(crossed > 5)
})

test('tree: one pair to and fro over the bound, at every depth — split and merged at the same number, no margin; a change of nothing leaves the root', T, async () => {
  for (const at of PLACES) {
    const pairs = pairsAt(at, 0, 257), last = pairs[256]
    const small = await rootOf(pairs.slice(0, 256), S), large = await rootOf(pairs, S)
    let tree = await RowTree.of(pairs.slice(0, 256), S)
    for (let i = 0; i < 3; i++) {
      tree = await tree.after({ set: [last], del: [] })
      assert.equal(tree.root, large, at)
      tree = await tree.after({ set: [], del: [last.key] })
      assert.equal(tree.root, small, at)
    }
    assert.equal((await tree.after({ set: [], del: [] })).root, small)
    // one goes and another comes in the same change
    const other = { key: keyAt(at, 'other'), id: 'm.9' }
    assert.equal((await tree.after({ set: [other], del: [pairs[3].key] })).root, modelRoot([...pairs.slice(0, 256).filter((_, i) => i !== 3), other]), at)
  }
})

test('tree: another set of pairs has another root — an id changed, a pair missing, one too many, the ids of two keys exchanged, the same in another group; in a leaf and below a split', T, async () => {
  for (const at of PLACES) for (const n of [2, 256, 300]) {
    const pairs = pairsAt(at, 0, n).map((p, i) => ({ ...p, id: `m.${i}` })), right = await rootOf(pairs, S)
    const group = (key) => key.replace(/^r\/.{8}/, 'r/________')
    const others = {
      'an id': pairs.map((p, i) => (i === 1 ? { ...p, id: 'x.1' } : p)),
      'a pair missing': pairs.slice(1),
      'a pair too many': [...pairs, { key: keyAt(at, 'more'), id: 'm.900' }],
      'a pair again under another key': [...pairs, { key: keyAt(at, 'more'), id: pairs[0].id }],
      'two ids exchanged': pairs.map((p, i) => (i < 2 ? { ...p, id: pairs[1 - i].id } : p)),
      'a key of another group': pairs.map((p, i) => (i === 0 ? { ...p, key: group(p.key) } : p)),
    }
    const seen = new Set([right])
    for (const [label, xs] of Object.entries(others)) {
      const root = await rootOf(xs, S)
      assert.ok(!seen.has(root), `${label}, ${n} at ${at}`)
      seen.add(root)
    }
  }
})

/** a WebCrypto that keeps what it hashes */
const recording = (inputs) => ({ digest: async (_a, bytes) => { inputs.push(Buffer.from(bytes)); return S.digest('SHA-256', bytes) } })

test('tree: what is hashed — leaves and nodes begin with different bytes, every pair is framed by its lengths, no input comes from two sets of pairs', T, async () => {
  const inputs = []
  for (const at of PLACES) await rootOf(pairsAt(at, 0, 400), recording(inputs))
  for (const b of inputs) {
    if (b[0] === 1) { assert.ok([1 + 256 * 32, 1 + 16 * 32].includes(b.length)); continue }
    assert.equal(b[0], 0)
    // read back by the lengths alone
    let at = 1
    const text = b.toString('latin1'), keys = []
    while (at < text.length) {
      const m = /^(\d+):/.exec(text.slice(at, at + 8)), key = text.slice(at + m[0].length, at + m[0].length + Number(m[1]))
      at += m[0].length + key.length
      const k = /^(\d+):/.exec(text.slice(at, at + 8))
      at += k[0].length + Number(k[1])
      keys.push(key)
    }
    assert.ok(keys.length >= 1 && keys.length <= 256)
    assert.ok(keys.every((k, i) => i === 0 || keys[i - 1] < k), 'in key order')
  }
  // a leaf whose text is cut elsewhere is another leaf
  const h = 'B'.repeat(32)
  const roots = await Promise.all([[['r/AAAAAAAA/' + h, '1.1']], [['r/AAAAAAAA/' + h, '1.13']], [['r/AAAAAAAA/' + h, '11.3']]].map((x) => rootOf(x.map(([key, id]) => ({ key, id })), S)))
  assert.equal(new Set(roots).size, 3)
})

test('tree: a change recomputes the touched path only — a leaf and the nodes above it; an empty child costs no digest', T, async () => {
  const inputs = []
  const pairs = [...pairsAt('', 0, 6000), ...pairsAt('5a3', 10_000, 300)]
  const tree = await RowTree.of(pairs, recording(inputs))
  assert.ok(inputs.length > 256)
  for (const [label, c, digests] of [
    ['nothing', { set: [], del: [] }, 0],
    ['one pair in a leaf of the top', { set: [{ key: pairs[0].key, id: 'x.1' }], del: [] }, 2],
    ['one pair three nodes down', { set: [{ key: pairs[6000].key, id: 'x.1' }], del: [] }, 4],
  ]) {
    inputs.length = 0
    assert.notEqual((await tree.after(c)).root === tree.root, digests > 0, label)
    assert.equal(inputs.length, digests, label)
  }
  inputs.length = 0
  await rootOf([], recording(inputs))
  assert.equal(inputs.length, 1)
})

test('tree: keys that agree in the whole of `<h>` and differ in their group cannot be split — one leaf at the end of `<h>`, whatever their number', T, async () => {
  const same = (n) => Array.from({ length: n }, (_, i) => ({ key: `r/${Buffer.from([0, 0, 0, 0, i >> 8, i & 255]).toString('base64url')}/${'A'.repeat(32)}`, id: 'm.0' }))
  const root = await rootOf(same(300), S)
  assert.equal(root, modelRoot(same(300)))
  const grown = await (await RowTree.of(same(256), S)).after({ set: same(300).slice(256), del: [] })
  assert.equal(grown.root, root)
  assert.equal((await grown.after({ set: [], del: same(300).slice(256).map((p) => p.key) })).root, await rootOf(same(256), S))
})

test('tree: what no set of rows gives is a TypeError — a key twice, a key that is no row key, the deletion of a pair the tree does not hold, a key set twice or set and deleted', T, async () => {
  const pairs = pairsAt('', 0, 300), [a, b] = pairs
  for (const bad of [[a, a], [a, { key: a.key, id: 'x.1' }], [{ key: 'r/x', id: 'm.0' }], [{ key: `r/AAAAAAAA/${'.'.repeat(32)}`, id: 'm.0' }]]) await assert.rejects(rootOf(bad, S), TypeError)
  const tree = await RowTree.of(pairs, S)
  for (const c of [
    { set: [], del: [keyAt('', 'absent')] }, { set: [], del: [a.key, a.key] }, { set: [b, b], del: [] }, { set: [a], del: [a.key] },
    { set: [], del: ['r/x'] },
  ]) await assert.rejects(tree.after(c), TypeError)
  assert.equal(tree.root, await rootOf(pairs, S))
})

/** what is no row key, and what is no id of a commit */
const H = 'A'.repeat(32)
const NO_KEYS = {
  'a short `<h>`': 'r/AAAAAAAA/AA', 'a `<h>` one short': `r/AAAAAAAA/${H.slice(1)}`, 'a `<h>` one long': `r/AAAAAAAA/${H}A`,
  'another prefix': `x/AAAAAAAA/${H}`, 'no prefix': `AAAAAAAA/${H}`, 'the key of an attempt': 'a/m.0',
  'a group one short': `r/AAAAAAA/${H}`, 'a group one long': `r/AAAAAAAAA/${H}`, 'no group': `r/${H}`,
  'a character of no key at the end of `<h>`': `r/AAAAAAAA/${H.slice(1)}.`, 'one in the group': `r/AAAA.AAA/${H}`,
  'a line break after it': `r/AAAAAAAA/${H}\n`, 'the empty text': '', 'a number': 7, 'a list of one key': [`r/AAAAAAAA/${H}`],
}
const NO_IDS = { 'the empty text': '', 'a slash': 'm/0', 'a character beyond ASCII': 'm.é', 'one too long': 'm'.repeat(239), 'a number': 7, 'nothing': undefined }

test('tree: the form of every key and id is judged before anything else, whatever the shape — alone, among 255 and 256 pairs in one branch, among 600; in the build and in a change, set or deleted: a TypeError, no digest formed, the tree as it was', T, async () => {
  const inputs = [], subtle = recording(inputs)
  const refused = async (p, label) => { inputs.length = 0; await assert.rejects(p(), (e) => e instanceof TypeError && /that is no (row key|id of a commit)$/.test(e.message), label); assert.equal(inputs.length, 0, `${label}: no digest`) }
  const bad = [...Object.entries(NO_KEYS).map(([label, key]) => [`key, ${label}`, { key, id: 'm.0' }]), ...Object.entries(NO_IDS).map(([label, id]) => [`id, ${label}`, { key: `r/AAAAAAAA/${H}`, id }])]
  // the branch of `<h>` of the short key: its two characters are the first byte
  for (const n of [0, 254, 255, 256, 599]) {
    const pairs = pairsAt('00', 0, n), tree = await RowTree.of(pairs, subtle), was = tree.root
    for (const [label, pair] of bad) {
      const at = `${label}, beside ${n}`
      await refused(() => RowTree.of([...pairs, pair], subtle), `${at}: built`)
      await refused(() => tree.after({ set: [pair], del: [] }), `${at}: set`)
      if (label.startsWith('key')) await refused(() => tree.after({ set: [], del: [pair.key] }), `${at}: deleted`)
    }
    assert.deepEqual([tree.root, tree.size, await rootOf(pairs, S)], [was, n, was])
    const more = { key: `r/AAAAAAAA/${H}`, id: 'm.1' }
    assert.equal((await tree.after({ set: [more], del: [] })).root, modelRoot([...pairs, more]), `beside ${n}: the tree goes on`)
  }
})

test('tree: the form of a root — base64url of 32 bytes, no other spelling', T, async () => {
  const root = await rootOf([], S)
  assert.equal(root.length, 43)
  assert.equal(Buffer.from(root, 'base64url').toString('base64url'), root)
  assert.ok(isTreeRoot(root) && isTreeRoot('A'.repeat(43)))
  // the last character carries four bits: the others of the alphabet are no canonical spelling
  for (const x of ['', root.slice(1), root + 'A', root + '=', 'A'.repeat(42) + 'B', 'A'.repeat(42) + '+', ' ' + root.slice(1), root + '\n', 7, null, undefined, [root]]) assert.equal(isTreeRoot(x), false, JSON.stringify(x))
})
