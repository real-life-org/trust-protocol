// trust/star — the star on the holder (lib Stage 2, PR 4b): star@2 as the
// registered task star/0.2 (5.1–5.2a), reconciled per recipient (5.4),
// and the machinery the group star (trust/group-star.ts) shares with it:
// the sender's salt scope, baseline automaton and in-flight deliveries,
// and the receiver's assembly per (tuple, salt), on HolderState.
//
// Rule numbers: bare four-digit numbers are RLTP-TRU (trust-layer.md).
//
// What it registers (through trustModule, trust/mapping.ts):
//   sweep  trust.star    resume's reconciliation: per contact and live
//                        relationship, the view against the baseline;
//                        where they differ, the class is on and the scope
//                        can issue, one production under the next salt
//   task   star/0.2      (proof absent) reception: assembly, completion,
//                        the accepted snapshot
//   ack    star/0.2      completion of a salt by the verified acks of
//                        every chunk (5660)
//
// The sender (5.4). The view (5610/5620) is the set of (member, anchor
// head) over the admitted entries, member = the entry id, sorted by
// member; every recipient gets the same view. A production takes the
// snapshot, assigns lastSalt + 1, builds the chunks blinded under the
// tuple's pair secret (KeyProvider.agree on the tuple's rkid), stamps one
// fresh threadId on every chunk of the salt (entropy thread.id), and
// commits `lastSalt`, `inflight[salt] = {viewDigest, digests, acked: []}`, the view
// under its digest in `state.trustViews` where it does not stand there yet, and
// the outbox items in one transition (5090, 5110); the outbound leaves
// only after that commit. Chunk retries are the outbox's, byte-identical
// down to the envelope and the threadId (Delivery 4.2). Completion: the
// verified ack of a chunk marks it acked in its inflight entry; the last
// one runs the baseline automaton (5670): s > H sets H = s and S = the
// view sent under s (its digest: the view stands in `state.trustViews`), s ≤ H changes nothing; the salt and every in-flight
// salt at or below the new H leave `inflight`. No rollback (5680).
//
// Choices this file makes where note and spec leave them open:
//   - an available delivery contact (5690) is a resume. A divergence is
//     delivered once per view: no new salt while an in-flight salt above
//     H carries exactly the current view and none of its chunks has
//     failed (the outbox retries it byte-identical). A view that changes
//     again, or a delivery the outbox gives up (failed, its horizon or the
//     adapter's verdict) leaves the divergence standing, and the next
//     resume ships the current view under a fresh, higher salt (5680)
//   - completion counts verified delivery-acks only, never an adapter's
//     `delivered` report (ports.ts DeliveryReport, 5660)
//   - superseded salts are not withdrawn from the outbox: their retries
//     run to the horizon like any item (no trias state says "superseded"),
//     and the receiver refuses them (5150) or answers a cached duplicate
//   - needing delivery and completing are kept apart: a delivery with a
//     failed chunk no longer counts as in flight (the next resume issues a
//     fresh salt), but its inflight entry (viewDigest, digests, acked) stays as
//     long as any of its outbox items exists, so a late ack still completes
//     it (5660; the automaton then advances on s > H only, 5670). It leaves
//     when the last of its items has left the outbox (tick's key-retention):
//     at the tuple's next production and by tick (retainInflight)
//   - a view stands once in `state.trustViews[kind]`, under its digest, for
//     every tuple and salt that names it: a scope holds digests only. A
//     view a scope names is there (the commit that issues a salt writes
//     it); one that no scope names any more is left standing by the
//     transition that dropped the last name and leaves by tick, as its last
//     step (namedViews)
//   - the star goes on every live relationship of the contact (2820), the
//     active-head tuple of each, lagging ones included (6595); a contact
//     with no entry yet is a recipient like any other (2760: every contact)
//   - the scope cannot issue once `exhausted` (set by the commit that
//     issues 10¹⁸−1, 2600) and nothing is produced; state loss (5100) is
//     not modelled: a restored state carries its lastSalt
//   - a production whose key agreement is unavailable (the counterpart key
//     invalid or the own key not released) is skipped silently and stays
//     pending
//
// The receiver (5.2a). One open assembly per tuple and artifact
// (Tuple.starIn.assembly); its chunks are kept as {digest, threadId,
// body}. The checks, in order: the arrival tuple is a live active head
// (5360); salt above the completed high-water mark (5150) and above the
// lower bound (5366); not below the open assembly (5340); the MAC under
// the salt's key (5080); then against the assembly: a higher salt
// displaces it (5330); seq above the resource limit discards (5365);
// another threadId (5280), a repeated seq of other bytes (5260), a second
// last (5270), a seq beyond last (5290) reject the delivery; the same
// digest again is a repeat, acked, no change (5250). On completion the
// union must be strictly ascending (5300, 5310). A rejection (the chunk is
// authenticated: its MAC verified) and a resource-limit discard (5365)
// both commit as receive.ts TaskDiscarded, disposition `discarded` with
// reason `rejected` or `resource-limit`: the assembly is dropped and the
// discarded delivery's salt becomes the lower bound, so no later chunk of it is acked and the
// delivery never completes (5366); the completed hwm stays. Checks before
// the MAC (salt rules) and a failed MAC are plain refusals that touch
// nothing, so an unauthenticated chunk can discard no assembly. Every other chunk before completion is acked on its
// own (Delivery: every chunk is acked); only the completing chunk
// changes the accepted snapshot, advances hwm (5140, 5350) and announces
// star.accepted, all in its ack's transaction.
//
// Choices on the receiver side:
//   - the resource limit is a bound on seq, and by it on bytes: an open
//     assembly of a star holds at most ASSEMBLY_LIMIT.star = 21 chunks
//     (21 504 entries), under STAR_ASSEMBLY_BYTES in the stored state; a
//     chunk with a higher seq discards the assembly (5365, 5366). A sender
//     needs a relationship and no more to open one, so this is what one
//     counterpart can make the holder keep unasked
//   - star data over that bound, which a state written under a higher limit
//     can hold, is let go, open or accepted, by the next chunk of that
//     counterpart that changes its star's scope and by a tick, one
//     relationship a piece (starsWithinBound; tick-room.ts). An open
//     assembly that holds a seq above the limit is discarded as above, by a
//     chunk of its own delivery too. An accepted star of more entries than
//     the limit carries leaves with its matches. That is this library's own
//     policy, no rule of the specification: 5365 speaks of an open assembly
//     alone. hwm stays at its salt, so it is not taken again (5150), and the
//     next star within the limit is; its sender holds it as delivered and
//     issues another only when its own view changes. The group star and the probe have
//     had their limits since they are received: a state holds none over them
//   - `accepted` keeps the whole assembled union with its salt and the
//     matches (6160): the entry ids of the holder's other contacts one of
//     whose held anchors (the entry's anchor head, every relationship's
//     held head and both ends of every held lineage link, 6390) blinds to
//     a value in it. When the holder comes to hold new anchors for a
//     contact (the anchor mapping's acceptance: entry commit, advanced
//     head, new links), the mapping transition re-matches every accepted
//     star against them (starBlinds in its preparation, rematchStars in
//     its apply). Matches only grow: held anchors are never dropped
import { iso, jcs } from '../core.js'
import type { Json } from '../core.js'
import { digestDoc, xRawOfMk } from '../crypto.js'
import { seal } from '../delivery.js'
import { macKey, macUBy } from '../anchor.js'
import { turn } from '../util-turn.js'
import { PLAINTEXT_MAX, STAR_CHUNK, buildStarChunks, starChunkMacOk, starChunkOk, starKeyOf, strictlyAscending } from '../star.js'
import type { StarChunk } from '../star.js'
import { tupleByRkid } from '../receive.js'
import { sha256Hex } from '../sha256.js'
import type { Arrival, ReceivedDocument, TaskDiscarded, TaskRefusal } from '../receive.js'
import type { AckHandler, Applied, EventDraft, OutboundDraft, PrepareCtx, SweepHandler, TaskHandler } from '../engine.js'
import { triasOf } from '../state.js'
import type { Assembly, Contact, Dec, HolderState, Relationship, SeqIn, SeqOut, StarIn, StarPair, TrustClass, Tuple } from '../state.js'
import { ADMISSION_BOUND, activeTuple, classOnToward, entryOf, entryRelationships, findContact } from './state.js'
import { TASK_NAMESPACE } from '../task-uri.js'
import type { WorkPiece } from '../events.js'
import type { Room, RowChange } from '../resume-room.js'
import { expiry, goes, without } from '../tick-room.js'

/** The registered task type that carries star@2 (Delivery §4.4, 5640). */
export const STAR_TYPE = TASK_NAMESPACE + 'star/0.2'

/**
 * What the open star assembly of one tuple may take in the stored state, in
 * bytes. The largest honest star measured (test/measure-star-assembly.mjs),
 * all its chunks held at once: 300 contacts, 1 chunk, 24 272 bytes; 1 000,
 * 1 chunk, 48 336; 3 000, 3 chunks, 144 964; 10 000, 10 chunks, 483 164.
 * The entries it carries are a multiple of the step a star is padded to
 * (star.ts), so padding moves no star over the limit.
 * 1 MiB is twice the star of 10 000 contacts, with room.
 */
export const STAR_ASSEMBLY_BYTES = 1_048_576
/** The most one held star chunk takes there: 1 024 entries of 47 bytes
 *  (5200), its digest, its thread, and the longest salt. Every member has a
 *  fixed form: the chunk passed the closed schema before it is held
 *  (taskOf's decode, starChunkOk) and the thread is a UUID by the document
 *  profile, so nothing a sender chooses makes one larger. */
export const STAR_HELD_BYTES = 48_400

/** The receiver's resource limit (5365): the highest seq an open assembly
 *  takes, per artifact. The star's follows from its bytes: 21 chunks. The
 *  others are at most 2.4 MB (group star) and 0.8 MB (probe) in the stored
 *  state. */
export const ASSEMBLY_LIMIT = Object.freeze({ star: Math.floor(STAR_ASSEMBLY_BYTES / STAR_HELD_BYTES), groupStar: 64, probe: 64 })

const te = new TextEncoder()
const inc = (d: Dec): Dec => (BigInt(d) + 1n).toString()
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const refuse = (reason: TaskRefusal['reason'], ref?: string): TaskRefusal => ({ ok: false, reason, ...(ref ? { ref } : {}) })

// ── the artifact descriptor shared with the group star ─────────────────

/** One reconciled, chunked artifact on a tuple: its scopes and how it
 *  builds and completes. V is a view element, A what a completed
 *  delivery leaves behind on the receiver. */
export interface Artifact<V, A> {
  kind: 'star' | 'groupStar'
  type: string
  cls: TrustClass
  /** the rule a malformed chunk fails */
  malformedRef: string
  out (t: Readonly<Tuple>): SeqOut<V>
  withOut (t: Readonly<Tuple>, o: SeqOut<V>): Tuple
  inn (t: Readonly<Tuple>): SeqIn<A>
  withIn (t: Readonly<Tuple>, i: SeqIn<A>): Tuple
  /** the reconciliation view toward contact `c` on relationship `rel` (sync) */
  view (state: Readonly<HolderState>, c: Readonly<Contact>, rel: Readonly<Relationship>): V[]
  /** the view depends on state.contacts alone, the same toward every
   *  recipient: computed once per contacts record */
  uniform: boolean
  /** the chunks of one production */
  build (ctx: PrepareCtx, p: { shared: Uint8Array, own: string, tuple: Readonly<Tuple>, salt: Dec, view: V[] }): Promise<Json[] | null>
  chunkOk (chunk: unknown): boolean
  macOk (ctx: PrepareCtx, p: { shared: Uint8Array, from: string, own: string, salt: Dec, chunk: Json }): Promise<boolean>
  /** the entries a chunk body carries, in order */
  entries (body: Json): Json[]
  /** whether an accepted delivery is over what `limit` chunks carry; absent
   *  where the limit was never higher */
  over? (accepted: A, limit: number): boolean
  /** the completed delivery: its union validated and evaluated */
  complete (ctx: PrepareCtx, p: { shared: Uint8Array, from: string, own: string, salt: Dec, union: Json[], rel: Readonly<Relationship>, tuple: Readonly<Tuple> }):
    Promise<{ ok: true, accepted: A, memory?: Record<string, Json> } | { ok: false, ref: string }>
}

type Body = { salt: Dec, seq: Dec, last: boolean }
const bodyOf = (chunk: Json): Body & Record<string, Json> => (chunk as { body: Body & Record<string, Json> }).body

// ── the sender ─────────────────────────────────────────────────────────

/** One live recipient: a contact and the active-head tuple of one of its
 *  live relationships (2820). */
export interface Recipient { contact: Contact, rel: Relationship, tuple: Tuple }

/** Every contact's live relationships, by contact id, then relationship
 *  order; a relationship behind two entries under the one its
 *  verifications go to (2146), once. */
export function recipients (state: Readonly<HolderState>): Recipient[] {
  const out: Recipient[] = []
  for (const contact of Object.values(state.contacts).sort((a, b) => cmp(a.id, b.id))) {
    for (const rel of entryRelationships(state, contact)) {
      if (rel.chainedInto !== null || entryOf(state, rel)?.id !== contact.id) continue
      const tuple = activeTuple(rel)
      if (tuple && !tuple.deactivated) out.push({ contact, rel, tuple })
    }
  }
  return out
}

/** 2600: the scope has issued its maximum, or would exceed the wire domain. */
const canIssue = (o: Readonly<SeqOut<unknown>>): boolean => !o.exhausted && BigInt(o.lastSalt) < ADMISSION_BOUND

/** An in-flight salt above H carrying exactly this view, none of whose
 *  chunks has failed: the divergence is being delivered. */
const inFlight = (state: Readonly<HolderState>, o: Readonly<SeqOut<unknown>>, viewDigest: string): boolean =>
  Object.entries(o.inflight).some(([salt, f]) => BigInt(salt) > BigInt(o.hwm) && f.viewDigest === viewDigest && canComplete(state, f))

/** A uniform view, once per contacts record (the record is replaced on
 *  every change of a contact, so the cache cannot go stale). */
const uniformViews = new WeakMap<object, Map<string, { view: unknown[], digest: string }>>()

/** The digest of a view: SHA-256 over its JCS form. Views are compared by
 *  it (the baseline's snapshotDigest, an inflight entry's viewDigest),
 *  never re-serialized per comparison. */
export const viewDigest = (view: readonly unknown[]): string => sha256Hex(jcs(view))

/** The view toward a recipient and its digest. */
function viewAt<V, A> (art: Artifact<V, A>, state: Readonly<HolderState>, r: Recipient): { view: V[], digest: string } {
  if (!art.uniform) { const view = art.view(state, r.contact, r.rel); return { view, digest: viewDigest(view) } }
  let byKind = uniformViews.get(state.contacts)
  if (!byKind) uniformViews.set(state.contacts, (byKind = new Map()))
  let v = byKind.get(art.kind)
  if (!v) { const view = art.view(state, r.contact, r.rel); byKind.set(art.kind, (v = { view, digest: viewDigest(view) })) }
  return v as { view: V[], digest: string }
}

/** Whether an in-flight delivery can still complete: every chunk acked,
 *  or still in the outbox and not failed (an ack refers to an outbox item). */
export const canComplete = (state: Readonly<HolderState>, f: Readonly<{ digests: string[], acked: string[] }>): boolean =>
  f.digests.every((d) => f.acked.includes(d) || (Object.hasOwn(state.outbox, d) && triasOf(state.outbox[d]) !== 'failed'))

/** The in-flight deliveries whose completion data is still needed: any
 *  of their outbox items exists, failed ones included — an ack can still
 *  arrive late for it (Delivery §6.1 failed → delivered) and complete the
 *  salt (5660). Whether one still needs delivering is canComplete's. */
function retainedInflight<V> (state: Readonly<HolderState>, o: Readonly<SeqOut<V>>): SeqOut<V>['inflight'] {
  const out: SeqOut<V>['inflight'] = {}
  for (const [s, f] of Object.entries(o.inflight)) if (f.digests.some((d) => Object.hasOwn(state.outbox, d))) out[s] = f
  return out
}

/** Every tuple's in-flight deliveries of both artifacts pruned to those
 *  whose outbox items are not all gone; tick's retention (the same state
 *  object where nothing is pruned). */
export const retainInflight = (state: Readonly<HolderState>): HolderState => inflightEnded(state)
/** The same as far as the room of a tick goes, a relationship at a time: which deliveries are over is read from the
 *  outbox, so a later tick finds what this one left. */
export function inflightEnded (state: Readonly<HolderState>, room?: Room): HolderState {
  let relationships: HolderState['relationships'] | null = null
  for (const rel of Object.values(state.relationships)) {
    let changed = false
    const tuples = rel.tuples.map((t) => {
      const so = retainedInflight(state, t.starOut), go = retainedInflight(state, t.groupStarOut)
      if (Object.keys(so).length === Object.keys(t.starOut.inflight).length && Object.keys(go).length === Object.keys(t.groupStarOut.inflight).length) return t
      changed = true
      return { ...t, starOut: { ...t.starOut, inflight: so }, groupStarOut: { ...t.groupStarOut, inflight: go } }
    })
    if (!changed) continue
    const next = { ...rel, tuples }
    if (goes(room, expiry('inflight', rel.id, rel.contactId), [[['relationships', rel.id], rel, next]])) (relationships ??= { ...state.relationships })[rel.id] = next
  }
  return relationships ? { ...state, relationships } : state as HolderState
}

/** The digests a sender side names: its baseline's and those of its in-flight deliveries. */
export function namedBy (o: Readonly<SeqOut<unknown>>): string[] {
  const out = Object.values(o.inflight).map((f) => f.viewDigest)
  if (o.snapshotDigest !== null) out.push(o.snapshotDigest)
  return out
}

/** The digests the sender sides of the state name, by kind. */
function namedDigests (state: Readonly<HolderState>): { star: Set<string>, groupStar: Set<string> } {
  const star = new Set<string>(), groupStar = new Set<string>()
  for (const rel of Object.values(state.relationships)) {
    for (const t of rel.tuples) {
      for (const d of namedBy(t.starOut)) star.add(d)
      for (const d of namedBy(t.groupStarOut)) groupStar.add(d)
    }
  }
  return { star, groupStar }
}

/**
 * `state.trustViews` without the views no tuple's sender side names: the last step of a tick (HolderModule.discard; the
 * same state object where none goes). Each view is a piece, in a fixed order: the star's in the order of their digests,
 * then the group star's. The first the room of the tick has no room for ends the step, so what goes is a prefix of the
 * order, but for a view that stands set aside, which is passed over (tick-room.ts); a later tick takes the rest. Without a room all go. A view a sender side names never goes.
 */
export function namedViews (state: Readonly<HolderState>, room?: Room): HolderState {
  const named = namedDigests(state)
  const kept = <V>(kind: 'star' | 'groupStar', views: Record<string, V[]>): Record<string, V[]> => {
    const gone = new Set<string>()
    for (const d of Object.keys(views).sort()) {
      if (!named[kind].has(d) && goes(room, expiry('view', `${kind}.${d}`), [[['trustViews', kind, d], views[d], undefined]])) gone.add(d)
    }
    return without(views, gone)
  }
  const star = kept('star', state.trustViews.star), groupStar = kept('groupStar', state.trustViews.groupStar)
  return star === state.trustViews.star && groupStar === state.trustViews.groupStar ? state as HolderState : { ...state, trustViews: { star, groupStar } }
}

/** The state with `view` standing under `digest` among the artifact's views (the same state object where it does). */
function withView<V, A> (art: Artifact<V, A>, state: Readonly<HolderState>, digest: string, view: V[]): HolderState {
  const views = state.trustViews[art.kind] as Record<string, unknown[]>
  if (Object.hasOwn(views, digest)) return state as HolderState
  return { ...state, trustViews: { ...state.trustViews, [art.kind]: { ...views, [digest]: view } } }
}

/** Whether the artifact is owed now on this recipient (5690–5720, 5830):
 *  the class on, the scope able to issue, the view diverging from the
 *  baseline (absent: by definition) and not already in flight. */
export function owed<V, A> (art: Artifact<V, A>, state: Readonly<HolderState>, r: Recipient, digest: string): boolean {
  const o = art.out(r.tuple)
  if (!classOnToward(r.contact, art.cls) || !canIssue(o)) return false
  if (o.snapshotDigest !== null && o.snapshotDigest === digest) return false
  return !inFlight(state, o, digest)
}

/** The sweep's pending keys: one per owed recipient and view. */
export function pendingOf<V, A> (art: Artifact<V, A>, state: Readonly<HolderState>): string[] {
  const keys: string[] = []
  for (const r of recipients(state)) {
    if (!classOnToward(r.contact, art.cls)) continue
    const { digest } = viewAt(art, state, r)
    if (owed(art, state, r, digest)) keys.push(`${art.kind}|${r.rel.id}|${r.tuple.ownPairLabel}|${digest}`)
  }
  return keys
}

/** A production prepared against a snapshot. */
interface Production<V> {
  relId: string
  tuple: string
  contactId: string
  baseSalt: Dec
  salt: Dec
  view: V[]
  viewDigest: string
  outbound: OutboundDraft[]
}

/** A key agreement on the tuple's own rkid with the counterpart key, or null. */
export async function pairShared (ctx: PrepareCtx, t: Readonly<Tuple>, peerKeyAgreement: string = t.counterpartKeyAgreement): Promise<Uint8Array | null> {
  const x = xRawOfMk(peerKeyAgreement)
  if (!x) return null
  const a = await ctx.keys.agree(t.rkid, x, ctx.release)
  return a.status === 'available' ? a.shared : null
}

/** Seal one chunk as its own document of the salt's thread (Delivery §4.4). */
export async function chunkDocument (ctx: PrepareCtx, type: string, issuer: string, t: Readonly<Tuple>, contactId: string, threadId: string, chunk: Json): Promise<OutboundDraft> {
  const S = ctx.crypto.subtle
  const doc = { id: ctx.entropy.id('doc.id'), type, issuer, recipient: t.counterpartAnchor, threadId, issuedAt: iso(ctx.when), payload: chunk }
  // 5190: within the Delivery Contract's plaintext limit, by construction
  if (te.encode(jcs(doc)).length > PLAINTEXT_MAX) throw new Error(`trust: a ${type} chunk exceeds ${PLAINTEXT_MAX} bytes`)
  const envelope = await seal(doc, t.counterpartKeyAgreement, { ephSeed: ctx.entropy.bytes('seal.eph', 32), nonce: ctx.entropy.bytes('seal.nonce', 12) }, S)
  return { digest: await digestDoc(doc, S), envelope, type, threadId, recipient: { contactId, rkid: t.rkid, keyAgreement: t.counterpartKeyAgreement } }
}

/** The relationship once `p` is issued on it (5110): the salt taken, the view's digest in flight. */
function issuedOn<V, A> (art: Artifact<V, A>, state: Readonly<HolderState>, rel: Readonly<Relationship>, p: Production<V>): Relationship {
  return {
    ...rel,
    tuples: rel.tuples.map((t) => {
      if (t.ownPairLabel !== p.tuple) return t
      const o = art.out(t)
      return art.withOut(t, {
        ...o, lastSalt: p.salt, exhausted: BigInt(p.salt) >= ADMISSION_BOUND,
        // what no ack can reach any more leaves with the next production
        inflight: { ...retainedInflight(state, o), [p.salt]: { viewDigest: p.viewDigest, digests: p.outbound.map((d) => d.digest), acked: [] } },
      })
    }),
  }
}

/** The reconciliation sweep of one artifact (5.4, 5730). Between two recipients it may stop: what is owed to the
 *  others is owed to them by the state alone, and the next resume computes it anew. */
export function sweepOf<V, A> (art: Artifact<V, A>): SweepHandler<Production<V>[]> {
  return {
    pending: (state) => pendingOf(art, state),
    // contacts (views, settings), relationships (scopes), groups (the group
    // star's view) and the outbox (whether a delivery can still complete)
    reads: ['contacts', 'relationships', 'groups', 'outbox'],
    async prepare (ctx, room) {
      const st = ctx.snapshot
      const out: Production<V>[] = []
      for (const r of recipients(st)) {
        if (!classOnToward(r.contact, art.cls)) continue
        const { view, digest } = viewAt(art, st, r)
        if (!owed(art, st, r, digest)) continue
        const shared = await pairShared(ctx, r.tuple)
        if (!shared) continue
        // (asked here, so that a recipient nothing can be issued to is none that is left)
        const piece: WorkPiece = { work: art.kind, ref: r.rel.id, contactId: r.contact.id }
        if (room && !room.begin(piece)) { if (room.left) break; continue }
        const own = (await ctx.keys.anchorOf(r.tuple.ownPairLabel)).anchor
        const o = art.out(r.tuple)
        const salt = inc(o.lastSalt)
        const chunks = await art.build(ctx, { shared, own, tuple: r.tuple, salt, view })
        if (!chunks) continue
        // one salt = one thread: a fresh threadId on every chunk of it (Delivery §4.4)
        const threadId = ctx.entropy.id('thread.id')
        const outbound: OutboundDraft[] = []
        for (const chunk of chunks) outbound.push(await chunkDocument(ctx, art.type, own, r.tuple, r.contact.id, threadId, chunk))
        // the loop turns after each recipient: a display draws and an input is heard while a round to many runs.
        // The engine runs one thing at a time, so nothing of the holder moves meanwhile, and `apply` takes a
        // production only on the view and the salt it was prepared on
        await turn()
        const p: Production<V> = { relId: r.rel.id, tuple: r.tuple.ownPairLabel, contactId: r.contact.id, baseSalt: o.lastSalt, salt, view, viewDigest: digest, outbound }
        // the view is a row of its own, written by the first piece of the commit that names it: the room counts a
        // row once, whichever pieces change it, so it is named with every piece
        const viewRow: RowChange[] = Object.hasOwn(st.trustViews[art.kind], digest) ? [] : [[['trustViews', art.kind, digest], undefined, view]]
        if (room && !room.take(piece, [[['relationships', r.rel.id], r.rel, issuedOn(art, st, r.rel, p)], ...viewRow, ...outbound.map((d): RowChange => [['outbox', d.digest], undefined, d])])) continue
        out.push(p)
      }
      return out
    },
    apply (state, prepared) {
      let cur = state as HolderState
      const outbound: OutboundDraft[] = []
      let deferred = false
      for (const p of prepared.value) {
        const rel = Object.hasOwn(cur.relationships, p.relId) ? cur.relationships[p.relId] : undefined
        const contact = findContact(cur, p.contactId)
        const tuple = rel && activeTuple(rel)
        if (!rel || !contact || !tuple || tuple.ownPairLabel !== p.tuple || rel.chainedInto !== null || tuple.deactivated || !contact.relIds.includes(rel.id) || entryOf(cur, rel)?.id !== contact.id) continue
        const r: Recipient = { contact, rel, tuple }
        const { digest } = viewAt(art, cur, r)
        // 5110: the snapshot, the salt and the commit are one step — a
        // production prepared on another view or salt is not committed
        if (art.out(tuple).lastSalt !== p.baseSalt || digest !== p.viewDigest || !owed(art, cur, r, digest)) {
          if (owed(art, cur, r, digest)) deferred = true
          continue
        }
        // the view first: what the relationship names stands (digest === p.viewDigest, checked above)
        cur = withView(art, cur, p.viewDigest, p.view)
        cur = { ...cur, relationships: { ...cur.relationships, [rel.id]: issuedOn(art, cur, rel, p) } }
        outbound.push(...p.outbound)
      }
      return { state: cur, outbound, deferred }
    },
  }
}

/** Completion of a salt by the verified acks of all its chunks (5660),
 *  then the baseline automaton (5670). */
export function ackOf<V, A> (art: Artifact<V, A>): AckHandler {
  return (state, ref) => {
    const item = state.outbox[ref]
    const at = tupleByRkid(state, item.recipient.rkid)
    if (!at) return { state: state as HolderState }
    const o = art.out(at.tuple)
    const hit = Object.entries(o.inflight).find(([, f]) => f.digests.includes(ref))
    if (!hit) return { state: state as HolderState }
    const [salt, f] = hit
    const acked = f.acked.includes(ref) ? f.acked : [...f.acked, ref]
    let next: SeqOut<V>
    if (f.digests.every((d) => acked.includes(d))) {
      const advance = BigInt(salt) > BigInt(o.hwm)
      const hwm = advance ? salt : o.hwm
      const inflight: SeqOut<V>['inflight'] = {}
      for (const [s, x] of Object.entries(o.inflight)) if (s !== salt && BigInt(s) > BigInt(hwm)) inflight[s] = x
      next = { ...o, hwm, snapshotDigest: advance ? f.viewDigest : o.snapshotDigest, inflight }
    } else next = { ...o, inflight: { ...o.inflight, [salt]: { ...f, acked } } }
    const tuples = at.rel.tuples.map((t) => (t.ownPairLabel === at.tuple.ownPairLabel ? art.withOut(t, next) : t))
    return { state: { ...state, relationships: { ...state.relationships, [at.rel.id]: { ...at.rel, tuples } } } }
  }
}

// ── the receiver ───────────────────────────────────────────────────────

/** An assembly chunk as held: the document's digest and thread, the body. */
interface Held { digest: string, threadId: string, body: { seq: Dec, last: boolean } & Record<string, Json> }

/** Whether an open assembly holds a chunk above the resource limit: one
 *  written under a higher limit. Within it, it is within the bytes too. */
const overgrown = (a: Readonly<Assembly> | null, limit: number): boolean =>
  a !== null && Object.keys(a.chunks).some((seq) => Number(seq) > limit)

/** What one authenticated chunk does to its tuple's open assembly of one
 *  artifact (5.2a; the probe under 6790 with `probe` as the salt). */
export type AssemblyStep =
  | { kind: 'repeat' }
  | { kind: 'reject', ref: string }
  | { kind: 'limit' }
  | { kind: 'hold', assembly: Assembly }
  | { kind: 'complete', chunks: Record<string, Json>, last: bigint }

/**
 * The assembly rules after the salt checks and the MAC (5250–5290, 5330,
 * 5365): a higher salt displaces the open assembly; a seq above `limit`,
 * in the chunk or already held, is the resource limit; the same digest
 * again a repeat; another thread, a repeated seq of other bytes, a second
 * last or a seq beyond last reject the delivery; otherwise the chunk is
 * held, or completes the assembly with every seq up to last present.
 */
export function assemblyStep (open: Assembly | null, salt: Dec, body: { seq: Dec, last: boolean } & Record<string, Json>, threadId: string, digest: string, limit: number): AssemblyStep {
  const base: Assembly = open && open.salt === salt ? open : { salt, chunks: {} }
  const seq = BigInt(body.seq)
  if (seq > BigInt(limit) || overgrown(base, limit)) return { kind: 'limit' }
  const held = Object.values(base.chunks) as unknown as Held[]
  const same = Object.hasOwn(base.chunks, body.seq) ? base.chunks[body.seq] as unknown as Held : undefined
  if (same && same.digest === digest) return { kind: 'repeat' }                       // 5250
  if (held.some((h) => h.threadId !== threadId)) return { kind: 'reject', ref: 'RLTP-TRU-5280' }
  if (same) return { kind: 'reject', ref: 'RLTP-TRU-5260' }
  const heldLast = held.find((h) => h.body.last)
  if (body.last && heldLast) return { kind: 'reject', ref: 'RLTP-TRU-5270' }
  const last = body.last ? seq : heldLast ? BigInt(heldLast.body.seq) : null
  if (last !== null && (seq > last || held.some((h) => BigInt(h.body.seq) > last))) return { kind: 'reject', ref: 'RLTP-TRU-5290' }
  const chunks = { ...base.chunks, [body.seq]: { digest, threadId, body } as unknown as Json }
  if (last === null) return { kind: 'hold', assembly: { salt, chunks } }
  for (let i = 1n; i <= last; i++) if (!Object.hasOwn(chunks, String(i))) return { kind: 'hold', assembly: { salt, chunks } }
  return { kind: 'complete', chunks, last }
}

/** The held bodies of a complete assembly, in seq order. */
export const assembledBodies = (chunks: Record<string, Json>, last: bigint): Array<Record<string, Json>> => {
  const out: Array<Record<string, Json>> = []
  for (let i = 1n; i <= last; i++) out.push((chunks[String(i)] as unknown as Held).body)
  return out
}

/** What stage 8 decided for one chunk. */
type ChunkPlan<A> =
  | { kind: 'hold', relId: string, tuple: string, assembly: Assembly }
  | { kind: 'repeat' }
  | { kind: 'discard', relId: string, tuple: string, salt: Dec, reason: 'resource-limit' | 'rejected', ref: string }
  | { kind: 'complete', relId: string, tuple: string, salt: Dec, accepted: A, memory?: Record<string, Json>, contactId: string }

/** The arrival tuple, if it is the active head of a live relationship (6.4, 5360). */
function arrivalTuple (state: Readonly<HolderState>, rkid: string): { rel: Relationship, tuple: Tuple } | null {
  const at = tupleByRkid(state, rkid)
  if (!at || at.tuple.deactivated || at.rel.chainedInto !== null || at.rel.activeHead !== at.tuple.ownPairLabel) return null
  return at
}

const maxDec = (a: Dec, b: Dec): Dec => (BigInt(a) >= BigInt(b) ? a : b)

/** The task handler of one artifact (5.2a). */
export function taskOf<V, A> (art: Artifact<V, A>, limit: number): TaskHandler<Json, ChunkPlan<A>> {
  return {
    proof: 'absent',
    // stage 7: the closed chunk schema (5070, 5370)
    decode (payload) {
      return art.chunkOk(payload) ? payload as Json : refuse('malformed', art.malformedRef)
    },
    // stage 8: the salt rules, the MAC, and the assembly decision
    async prepare (ctx: PrepareCtx, doc: ReceivedDocument<Json>, arrival: Arrival): Promise<ChunkPlan<A> | TaskRefusal> {
      if ((doc.ceremony as { enactment?: unknown } | undefined)?.enactment !== undefined) return refuse('validation-failed')
      const at = arrivalTuple(ctx.snapshot, arrival.rkid)
      if (!at) return refuse('validation-failed', 'RLTP-TRU-5360')
      const { rel, tuple: t } = at
      const inn = art.inn(t)
      const body = bodyOf(doc.payload)
      const salt = BigInt(body.salt)
      if (salt <= BigInt(inn.hwm)) return refuse('validation-failed', 'RLTP-TRU-5150')
      if (salt <= BigInt(inn.lowerBound)) return refuse('validation-failed', 'RLTP-TRU-5366')
      if (inn.assembly && salt < BigInt(inn.assembly.salt)) return refuse('validation-failed', 'RLTP-TRU-5340')
      const shared = await pairShared(ctx, t)
      if (!shared) return refuse('validation-failed', 'RLTP-TRU-5080')
      const own = (await ctx.keys.anchorOf(t.ownPairLabel)).anchor
      if (!(await art.macOk(ctx, { shared, from: t.counterpartAnchor, own, salt: body.salt, chunk: doc.payload }))) return refuse('validation-failed', 'RLTP-TRU-5080')
      const ids = { relId: rel.id, tuple: t.ownPairLabel }
      // the chunk is authenticated: a violation rejects the whole delivery (5260–5310)
      const reject = (ref: string): ChunkPlan<A> => ({ kind: 'discard', ...ids, salt: body.salt, reason: 'rejected', ref })
      const step = assemblyStep(inn.assembly, body.salt, body, doc.threadId, arrival.digest, limit)
      if (step.kind === 'limit') return { kind: 'discard', ...ids, salt: body.salt, reason: 'resource-limit', ref: 'RLTP-TRU-5365' }
      if (step.kind === 'repeat') return { kind: 'repeat' }
      if (step.kind === 'reject') return reject(step.ref)
      if (step.kind === 'hold') return { kind: 'hold', ...ids, assembly: step.assembly }
      // the completing chunk: the union in seq order, validated, evaluated
      const union: Json[] = assembledBodies(step.chunks, step.last).flatMap((b) => art.entries(b))
      const done = await art.complete(ctx, { shared, from: t.counterpartAnchor, own, salt: body.salt, union, rel, tuple: t })
      if (!done.ok) return reject(done.ref)
      const contactId = entryOf(ctx.snapshot, rel)?.id ?? rel.contactId
      return { kind: 'complete', ...ids, salt: body.salt, accepted: done.accepted, ...(done.memory ? { memory: done.memory } : {}), contactId }
    },
    // stage 9: the decision lands on the same snapshot
    apply (state, prepared): Applied | TaskRefusal | TaskDiscarded {
      const p = prepared.value
      if (p.kind === 'repeat') return { state: state as HolderState }
      const rel = state.relationships[p.relId]
      const t = rel.tuples.find((x) => x.ownPairLabel === p.tuple)!
      const held = art.inn(t)
      const inn: SeqIn<A> = held.accepted !== null && art.over?.(held.accepted, limit) ? { ...held, accepted: null } : held
      const put = (i: SeqIn<A>, memory?: Record<string, Json>): HolderState => ({
        ...state,
        relationships: {
          ...state.relationships,
          [rel.id]: { ...rel, ...(memory ? { memory } : {}), tuples: rel.tuples.map((x) => (x.ownPairLabel === p.tuple ? art.withIn(x, i) : x)) },
        },
      })
      switch (p.kind) {
        case 'hold': return { state: put({ ...inn, assembly: p.assembly }) }
        case 'discard':
          // the resource limit or a rejected delivery: the assembly dropped,
          // the discarded delivery's salt the lower bound (5365, 5366); the completed hwm stays
          return { discarded: true, reason: p.reason, ref: p.ref, state: put({ ...inn, assembly: null, lowerBound: maxDec(inn.lowerBound, p.salt) }) }
        case 'complete': {
          const events: EventDraft[] = [{ type: art.kind === 'star' ? 'star.accepted' : 'groupStar.accepted', contactId: p.contactId, relationshipId: rel.id, salt: p.salt }]
          return { state: put({ ...inn, hwm: p.salt, assembly: null, accepted: p.accepted }, p.memory ? { ...rel.memory, ...p.memory } : undefined), events }
        }
      }
    },
  }
}

/** A receiver scope with its open assembly dropped: what it was collecting
 *  is the lower bound from then on (5366). */
const closed = <I extends { lowerBound: string, assembly: { salt: string } | null }>(i: I): I =>
  (i.assembly === null ? i : { ...i, assembly: null, lowerBound: maxDec(i.lowerBound, i.assembly.salt) })

/** A tuple with its open assemblies dropped, as its deactivation leaves
 *  it (5360): for chaining, a head that moves and departure. What an open
 *  assembly was collecting is its lower bound from then on (5366): a tuple
 *  can lead again (trust/unite.ts lead), and a later chunk of a delivery
 *  whose first chunks were dropped here must not complete it. */
export const discardAssemblies = (t: Readonly<Tuple>): Tuple =>
  ({ ...t, starIn: closed(t.starIn), groupStarIn: closed(t.groupStarIn), probeIn: closed(t.probeIn) })

/** Whether an accepted star has more entries than `limit` chunks carry. */
const starOver = (a: Readonly<{ blinded: readonly string[] }>, limit: number): boolean => a.blinded.length > limit * STAR_CHUNK

const overBound = (i: Readonly<StarIn>, limit: number): boolean =>
  overgrown(i.assembly, limit) || (i.accepted !== null && starOver(i.accepted, limit))

/** One relationship without the star data over the bound (the header), on
 *  each of its tuples; the same object where it holds none. */
function relWithinBound (rel: Relationship, limit: number): Relationship {
  if (!rel.tuples.some((t) => overBound(t.starIn, limit))) return rel
  return {
    ...rel,
    tuples: rel.tuples.map((t) => {
      if (!overBound(t.starIn, limit)) return t
      const i = overgrown(t.starIn.assembly, limit) ? closed(t.starIn) : t.starIn
      return { ...t, starIn: i.accepted !== null && starOver(i.accepted, limit) ? { ...i, accepted: null } : i }
    }),
  }
}

/** The star data over the bound let go, a relationship at a time: tick's
 *  part, as far as its room goes (the same state object where there is none). */
export function starsWithinBound (state: Readonly<HolderState>, limit: number, room?: Room): HolderState {
  let relationships: HolderState['relationships'] | null = null
  for (const rel of Object.values(state.relationships)) {
    const next = relWithinBound(rel, limit)
    if (next === rel || !goes(room, expiry('star', rel.id, rel.contactId), [[['relationships', rel.id], rel, next]])) continue
    ;(relationships ??= { ...state.relationships })[rel.id] = next
  }
  return relationships ? { ...state, relationships } : state as HolderState
}

// ── the star ───────────────────────────────────────────────────────────

/** The reconciliation view of 5610/5620: (member, anchor head) of every
 *  admitted entry, member = the entry id, sorted by member. */
export function starView (state: Readonly<HolderState>): StarPair[] {
  return Object.values(state.contacts)
    .filter((c) => c.status === 'admitted' && c.anchorHead !== null)
    .map((c) => ({ member: c.id, head: c.anchorHead! }))
    .sort((a, b) => cmp(a.member, b.member))
}

/** The entry a tuple's documents come from (2145): the star's sender. */
const senderOf = (state: Readonly<HolderState>, rel: Readonly<Relationship>, t: Readonly<Tuple>): string =>
  findContact(state, t.entryId)?.id ?? findContact(state, rel.contactId)?.id ?? rel.contactId

/** Blinded values of `anchors` under the key of every accepted star, by
 *  `<relId>|<tuple>`, with the salt they were blinded for: the async half
 *  of a re-match (6160), prepared where anchors are about to be held. */
export type StarBlinds = Record<string, { salt: Dec, blinds: string[] }>

export async function starBlinds (ctx: PrepareCtx, anchors: readonly string[]): Promise<StarBlinds> {
  const out: StarBlinds = {}
  if (!anchors.length) return out
  const S = ctx.crypto.subtle
  for (const rel of Object.values(ctx.snapshot.relationships)) {
    for (const t of rel.tuples) {
      const acc = t.starIn.accepted
      if (acc === null) continue
      const shared = await pairShared(ctx, t)
      if (!shared) continue
      const own = (await ctx.keys.anchorOf(t.ownPairLabel)).anchor
      const key = await macKey(await starKeyOf(shared, t.counterpartAnchor, own, acc.salt, S), S)
      out[`${rel.id}|${t.ownPairLabel}`] = { salt: acc.salt, blinds: await Promise.all(anchors.map((a) => macUBy(key, a, S))) }
    }
  }
  return out
}

/**
 * The sync half (6160, 6390): `contactId` now holds the anchors `blinds`
 * were prepared for; every accepted star (other than the contact's own)
 * whose stored union carries one of them lists the contact among its
 * matches. Run in the transition that makes the holder hold them (the
 * anchor mapping's acceptance: a new entry, an advanced head, a new link).
 */
export function rematchStars (state: Readonly<HolderState>, contactId: string, blinds: StarBlinds): HolderState {
  let relationships: HolderState['relationships'] | null = null
  for (const [key, b] of Object.entries(blinds)) {
    const [relId, label] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)]
    const rel = (relationships ?? state.relationships)[relId]
    const t = rel?.tuples.find((x) => x.ownPairLabel === label)
    const acc = t?.starIn.accepted
    if (!rel || !t || !acc || acc.salt !== b.salt || acc.matches.includes(contactId) || senderOf(state, rel, t) === contactId) continue
    const union = new Set(acc.blinded)
    if (!b.blinds.some((x) => union.has(x))) continue
    const matches = [...acc.matches, contactId].sort(cmp)
    relationships ??= { ...state.relationships }
    relationships[relId] = { ...rel, tuples: rel.tuples.map((x) => (x === t ? { ...x, starIn: { ...x.starIn, accepted: { ...acc, matches } } } : x)) }
  }
  return relationships ? { ...state, relationships } : state as HolderState
}

/** Every anchor the holder holds for a contact (6160, 6390): the entry's
 *  head, each relationship's held head, both ends of every held link. */
export function heldAnchors (state: Readonly<HolderState>, c: Readonly<Contact>): string[] {
  const out = new Set<string>()
  if (c.anchorHead !== null) out.add(c.anchorHead)
  for (const r of entryRelationships(state, c)) {
    if (r.heldCounterpartHead !== null) out.add(r.heldCounterpartHead)
    for (const l of r.links) { out.add(l.prev); out.add(l.next) }
  }
  return [...out].sort()
}

type StarAccepted = NonNullable<SeqIn<{ salt: Dec, blinded: string[], matches: string[] }>['accepted']>

/** The star as an artifact (5.1–5.4). */
export const STAR: Artifact<StarPair, StarAccepted> = {
  kind: 'star',
  type: STAR_TYPE,
  cls: 'star',
  malformedRef: 'RLTP-TRU-5070',
  out: (t) => t.starOut,
  withOut: (t, o) => ({ ...t, starOut: o }),
  inn: (t) => t.starIn,
  withIn: (t, i) => ({ ...t, starIn: i }),
  view: (state) => starView(state),
  uniform: true,
  async build (ctx, p) {
    const S = ctx.crypto.subtle
    const k = await starKeyOf(p.shared, p.own, p.tuple.counterpartAnchor, p.salt, S)
    return (await buildStarChunks(k, p.salt, p.view.map((v) => v.head), () => ctx.entropy.bytes('pad', 32), S)) as unknown as Json[]
  },
  chunkOk: starChunkOk,
  async macOk (ctx, p) {
    const S = ctx.crypto.subtle
    return starChunkMacOk(await starKeyOf(p.shared, p.from, p.own, p.salt, S), p.chunk as unknown as StarChunk, S)
  },
  entries: (body) => (body as { blinded: Json[] }).blinded,
  over: starOver,
  async complete (ctx, p) {
    const union = p.union as string[]
    if (!strictlyAscending(union)) return { ok: false, ref: 'RLTP-TRU-5300' }   // 5300 order, 5310 duplicates
    const S = ctx.crypto.subtle
    const k = await starKeyOf(p.shared, p.from, p.own, p.salt, S)
    const inStar = new Set(union)
    const key = await macKey(k, S)   // imported once for all contacts: `blindAnchor` of each, the key not imported again
    const sender = senderOf(ctx.snapshot, p.rel, p.tuple)
    const matches: string[] = []
    for (const c of Object.values(ctx.snapshot.contacts).sort((a, b) => cmp(a.id, b.id))) {
      if (c.id === sender) continue
      for (const a of heldAnchors(ctx.snapshot, c)) {
        if (inStar.has(await macUBy(key, a, S))) { matches.push(c.id); break }
      }
    }
    // the whole union is kept: anchors learned later are tested against it (rematchStars)
    return { ok: true, accepted: { salt: p.salt, blinded: union, matches } }
  },
}
