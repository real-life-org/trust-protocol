// outbox-envelope-fixture — a hub among people who really receive and acknowledge, over the one-value store or the
// logical rows, and beside it the same hub whose store puts back the envelope an item gave up with its delivery:
// the library as it is, but for the bytes in the outbox (outbox-envelope.test.mjs, measure-outbox-envelope.mjs).
import { createHolderOn } from '../dist/holder-api.js'
import { oneValue } from '../dist/engine-persistence.js'
import { logicalRows } from '../dist/engine-logical.js'
import { triasOf } from '../dist/state.js'
import { InMemoryRecordStore, InMemoryStore, writeLogicalStockFrom } from '../dist/testing.js'
import { digestDoc, iso, jcs, seal } from '../dist/index.js'
import { fixedEntropy } from './delta-stock.mjs'
import { noteModule } from './pair-fixture.mjs'
import { hubKeys, peer, peerKeys } from './resume-budget-fixture.mjs'
import { under } from './rows-logical-fixture.mjs'

export const STAR = 'https://real-life.org/trust-tasks/spec/star/0.2'
export const GSTAR = 'https://real-life.org/trust-tasks/spec/group-star/0.1'
export const isStar = (type) => type === STAR || type === GSTAR
export const bytes = (x) => Buffer.byteLength(jcs(x))

/** a persistence that puts back what a delivered item gave up: the state codec 17 also takes, of an item delivered
 *  before it */
export const keepingEnvelopes = (of) => (ctx) => {
  const p = of(ctx)
  return {
    ...(p.capacity ? { capacity: p.capacity } : {}),
    read: (k) => p.read(k), open: () => p.open(), settle: (u, read) => p.settle(u, read), prepareWrite: (v, c) => p.prepareWrite(v, c),
    admit (before, next) {
      const outbox = {}
      for (const [d, it] of Object.entries(next.outbox)) outbox[d] = it.envelope === undefined && before.outbox[d]?.envelope !== undefined ? { ...it, envelope: before.outbox[d].envelope } : it
      return p.admit(before, { ...next, outbox })
    },
  }
}

/** A state with the envelopes of the delivered stars left out: what the two hubs have in common. */
export function trimmed (s) {
  const outbox = Object.fromEntries(Object.entries(s.outbox).map(([d, it]) => {
    if (!isStar(it.type) || triasOf(it) !== 'delivered') return [d, it]
    const { envelope: _, ...rest } = it
    return [d, rest]
  }))
  return { ...s, outbox }
}

/** The hub over `state`: `rows` over the logical rows, else over the one value; `kept` with the envelopes put back.
 *  `reopen` opens the same store again. */
export async function hub (state, tag, { rows = false, kept = false, modules = [], invariants = true } = {}) {
  let over
  if (rows) {
    const records = new InMemoryRecordStore()
    await writeLogicalStockFrom(records.connect(), state, under)
    over = () => logicalRows(records.connect(), under)
  } else {
    const store = new InMemoryStore()
    await store.commit(null, state)
    over = () => () => oneValue(store)
  }
  let n = 0
  const open = () => createHolderOn(kept ? keepingEnvelopes(over()) : over(), { keys: hubKeys, entropy: fixedEntropy(`${tag}/${n++}`) }, { invariants, modules })
  const H = { h: await open(), read: async () => (await H.h.snapshot()).state, async reopen () { await H.h.close(); H.h = await open() } }
  return H
}

/** A human act that issues one document of `type` on a relationship: `doc.send {type, rel, text}`. */
export const sendModule = () => ({
  name: 'doc',
  commands: {
    'doc.send': {
      human: true,
      async prepare (ctx, { type, rel, text }) {
        const r = ctx.snapshot.relationships[rel], t = r.tuples.at(-1), S = ctx.crypto.subtle
        const own = await ctx.keys.anchorOf(t.ownPairLabel)
        const doc = { id: ctx.entropy.id('doc.id'), type, issuer: own.anchor, recipient: t.counterpartAnchor, threadId: ctx.entropy.id('thread.id'), issuedAt: iso(ctx.when), payload: { text } }
        const envelope = await seal(doc, t.counterpartKeyAgreement, { ephSeed: ctx.entropy.bytes('seal.eph', 32), nonce: ctx.entropy.bytes('seal.nonce', 12) }, S)
        return { digest: await digestDoc(doc, S), envelope, type, threadId: doc.threadId, recipient: { contactId: r.contactId, rkid: t.rkid, keyAgreement: t.counterpartKeyAgreement } }
      },
      apply: (state, p) => ({ state, outbound: [p.value] }),
    },
  },
})

/** The i-th person met, who takes notes too. */
export async function person (i) {
  const state = await (await peer(i)).read()
  const store = new InMemoryStore()
  await store.commit(null, state)
  return createHolderOn(() => oneValue(store), { keys: peerKeys, entropy: fixedEntropy('person/' + i) }, { modules: [noteModule()] })
}
