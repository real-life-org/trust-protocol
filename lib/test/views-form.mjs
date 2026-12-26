// The two forms a state keeps the views of the star and the group star in, for the tests: the form of codec 17
// (each content once in `trustViews`, a sender side naming it by digest) and the form before it (the content at
// every sender side: `snapshot` beside `snapshotDigest`, `view` beside `viewDigest` at every salt in flight).
// Written apart from the library's migration, from the two forms alone, so a test can say what the migration
// has to produce.

const SIDES = [['starOut', 'star'], ['groupStarOut', 'groupStar']]
const tuplesOf = (s, f) => Object.fromEntries(Object.entries(s.relationships).map(([id, r]) => [id, { ...r, tuples: r.tuples.map(f) }]))

/** A state in the form before codec 17 as codec 17 keeps it (the `codec` member is left as it is) */
export const tabled = (s) => {
  const trustViews = { star: {}, groupStar: {} }
  const relationships = tuplesOf(s, (t) => {
    const out = { ...t }
    for (const [side, kind] of SIDES) {
      const { snapshot, ...o } = t[side]
      if (o.snapshotDigest !== null) trustViews[kind][o.snapshotDigest] = snapshot
      out[side] = { ...o, inflight: Object.fromEntries(Object.entries(o.inflight).map(([salt, { view, ...f }]) => { trustViews[kind][f.viewDigest] = view; return [salt, f] })) }
    }
    return out
  })
  return { ...s, relationships, trustViews }
}

/** A state of codec 17 in the form before it (the `codec` member is left as it is); views no sender side names
 *  have no place in that form and are left out; a delivered star without its envelope, which that form has always,
 *  gets a stand-in */
export const inlined = (s) => {
  const { trustViews, ...rest } = s
  const outbox = Object.fromEntries(Object.entries(s.outbox).map(([d, it]) => [d, it.envelope !== undefined ? it : { ...it, envelope: { rkid: it.recipient.keyAgreement, epk: 'e', nonce: 'n', ciphertext: 'c' } }]))
  return { ...rest, outbox, relationships: tuplesOf(s, (t) => {
    const out = { ...t }
    for (const [side, kind] of SIDES) {
      const o = t[side]
      out[side] = { ...o, snapshot: o.snapshotDigest === null ? null : trustViews[kind][o.snapshotDigest], inflight: Object.fromEntries(Object.entries(o.inflight).map(([salt, f]) => [salt, { ...f, view: trustViews[kind][f.viewDigest] }])) }
    }
    return out
  }) }
}

const SIDE_KIND = { starOut: 'star', groupStarOut: 'groupStar' }
/** The content of a sender side's baseline as the state keeps it (null where it has none); `side` is `starOut`
 *  or `groupStarOut` */
export const baseline = (s, tuple, side = 'starOut') => (tuple[side].snapshotDigest === null ? null : s.trustViews[SIDE_KIND[side]][tuple[side].snapshotDigest])
/** The content a salt in flight carries, as the state keeps it */
export const flying = (s, tuple, salt, side = 'starOut') => s.trustViews[SIDE_KIND[side]][tuple[side].inflight[salt].viewDigest]
