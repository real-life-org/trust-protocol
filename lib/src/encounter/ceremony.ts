// encounter/ceremony — the Encounter ceremony on the holder (lib Stage 2,
// PR 7a; Encounter 0.31 §5–§7 on Delivery 0.81 §4.1–4.3). Graduated from
// probe/encounter.ts (show, scan, counter, captureSentCard,
// receiveEncounter, resolve) onto HolderState and the engine; the probe
// stays as it is for the simulators until PR 7b. The pure checks are the
// root module's (encounter.ts).
//
// What it registers (encounterModule):
//   human acts  encounter.show     a displayed card under a fresh pair
//                                  label with a fresh own challenge (5.3):
//                                  the label and its relationship nonce
//                                  into the register before display (4110,
//                                  Identity 6.1), the key's lastShown in
//                                  `addresses` (Delivery §5), the challenge
//                                  held open; with a carrier offer the
//                                  card carries its delivery hints (6080)
//                                  and its carrier nonce enters the
//                                  register under the relationship the
//                                  card opens (Identity §7a.3); event
//                                  encounter.shown carries the card, the
//                                  optical payload
//               encounter.scan     the scanner's step (5.8 trunk 2–3):
//                                  the displayed card checked, a fresh
//                                  label and own challenge c_A, the record
//                                  (5.5), the step credential and the sent
//                                  card, the fresh tuple (Trust openTuple:
//                                  its prior candidates frozen, its
//                                  continuity probe pending, 6820) and the
//                                  bundle into the outbox, in one commit;
//                                  a carrier offer as with show, its hints
//                                  in the sent card; event
//                                  encounter.scanned carries the sent card
//                                  for the optical leg
//               encounter.capture  the optical leg (5.8, 5710): a sent
//                                  card presented to the displayer
//               encounter.counter  the counter-step (5.8 step 4)
//   tasks       encounter-bundle/0.1 (proof absent, Delivery 4.1; channel
//               binding: the bundle establishes the tuple) and
//               encounter-credential-delivery/0.1 (proof absent, 4.3;
//               the tuple binding); both signature-class: their acks are
//               signed (receive.ts)
//   decision    encounter-confirm: accept issues the counter-step, decline
//               closes the prompt (the edge stays one-sided, 5750)
//   retain      tick drops the challenges past their age bound (5200,
//               5210, 5230)
//
// The commit discipline of the probe (prepare, verify, commit under a
// lock set) is the engine's: preparation is async against a snapshot,
// apply is synchronous on that same snapshot, and the commit is a CAS on
// its version (engine.ts). A state that moved is a CAS conflict and the
// receive re-enters at stage 1, which re-checks the effect cache at stage
// 4 (Delivery 6.2's waiter rule). So the provisional resolution of 4.1
// and the authoritative one coincide: apply resolves once, on the
// snapshot the commit lands on, and selects the branch.
//
// Choices this file makes where spec and note leave them open:
//   - ids: the contact and the relationship of a ceremony-born tuple are
//     named after the own fresh pair label, `c-<digest>` and `r-<digest>`
//     (the label's digest component): unique by freshness (4.4)
//   - the aging latch (5260, 5270): an aged value is removed (5210, 5230:
//     no challenge history beyond open values and records), so it never
//     resolves open again. tick removes every aged value; a bundle or an
//     optical card refused because its authoritative resolution found its
//     bound value aged commits that removal and the raised lastWhen even
//     though it refuses — the Encounter latch exception of the engine
//     (receive.ts TaskRefusal.latch): no cache entry, no ack, no journal
//   - the scanner's own challenge c_A goes straight to its record: the
//     record and the issuance commit together (5630: record, then issue);
//     nothing is released before the commit, so "record before issuing"
//     holds and no resumable half-state exists (the probe's bundlePending)
//   - the bundle's effect on `open` creates the record, accepts the
//     credential, opens the fresh tuple and the confirm prompt in one
//     commit; the prompt is "arrival is not acceptance: this device
//     decides" — accept issues the counter-step. It expires when the
//     counter credential could no longer be accepted: the end of the
//     issuance window of the challenge it binds, c_A (5.6 step 6)
//   - the credential delivery's defined effect (4.3, buffering) and the
//     5.6 acceptance commit together; the ack does not depend on the
//     acceptance's outcome and the outcome is never signaled (7.4): the
//     document is acknowledged and its thread reserved either way
//   - encounter.counter picks the newest record of the contact on the
//     displayer side whose own credential is not issued; a new issuance
//     needs an active tuple (tuple-deactivated), its document waits for
//     the bundle's thread where the record arose on the optical leg (5780)
//     and goes out with the bundle's record-aware effect
//   - the carrier offer {nonce, deliveryHints}: the app draws the carrier
//     nonce N and builds the hints from it (an adapter derives the wire
//     identities from root, carrier and N), so the offer is plain act
//     input, bound and journaled with the act; the library checks 6090 on
//     the hints (card-invalid), N's form and freshness (carrier-nonce-
//     invalid: 32 bytes, held nowhere in the register), and interprets no
//     hint. N enters the register at show already, under the relationship
//     id the card's label opens, as the label and its pair nonce do (4110);
//     a card that ages unscanned leaves it there, like its label (the
//     register only grows)
//   - encounter.capture of a card already recorded with the same material
//     is an idempotent success (5430): the act commits its journal entry only
//   - no automatic optical switch (5690 RECOMMENDS ack-wait as its
//     trigger): the app shows the sent card (encounter.scanned) when it
//     sees the bundle undelivered (deliveryStatus)
import { recognitionOf } from '../trust/recognition-holder.js'
import { b64uOf, fromB64u, iso, jcs, makeValidator, sameDigest } from '../core.js'
import type { Json, JsonObject } from '../core.js'
import { diSignWith, diVerify, digestBytes, digestDoc } from '../crypto.js'
import { seal } from '../delivery.js'
import {
  BUNDLE_TYPE, CEREMONY, CHALLENGE_MAX_AGE, SKEW_TOLERANCE, DELIVERY_TYPE, acceptTail, bundleForm, cardBody, cardOk, challengeAged, challengeOf, credHead,
  credentialBody, deliveryForm, dispositionOf, futureOk, issuanceEnd, issuanceOpen, windowOk,
} from '../encounter.js'
import type { CredError, RecordFacts } from '../encounter.js'
import { SCHEMAS } from '../schemas.js'
import { carrierNonceHeld, withCarrierNonce, withPairNonce } from '../identity-state.js'
import { tupleByRkid } from '../receive.js'
import type { Channel, TaskRefusal } from '../receive.js'
import type { WorkPiece } from '../events.js'
import type { AckHandler, Applied, CommandDef, DecisionDef, EventDraft, HolderModule, OutboundDraft, PrepareCtx, Refusal, SweepHandler, TaskHandler } from '../engine.js'
import { leaving } from '../tick-room.js'
import type { Room } from '../resume-room.js'
import type { EnactmentRecord, HeldCredential, HolderState, Millis, Prompt, Relationship, Tuple } from '../state.js'
import { openTuple } from '../trust/continuity.js'
import { entryOf, findContact, tupleByLabel } from '../trust/state.js'

export { BUNDLE_TYPE, DELIVERY_TYPE }

/** The command names of the human acts. */
export const ENCOUNTER_COMMANDS = Object.freeze({
  show: 'encounter.show',
  scan: 'encounter.scan',
  capture: 'encounter.capture',
  counter: 'encounter.counter',
})

/** The carrier offer as the act binds it: the relationship's carrier
 *  nonce N (Identity §7a.3) in canonical base64url, and the delivery hints
 *  the app built from it (Encounter 6080; their form is the carrier
 *  profile's, the library interprets none). */
export interface CarrierOfferInput { nonce: string, deliveryHints: string[] }
export interface ShowInput { name?: string, carrier?: CarrierOfferInput }
export interface ScanInput { card: Json, name?: string, carrier?: CarrierOfferInput }
export interface CaptureInput { card: Json }
export interface CounterInput { contactId: string }

const V = makeValidator(SCHEMAS)
const schemaOk = (file: string, data: unknown): boolean => V.validate(data, SCHEMAS[file], SCHEMAS[file]).length === 0
const refuse = (reason: TaskRefusal['reason'], ref?: string): TaskRefusal => ({ ok: false, reason, ...(ref ? { ref } : {}) })
const no = (code: Refusal['code'], ref?: string): Refusal => ({ ok: false, code, ...(ref ? { ref } : {}) })
const isRefusal = (x: unknown): x is Refusal | TaskRefusal => (x as Refusal)?.ok === false
type Card = Record<string, any>

/** The contact and relationship ids of the tuple under an own pair label. */
export const idsOf = (label: string): { contactId: string, relId: string } => {
  const d = label.slice('pair/'.length)
  return { contactId: 'c-' + d, relId: 'r-' + d }
}

/** The prompt that asks to confirm the enactment of record `own`. */
export const confirmPromptId = (own: string): string => 'encounter:' + own

/** The own-challenge resolution (5240): recorded, open, else unknown. */
export function resolve (state: Readonly<HolderState>, value: string, when: Millis): 'recorded' | 'open' | 'unknown' {
  if (Object.hasOwn(state.encounter.records, value)) return 'recorded'
  const c = Object.hasOwn(state.encounter.challenges, value) ? state.encounter.challenges[value] : undefined
  return !c || challengeAged(c.tCh, when) ? 'unknown' : 'open'
}

/** The aging latch (5260, 5270): where a resolution finds a held value
 *  past its age bound, the state with that value removed — committed even
 *  by a refusal (receive.ts, the Encounter latch exception), so a clock
 *  that moves back never resolves it open again; else undefined. */
function latchOf (state: Readonly<HolderState>, value: string, when: Millis): HolderState | undefined {
  const c = Object.hasOwn(state.encounter.challenges, value) ? state.encounter.challenges[value] : undefined
  if (!c || !challengeAged(c.tCh, when) || Object.hasOwn(state.encounter.records, value)) return undefined
  const challenges = { ...state.encounter.challenges }
  delete challenges[value]
  return { ...state, encounter: { ...state.encounter, challenges } }
}

/** 5170: a challenge value consumed or held — on either side of any
 *  record, or among the own open challenges — enters no new enactment. */
const challengeUsed = (state: Readonly<HolderState>, value: string): boolean =>
  Object.hasOwn(state.encounter.challenges, value) || Object.values(state.encounter.records).some((r) => r.own === value || r.peer === value)

const facts = (r: Readonly<EnactmentRecord>): RecordFacts => ({ counterpart: r.counterpart, ceremony: r.ceremony, tCh: r.tCh, bind: r.bind })

/** Is the thread used: by a record (its bundle's or a later one) or the outbox? (Delivery 3, 4.1) */
function threadInUse (state: Readonly<HolderState>, id: string): boolean {
  for (const r of Object.values(state.encounter.records)) if (r.thread === id || Object.hasOwn(r.threads, id)) return true
  return Object.values(state.outbox).some((o) => o.threadId === id)
}

/** The original bundle of a thread, re-evaluated (4.2: after the cache's
 *  retention) or re-issued on its own fresh thread: not a new document on
 *  a used thread. */
function sameOpeningBundle (state: Readonly<HolderState>, anchor: string, threadId: string, digest: string): boolean {
  for (const r of Object.values(state.encounter.records)) {
    if (r.counterpart !== anchor) continue
    if (r.thread === threadId && r.bundleDigest !== null && sameDigest(r.bundleDigest, digest)) return true
    if (Object.hasOwn(r.threads, threadId) && sameDigest(r.threads[threadId], digest)) return true
  }
  return false
}

/** The record of the tuple under an own pair label. */
const recordOfLabel = (state: Readonly<HolderState>, label: string): EnactmentRecord | undefined =>
  Object.values(state.encounter.records).find((r) => r.label === label)

const withRecord = (state: HolderState, r: EnactmentRecord): HolderState =>
  ({ ...state, encounter: { ...state.encounter, records: { ...state.encounter.records, [r.own]: r } } })

/** The entry a record's tuple feeds, and its relationship (by the tuple: a
 *  chaining may have moved it, 6220). */
function placeOf (state: Readonly<HolderState>, r: Readonly<EnactmentRecord>): { contactId: string, relationshipId: string } {
  const at = tupleByLabel(state, r.label)
  if (!at) return { contactId: idsOf(r.label).contactId, relationshipId: r.relId }
  return { contactId: entryOf(state, at.rel)?.id ?? at.tuple.entryId, relationshipId: at.rel.id }
}

/** The register with the offer's carrier nonce under `relId`, or unchanged without an offer. */
const carrierOf = (r: HolderState['register'], relId: string, carrier: CarrierOfferInput | undefined): HolderState['register'] =>
  carrier === undefined ? r : withCarrierNonce(r, relId, carrier.nonce)

const sealWith = (ctx: PrepareCtx, doc: Json, keyAgreement: string) =>
  seal(doc, keyAgreement, { ephSeed: ctx.entropy.bytes('seal.eph', 32), nonce: ctx.entropy.bytes('seal.nonce', 12) }, ctx.crypto.subtle)

const signer = (ctx: PrepareCtx, label: string) => (b: Uint8Array) => ctx.keys.sign(label, b)

/** The display name a card carries: the input's, else the own profile's, at most 200 characters (6090). */
const nameFor = (state: Readonly<HolderState>, name: unknown): string | undefined => {
  const n = typeof name === 'string' ? name : (state.profile.body as { name?: unknown } | null)?.name
  return typeof n === 'string' && n.length ? [...n].slice(0, 200).join('') : undefined
}

/** The carrier offer's own checks, before anything is signed: at least
 *  one hint, each a string (else card-invalid without a ref: an empty offer
 *  announces nothing, a card without hints needs no offer); the bounds of
 *  6090 (at most eight, each at most 512 characters); then N's form (32
 *  bytes, canonical base64url). null where there is no offer or it passes. */
export function offerRefusal (carrier: unknown): Refusal | null {
  if (carrier === undefined) return null
  const c = carrier as { nonce?: unknown, deliveryHints?: unknown } | null
  const h = c?.deliveryHints
  // an offer announces its carrier: no hint (a card without hints is a card
  // without an offer, 6080) or a hint that is no string is no offer
  if (!Array.isArray(h) || h.length < 1 || !h.every((x) => typeof x === 'string')) return no('card-invalid')
  if (h.length > 8 || !h.every((x) => [...x].length <= 512)) return no('card-invalid', 'RLTP-ENC-6090')
  const n = c?.nonce
  if (typeof n !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(n) || b64uOf(fromB64u(n)) !== n) return no('carrier-nonce-invalid')
  return null
}

/** N is fresh (Identity §7a.3): no carrier or pair nonce of the register, and not this act's pair nonce. */
export const nonceStale = (state: Readonly<HolderState>, carrier: CarrierOfferInput | undefined, pairNonce: string): boolean =>
  carrier !== undefined && (carrier.nonce === pairNonce || carrierNonceHeld(state.register, carrier.nonce))

/** A fresh pair label from 32 fresh nonce bytes (Identity 6.1, Encounter 4.4). */
async function freshLabel (ctx: PrepareCtx): Promise<{ label: string, nonce: string }> {
  const n = ctx.entropy.bytes('founding.nonce', 32)
  return { label: 'pair/' + await digestBytes(n, ctx.crypto.subtle), nonce: b64uOf(n) }
}

// ── show ───────────────────────────────────────────────────────────────

type ShowPrep = Refusal | { label: string, nonce: string, rkid: string, value: string, card: Json }

const showDef: CommandDef<ShowInput, ShowPrep> = {
  human: true,
  async prepare (ctx, input) {
    const offer = offerRefusal(input?.carrier)
    if (offer) return offer
    const { label, nonce } = await freshLabel(ctx)
    const own = await ctx.keys.anchorOf(label)
    const value = challengeOf(ctx.entropy.bytes('challenge', 16))
    const at = iso(ctx.when)
    const name = nameFor(ctx.snapshot, input?.name)
    const hints = input?.carrier !== undefined ? { deliveryHints: input.carrier.deliveryHints } : {}
    const body = cardBody(own, { ...(name !== undefined ? { name } : {}), ...hints, challenge: { value, issuedAt: at } })
    const card = await diSignWith(own.anchor, signer(ctx, label), body as unknown as Record<string, Json>, at, ctx.crypto.subtle) as unknown as Json
    return { label, nonce, rkid: own.keyAgreement, value, card }
  },
  apply (state, prepared, input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    if (nonceStale(state, input?.carrier, p.nonce)) return no('carrier-nonce-invalid')
    // fresh-always (4.4, 4150) and single use (5140): fresh entropy never
    // repeats; a repeat is a broken entropy source, not a human's refusal
    if (state.register.labels.includes(p.label) || tupleByLabel(state, p.label)) throw new Error(`encounter.show: the pair label ${p.label} is not fresh`)
    if (resolve(state, p.value, when) !== 'unknown' || Object.hasOwn(state.encounter.challenges, p.value)) throw new Error('encounter.show: the challenge value is not fresh')
    return {
      state: {
        ...state,
        // 4110: the label in the register before the card is displayed;
        // the carrier nonce beside it, under the relationship the card opens
        register: carrierOf(withPairNonce(state.register, p.label, p.nonce), idsOf(p.label).relId, input?.carrier),
        addresses: { ...state.addresses, keys: { ...state.addresses.keys, [p.rkid]: { label: p.label, lastShown: when } } },
        encounter: { ...state.encounter, challenges: { ...state.encounter.challenges, [p.value]: { value: p.value, tCh: when, label: p.label, card: p.card as JsonObject } } },
      },
      events: [{ type: 'encounter.shown', challenge: p.value, card: p.card as JsonObject }],
    }
  },
}

// ── scan ───────────────────────────────────────────────────────────────

type ScanPrep =
  | Refusal
  | {
    peer: Card, label: string, nonce: string, rkid: string, own: string, bind: string, threadId: string,
    credential: Json, credDigest: string, sentCard: Json, doc: { digest: string, envelope: OutboundDraft['envelope'] },
  }

const scanDef: CommandDef<ScanInput, ScanPrep> = {
  human: true,
  async prepare (ctx, input) {
    const peer = input?.card as Card
    if ((await cardOk(peer, ctx.crypto.subtle)) !== null) return no('card-invalid', 'RLTP-ENC-6010')
    // a displayed card carries neither sentTo nor boundTo (6070)
    if (peer.sentTo !== undefined || peer.boundTo !== undefined) return no('card-invalid', 'RLTP-ENC-6070')
    const offer = offerRefusal(input?.carrier)
    if (offer) return offer
    const S = ctx.crypto.subtle
    const { label, nonce } = await freshLabel(ctx)
    const me = await ctx.keys.anchorOf(label)
    // c_A: fresh, created now, never the displayed value (5150, 5160)
    let own = challengeOf(ctx.entropy.bytes('challenge', 16))
    for (let i = 0; own === peer.challenge.value && i < 4; i++) own = challengeOf(ctx.entropy.bytes('challenge', 16))
    if (own === peer.challenge.value) throw new Error('encounter.scan: no fresh challenge distinct from the displayed one')
    const bind = await digestDoc({ ceremony: CEREMONY, challenges: [own, peer.challenge.value].sort() }, S)
    const at = iso(ctx.when)
    const sign = signer(ctx, label)
    const credential = await diSignWith(me.anchor, sign, credentialBody(me.anchor, peer.anchor, CEREMONY, peer.challenge.value, bind, at), at, S) as unknown as Json
    const name = nameFor(ctx.snapshot, input?.name)
    const hints = input?.carrier !== undefined ? { deliveryHints: input.carrier.deliveryHints } : {}
    const sent = cardBody(me, { ...(name !== undefined ? { name } : {}), ...hints, challenge: { value: own, issuedAt: at }, sentTo: peer.anchor, boundTo: peer.challenge.value })
    const sentCard = await diSignWith(me.anchor, sign, sent as unknown as Record<string, Json>, at, S) as unknown as Json
    const threadId = ctx.entropy.id('thread.id')
    const doc = { id: ctx.entropy.id('doc.id'), type: BUNDLE_TYPE, issuer: me.anchor, recipient: peer.anchor, threadId, issuedAt: at, payload: { card: sentCard, credential } }
    return {
      peer, label, nonce, rkid: me.keyAgreement, own, bind, threadId, credential, credDigest: await digestDoc(credential, S), sentCard,
      doc: { digest: await digestDoc(doc, S), envelope: await sealWith(ctx, doc as unknown as Json, peer.keyAgreement) },
    }
  },
  apply (state, prepared, input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    if (nonceStale(state, input?.carrier, p.nonce)) return no('carrier-nonce-invalid')
    const peerValue = p.peer.challenge.value as string
    // 5.3 single use from the scanner's side: a displayed value already in
    // one of the own records never enters a second enactment (5170)
    if (challengeUsed(state, peerValue)) return no('already-scanned', 'RLTP-ENC-5170')
    if (state.register.labels.includes(p.label) || tupleByLabel(state, p.label)) throw new Error(`encounter.scan: the pair label ${p.label} is not fresh`)
    if (resolve(state, p.own, when) !== 'unknown') throw new Error('encounter.scan: the own challenge is not fresh')
    if (threadInUse(state, p.threadId)) throw new Error('encounter.scan: the thread is not fresh')
    // the credential binds c_B: issued only inside its window (5.6 step 6)
    if (!issuanceOpen(Date.parse(p.peer.challenge.issuedAt), when)) return no('stale-issuance', 'RLTP-ENC-5530')
    const ids = idsOf(p.label)
    const opened = openTuple(state, {
      relId: ids.relId, contactId: ids.contactId, ownPairLabel: p.label, counterpartAnchor: p.peer.anchor,
      counterpartKeyAgreement: p.peer.keyAgreement, provenance: { kind: 'ceremony' }, nonce: p.nonce,
    }, p.rkid, when)
    const record: EnactmentRecord = {
      ceremony: CEREMONY, own: p.own, tCh: when, peer: peerValue, counterpart: p.peer.anchor, card: p.peer as JsonObject, bind: p.bind,
      at: when, label: p.label, relId: ids.relId, role: 'scanner', out: { digest: p.credDigest, credential: p.credential as JsonObject }, in: null,
      thread: p.threadId, bundleDigest: p.doc.digest, threads: {}, sentCard: p.sentCard as JsonObject | null, counterPending: false,
    }
    return {
      state: withRecord({ ...opened.state, register: carrierOf(opened.state.register, ids.relId, input?.carrier) }, record),
      outbound: [{
        digest: p.doc.digest, envelope: p.doc.envelope, type: BUNDLE_TYPE, threadId: p.threadId,
        recipient: { contactId: ids.contactId, rkid: p.rkid, keyAgreement: p.peer.keyAgreement },
      }],
      events: [
        ...(opened.events ?? []),
        { type: 'encounter.recorded', contactId: ids.contactId, relationshipId: ids.relId, role: 'scanner' },
        { type: 'encounter.scanned', contactId: ids.contactId, card: p.sentCard as JsonObject },
      ],
      duties: opened.duties,
    }
  },
}

// ── the optical leg: capture a sent card (5.8, 5710) ───────────────────

type CapturePrep = Refusal | { card: Card, label: string, bind: string }

const captureDef: CommandDef<CaptureInput, CapturePrep> = {
  human: true,
  async prepare (ctx, input) {
    const card = input?.card as Card
    if ((await cardOk(card, ctx.crypto.subtle)) !== null) return no('card-invalid', 'RLTP-ENC-6010')
    if (typeof card.sentTo !== 'string' || typeof card.boundTo !== 'string') return no('card-invalid', 'RLTP-ENC-6030')
    if (card.challenge.value === card.boundTo) return no('card-invalid', 'RLTP-ENC-5160')
    // sentTo = the own anchor that displayed boundTo (6050, 4.4)
    const s = ctx.snapshot.encounter
    const label = Object.hasOwn(s.records, card.boundTo) ? s.records[card.boundTo].label
      : Object.hasOwn(s.challenges, card.boundTo) ? s.challenges[card.boundTo].label : null
    if (label !== null && (await ctx.keys.anchorOf(label)).anchor !== card.sentTo) return no('card-invalid', 'RLTP-ENC-6050')
    return { card, label: label ?? '', bind: await digestDoc({ ceremony: CEREMONY, challenges: [card.boundTo, card.challenge.value].sort() }, ctx.crypto.subtle) }
  },
  apply (state, prepared, _input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    const { card } = p
    const st = resolve(state, card.boundTo, when)
    if (st === 'unknown') {
      const latch = latchOf(state, card.boundTo, when)
      return { ...no('gate-expired', 'RLTP-ENC-5460'), ...(latch ? { latch } : {}) }
    }
    if (st === 'recorded') {
      // the taxonomy of 5.5 (5430–5450)
      const r = state.encounter.records[card.boundTo]
      if (r.counterpart !== card.anchor) return no('consumed-challenge', 'RLTP-ENC-5440')
      if (jcs(r.card) !== jcs(card)) return no('card-mismatch', 'RLTP-ENC-5450')
      return { state: state as HolderState }
    }
    const ch = state.encounter.challenges[card.boundTo]
    if (challengeUsed(state, card.challenge.value)) return no('consumed-challenge', 'RLTP-ENC-5170')
    if (!futureOk(ch.tCh, when)) return no('gate-future', 'RLTP-ENC-5390')
    return recordCreating(state, { label: ch.label, own: ch.value, tCh: ch.tCh, card, bind: p.bind, rkid: rkidOf(state, ch.label), when, in: null, thread: null, digest: null })
  },
}

/** The own key-agreement id a label derives under, from `addresses`. */
function rkidOf (state: Readonly<HolderState>, label: string): string {
  for (const [rkid, k] of Object.entries(state.addresses.keys)) if (k.label === label) return rkid
  throw new Error(`encounter: no address key for ${label}`)
}

/** The displayer's record-creating effect (5.5, 5650, 5710): the record,
 *  the fresh tuple, the challenge superseded (5220), the confirm prompt. */
function recordCreating (state: Readonly<HolderState>, x: {
  label: string, own: string, tCh: Millis, card: Card, bind: string, rkid: string, when: Millis,
  in: { digest: string, credential: Json } | null, thread: string | null, digest: string | null,
}): Applied {
  const ids = idsOf(x.label)
  const nonce = Object.hasOwn(state.register.pairNonces, x.label) ? state.register.pairNonces[x.label] : undefined
  const opened = openTuple(state, {
    relId: ids.relId, contactId: ids.contactId, ownPairLabel: x.label, counterpartAnchor: x.card.anchor,
    counterpartKeyAgreement: x.card.keyAgreement, provenance: { kind: 'ceremony' }, ...(nonce !== undefined ? { nonce } : {}),
  }, x.rkid, x.when)
  const record: EnactmentRecord = {
    ceremony: CEREMONY, own: x.own, tCh: x.tCh, peer: x.card.challenge.value, counterpart: x.card.anchor, card: x.card as JsonObject, bind: x.bind,
    at: x.when, label: x.label, relId: ids.relId, role: 'displayer', out: null, in: x.in as HeldCredential | null, thread: x.thread, bundleDigest: x.digest,
    threads: {}, sentCard: null, counterPending: false,
  }
  const challenges = { ...opened.state.encounter.challenges }
  delete challenges[x.own]
  const prompt: Prompt = {
    id: confirmPromptId(x.own), kind: 'encounter-confirm', contactId: ids.contactId, openedAt: x.when,
    // the counter credential binds c_A: acceptable only inside its window (5.6 step 6)
    expiresAt: issuanceEnd(Date.parse(x.card.challenge.issuedAt)),
  }
  const next = withRecord({ ...opened.state, encounter: { ...opened.state.encounter, challenges } }, record)
  return {
    state: { ...next, prompts: { ...next.prompts, [prompt.id]: prompt } },
    events: [
      ...(opened.events ?? []),
      { type: 'encounter.recorded', contactId: ids.contactId, relationshipId: ids.relId, role: 'displayer' },
      ...(x.in ? [{ type: 'encounter.accepted', contactId: ids.contactId, relationshipId: ids.relId, mutual: false } as EventDraft] : []),
      { type: 'prompt.opened', promptId: prompt.id, kind: 'encounter-confirm' },
    ],
    duties: opened.duties,
  }
}

// ── the counter-step (5.8 step 4, 5750–5780) ───────────────────────────

interface CounterDoc { digest: string, envelope: OutboundDraft['envelope'], threadId: string }
type CounterPrep = Refusal | { own: string, credential: Json, digest: string, doc: CounterDoc | null }

/** The counter-step's delivery document in the bundle's thread (4.3, 5760). */
async function counterDoc (ctx: PrepareCtx, r: Readonly<EnactmentRecord>, issuer: string, credential: Json, threadId: string): Promise<CounterDoc> {
  const doc = {
    id: ctx.entropy.id('doc.id'), type: DELIVERY_TYPE, issuer, recipient: r.counterpart, threadId, issuedAt: iso(ctx.when),
    ceremony: { step: 'counter', enactment: r.bind }, payload: { credential },
  }
  return { digest: await digestDoc(doc, ctx.crypto.subtle), envelope: await sealWith(ctx, doc as unknown as Json, (r.card as Card).keyAgreement), threadId }
}

/** The tuple the counter-step of a record is issued on, or null where the
 *  record takes none any more: its tuple is there and not deactivated by a
 *  chain append (6240). The one place that says so: the choice among a
 *  contact's records, the step itself and the sweep of the prompts ask
 *  here, so a request that is shown can be accepted and one that cannot is
 *  not shown. */
function counterTuple (state: Readonly<HolderState>, r: Readonly<EnactmentRecord>): { rel: Relationship, tuple: Tuple } | null {
  const at = tupleByLabel(state, r.label)
  if (!at) return null
  // a holder that keeps the recognition register: its relationships are sets, the tuple of the newest encounter
  // need not lead and a tuple that led before can lead again, so the tuple says nothing. The one request of the
  // relationship that holds the record's tuple today stands (standingRequest), and it is issued on the record's
  // own tuple, leading or not: the counterpart binds the credential to that tuple and takes it there (pinned)
  if (recognitionOf(state) !== null) return standingRequest(state, at.rel.id)?.own === r.own ? at : null
  return !at.tuple.deactivated ? at : null
}

/**
 * The one request of a relationship that stays open to a confirmation once
 * its tuples are known to be one relationship, or null where none does.
 * Not asked by anything yet: the chain append decides by the tuple
 * (counterTuple), and this is the rule for relationships united as a set,
 * where the tuple of the newest encounter need not lead.
 *
 * Decided over every encounter on the relationship's tuples, scanned or
 * displayed, confirmed or not: the newest by the time of the own card
 * (`tCh`: the own challenge's issuance; the booking time `at` depends on
 * the order two bundles arrived in), of two at one time the greater own
 * challenge value. That one is the request where it is a displayer's
 * record whose own credential is not issued. Every other request of the
 * relationship is displaced and stays so: confirming the newest brings no
 * older one back, since the choice never looks at what is still open.
 * Whether the request can still be issued (its window, its key) is the
 * step's to check.
 */
export function standingRequest (state: Readonly<HolderState>, relId: string): EnactmentRecord | null {
  const rel = Object.hasOwn(state.relationships, relId) ? state.relationships[relId] : undefined
  if (!rel) return null
  const labels = new Set(rel.tuples.map((t) => t.ownPairLabel))
  let newest: EnactmentRecord | null = null
  for (const r of Object.values(state.encounter.records)) {
    if (!labels.has(r.label)) continue
    if (newest === null || r.tCh > newest.tCh || (r.tCh === newest.tCh && r.own > newest.own)) newest = r
  }
  return newest !== null && newest.role === 'displayer' && newest.out === null ? newest : null
}

/** The displayer's record of a contact the counter-step issues on: among
 *  those whose own credential is not issued, one the step can still issue
 *  on. First by what `applyCounter` asks: a tuple that takes the issuance (counterTuple),
 *  then an issuance window still open at `when` (5530); among equals the
 *  newest, of two booked at one time the one on its relationship's active
 *  head, then the greater challenge (a fixed order). Where none can take
 *  it, the best by that order, which the step refuses with its reason. */
function counterRecord (state: Readonly<HolderState>, contactId: string, when: Millis): EnactmentRecord | Refusal {
  const c = findContact(state, contactId)
  if (!c) return no('unknown-contact')
  const ids = new Set([c.id, ...c.aliases])
  const mine = Object.values(state.encounter.records).filter((r) => r.role === 'displayer' && ids.has(placeOf(state, r).contactId))
  if (!mine.length) return no('no-record')
  const open = mine.filter((r) => r.out === null)
  if (!open.length) return no('already-issued')
  const takes = (r: Readonly<EnactmentRecord>): number => (counterTuple(state, r) ? 1 : 0)
  const inWindow = (r: Readonly<EnactmentRecord>): number => (issuanceOpen(Date.parse((r.card as Card).challenge.issuedAt), when) ? 1 : 0)
  const head = (r: Readonly<EnactmentRecord>): number => (tupleByLabel(state, r.label)?.rel.activeHead === r.label ? 1 : 0)
  return [...open].sort((a, b) => takes(b) - takes(a) || inWindow(b) - inWindow(a) || b.at - a.at || head(b) - head(a) || (a.own < b.own ? 1 : a.own > b.own ? -1 : 0))[0]
}

async function prepareCounter (ctx: PrepareCtx, r: Readonly<EnactmentRecord>): Promise<CounterPrep> {
  const S = ctx.crypto.subtle
  const me = await ctx.keys.anchorOf(r.label)
  const at = iso(ctx.when)
  // the subject's challenge is c_A, the record's peer value (5320)
  const credential = await diSignWith(me.anchor, signer(ctx, r.label), credentialBody(me.anchor, r.counterpart, CEREMONY, r.peer, r.bind, at), at, S) as unknown as Json
  return { own: r.own, credential, digest: await digestDoc(credential, S), doc: r.thread !== null ? await counterDoc(ctx, r, me.anchor, credential, r.thread) : null }
}

/** The counter-step's effect: the own credential committed (5770), its
 *  document out where the bundle's thread is known, else pending (5780);
 *  the confirm prompt of the record closes. */
function applyCounter (state: Readonly<HolderState>, p: CounterPrep, when: Millis, closePrompt: boolean): Applied | Refusal {
  if (isRefusal(p)) return p
  const r = state.encounter.records[p.own]
  if (!r || r.role !== 'displayer') return no('no-record')
  if (r.out !== null) return no('already-issued')
  const at = counterTuple(state, r)
  if (!at) return no('tuple-deactivated')
  if (!issuanceOpen(Date.parse((r.card as Card).challenge.issuedAt), when)) return no('stale-issuance', 'RLTP-ENC-5530')
  if ((p.doc === null) !== (r.thread === null)) throw new Error('encounter.counter: prepared on another thread state')
  const place = placeOf(state, r)
  let next = withRecord(state as HolderState, { ...r, out: { digest: p.digest, credential: p.credential as JsonObject }, counterPending: p.doc === null })
  const events: EventDraft[] = []
  const pid = confirmPromptId(r.own)
  if (closePrompt && Object.hasOwn(next.prompts, pid)) {
    const prompts = { ...next.prompts }
    delete prompts[pid]
    next = { ...next, prompts }
    events.push({ type: 'prompt.decided', promptId: pid, kind: 'encounter-confirm', choice: 'accept' })
  }
  return {
    state: next,
    outbound: p.doc ? [{ digest: p.doc.digest, envelope: p.doc.envelope, type: DELIVERY_TYPE, threadId: p.doc.threadId, recipient: { contactId: place.contactId, rkid: at.tuple.rkid, keyAgreement: at.tuple.counterpartKeyAgreement } }] : [],
    events,
  }
}

const counterDef: CommandDef<CounterInput, CounterPrep> = {
  human: true,
  async prepare (ctx, input) {
    const r = counterRecord(ctx.snapshot, input?.contactId, ctx.when)
    return isRefusal(r) ? r : prepareCounter(ctx, r)
  },
  apply: (state, prepared, _input, when) => applyCounter(state, prepared.value, when, true),
}

/** encounter-confirm: accept issues the counter-step; decline only closes. */
const confirmDecision: DecisionDef<CounterPrep | null> = {
  async prepare (ctx, prompt, choice) {
    if (choice !== 'accept') return null
    const r = ctx.snapshot.encounter.records[prompt.id.slice('encounter:'.length)]
    return r ? prepareCounter(ctx, r) : no('no-record')
  },
  apply (state, prompt, choice, when, prepared) {
    if (choice === 'decline') return { state: state as HolderState }
    // the prompts module closes the prompt and announces the decision
    return applyCounter(state, prepared.value ?? no('no-record'), when, false)
  },
}

// ── encounter-bundle/0.1 (Delivery 4.1) ────────────────────────────────

interface BundlePayload { card: Card, credential: Card }
interface BundlePrep { bind: string, credDigest: string, counter: CounterDoc | null, st: 'open' | 'recorded' | 'unknown' }

/** Delivery 4.1 checks 5–6 under a resolution that found the value held:
 *  the ceremony (5520), the enacting anchor (4100), the enactment binding
 *  (5560), the issuance window (5530); null when they pass. */
function checks56 (state: Readonly<HolderState>, credential: Record<string, any>, own: string, st: 'open' | 'recorded', bind: string, rkid: string): TaskRefusal | null {
  const held = st === 'open' ? state.encounter.challenges[own] : state.encounter.records[own]
  if (credential.credentialSubject.ceremony !== CEREMONY) return refuse('validation-failed', 'RLTP-ENC-5520')
  // the enacting anchor is the one that displayed the bound challenge (4.4)
  if (held.label !== state.addresses.keys[rkid]?.label) return refuse('validation-failed', 'RLTP-ENC-4100')
  if (!sameDigest(credential.credentialSubject.enactmentBinding, bind)) return refuse('validation-failed', 'RLTP-ENC-5560')
  if (!windowOk(credential, held.tCh)) return refuse('stale-issuance', 'RLTP-ENC-5530')
  return null
}

const bundleTask: TaskHandler<BundlePayload, BundlePrep> = {
  proof: 'absent',
  decode: (payload) => (schemaOk('payload-encounter-bundle.schema.json', payload) ? payload as BundlePayload : refuse('malformed')),
  // check 1 (structure, outer/inner, credential format), then the binding:
  // the arrival tuple where the record exists and the issuer is its
  // counterpart, else the bundle itself — it establishes the tuple (4.1),
  // its issuer = card.anchor = credential.issuer
  channel (state, doc, rkid): Channel | TaskRefusal {
    const f = bundleForm(doc)
    if (f) return refuse(f.reason)
    const at = tupleByRkid(state, rkid)
    if (at && doc.issuer === at.tuple.counterpartAnchor) return { keyAgreement: at.tuple.counterpartKeyAgreement, contactId: entryOf(state, at.rel)?.id ?? at.rel.contactId }
    // another issuer on a recorded display key: the record decides at stage
    // 9 (consumed-challenge, 4.1); its ack is never produced
    const k = state.addresses.keys[rkid]
    if (!k || !k.label.startsWith('pair/')) return refuse('validation-failed')
    return { keyAgreement: doc.payload.card.keyAgreement, contactId: idsOf(k.label).contactId }
  },
  // checks 2–4: card proof, credential proof, addressee (no state touched);
  // then check 5 the provisional resolution and, where it found the value
  // held, checks 5–6 at stage 8 (an unknown value goes to stage 9)
  async prepare (ctx, doc, arrival) {
    const { card, credential } = doc.payload
    if (!(await diVerify(card, card.anchor, ctx.crypto.subtle))) return refuse('validation-failed', 'RLTP-ENC-6020')
    const h = await credHead(credential, doc.recipient, false, ctx.crypto.subtle)
    if (h) return refuse(dispositionOf(h), errRef(h))
    const S = ctx.crypto.subtle
    const own = credential.credentialSubject.challenge as string
    const r = Object.hasOwn(ctx.snapshot.encounter.records, own) ? ctx.snapshot.encounter.records[own] : undefined
    // a counter-step issued on the optical leg waited for this thread (5780)
    const counter = r && r.counterPending && r.out && r.counterpart === card.anchor
      ? await counterDoc(ctx, r, doc.recipient, r.out.credential, r.thread ?? doc.threadId) : null
    const bind = await digestDoc({ ceremony: CEREMONY, challenges: [own, card.challenge.value].sort() }, S)
    const st = resolve(ctx.snapshot, own, ctx.when)
    if (st !== 'unknown') {
      const bad = checks56(ctx.snapshot, credential, own, st, bind, arrival.rkid)
      if (bad) return bad
    }
    return { bind, credDigest: await digestDoc(credential, S), counter, st }
  },
  // the authoritative resolution and the branch it selects (4.1); checks
  // 5–6 again only where it differs from the provisional one
  apply (state, prepared, doc, arrival) {
    const p = prepared.value
    const { card, credential } = doc.payload
    const when = arrival.when
    const own = credential.credentialSubject.challenge as string
    const st = resolve(state, own, when)
    if (st === 'unknown') {
      const latch = latchOf(state, own, when)
      return { ...refuse('validation-failed', 'RLTP-ENC-5240'), ...(latch ? { latch } : {}) }
    }
    const held = st === 'open' ? state.encounter.challenges[own] : state.encounter.records[own]
    if (st !== p.st) {
      const bad = checks56(state, credential, own, st, p.bind, arrival.rkid)
      if (bad) return bad
    }
    if (threadInUse(state, doc.threadId) && !sameOpeningBundle(state, card.anchor, doc.threadId, arrival.digest)) return refuse('validation-failed')
    if (st === 'open') {
      if (challengeUsed(state, card.challenge.value)) return refuse('validation-failed', 'RLTP-ENC-5170')
      if (!futureOk(held.tCh, when)) return refuse('gate-future', 'RLTP-ENC-5390')
      return recordCreating(state, {
        label: held.label, own, tCh: held.tCh, card, bind: p.bind, rkid: arrival.rkid, when,
        in: { digest: p.credDigest, credential: credential as Json }, thread: doc.threadId, digest: arrival.digest,
      })
    }
    // recorded: the record decides (4.1)
    const r = held as EnactmentRecord
    if (r.counterpart !== card.anchor) return refuse('consumed-challenge', 'RLTP-ENC-5440')
    if (jcs(r.card) !== jcs(card)) return refuse('validation-failed', 'RLTP-ENC-5730')
    const e = acceptTail(credential, facts(r), 'bundle')
    if (e) return refuse(dispositionOf(e), errRef(e))
    if (r.in && !sameDigest(r.in.digest, p.credDigest)) return refuse('validation-failed', 'RLTP-ENC-5570')
    // the record-aware effect: no gate, no second record (5740)
    const thread = r.thread ?? doc.threadId
    const next: EnactmentRecord = {
      ...r,
      in: r.in ?? { digest: p.credDigest, credential: credential as JsonObject },
      thread,
      bundleDigest: r.bundleDigest ?? arrival.digest,
      threads: thread === doc.threadId ? r.threads : { ...r.threads, [doc.threadId]: arrival.digest },
      counterPending: r.counterPending && !p.counter,
    }
    const place = placeOf(state, r)
    const at = tupleByLabel(state, r.label)
    const events: EventDraft[] = r.in ? [] : [{ type: 'encounter.accepted', contactId: place.contactId, relationshipId: place.relationshipId, mutual: r.out !== null }]
    const outbound: OutboundDraft[] = p.counter && at
      ? [{ digest: p.counter.digest, envelope: p.counter.envelope, type: DELIVERY_TYPE, threadId: p.counter.threadId, recipient: { contactId: place.contactId, rkid: at.tuple.rkid, keyAgreement: at.tuple.counterpartKeyAgreement } }]
      : []
    return { state: withRecord(state as HolderState, next), events, outbound }
  },
}

const errRef = (e: CredError): string => ({
  ERR_VERSION: 'RLTP-ENC-5480', ERR_SIG: 'RLTP-ENC-5490', ERR_ADDRESSEE: 'RLTP-ENC-5500', ERR_NO_RECORD: 'RLTP-ENC-5510',
  ERR_CEREMONY: 'RLTP-ENC-5520', ERR_STALE_ISSUANCE: 'RLTP-ENC-5530', ERR_BINDING: 'RLTP-ENC-5560', ERR_CONFLICT: 'RLTP-ENC-5570',
} as const)[e]

// ── encounter-credential-delivery/0.1 (Delivery 4.3) ───────────────────

interface DeliveryPayload { credential: Card }
interface DeliveryPrep { verdict: CredError | null, credDigest: string }

const deliveryTask: TaskHandler<DeliveryPayload, DeliveryPrep> = {
  proof: 'absent',
  // bound to the enactment record on its tuple (below): a late counter
  // credential is taken against the record even where a chaining has
  // deactivated that tuple since (4.2; encounter review 2/14); no new
  // issuance goes out on it
  pinned: true,
  decode: (payload) => (schemaOk('payload-encounter-credential-delivery.schema.json', payload) ? payload as DeliveryPayload : refuse('malformed')),
  async prepare (ctx, doc, arrival) {
    const f = deliveryForm(doc)
    if (f) return refuse('validation-failed', 'RLTP-ENC-5760')
    // the relationship channel to the issuer: a record on the arrival tuple
    const at = tupleByRkid(ctx.snapshot, arrival.rkid)
    if (!at || !recordOfLabel(ctx.snapshot, at.tuple.ownPairLabel)) return refuse('validation-failed')
    // 5.6 steps 1–3, no state touched; the rest runs in the transaction
    return { verdict: await credHead(doc.payload.credential, doc.recipient, true, ctx.crypto.subtle), credDigest: await digestDoc(doc.payload.credential, ctx.crypto.subtle) }
  },
  apply (state, prepared, doc, arrival) {
    const at = tupleByRkid(state, arrival.rkid)!
    const r = recordOfLabel(state, at.tuple.ownPairLabel)!
    // the thread rule of 4.3: counter in the bundle's thread, deliver outside it
    const step = (doc.ceremony as { step?: unknown } | undefined)?.step
    const inBundle = r.thread !== null && doc.threadId === r.thread
    if (step === 'counter' && !inBundle) return refuse('validation-failed', 'RLTP-ENC-5760')
    if (step === 'deliver' && inBundle) return refuse('validation-failed')
    if (!inBundle && threadInUse(state, doc.threadId)) return refuse('validation-failed')
    // the defined effect: buffering (the thread reserved); acceptance (5.6)
    // in the same transaction, its outcome never signaled (7.4)
    const cred = doc.payload.credential
    const p = prepared.value
    const bound = Object.hasOwn(state.encounter.records, cred.credentialSubject.challenge) ? state.encounter.records[cred.credentialSubject.challenge] : undefined
    let e: CredError | null = p.verdict ?? acceptTail(cred, bound && bound.label === r.label ? facts(bound) : undefined, 'credential')
    if (!e && r.in && !sameDigest(r.in.digest, p.credDigest)) e = 'ERR_CONFLICT'
    let next: EnactmentRecord = inBundle ? r : { ...r, threads: { ...r.threads, [doc.threadId]: arrival.digest } }
    const events: EventDraft[] = []
    if (!e && !r.in) {
      next = { ...next, in: { digest: p.credDigest, credential: cred as JsonObject } }
      const place = placeOf(state, r)
      events.push({ type: 'encounter.accepted', contactId: place.contactId, relationshipId: place.relationshipId, mutual: r.out !== null })
    }
    return { state: next === r ? state as HolderState : withRecord(state as HolderState, next), events }
  },
}

// ── retention: the aging latch's end (5200–5230) ───────────────────────

function retainChallenges (state: Readonly<HolderState>, when: Millis, room?: Room): HolderState {
  const challenges = leaving(state.encounter.challenges, ['encounter', 'challenges'], 'challenge', (c) => challengeAged(c.tCh, when), room)
  return challenges === state.encounter.challenges ? state as HolderState : { ...state, encounter: { ...state.encounter, challenges } }
}

/** Whether a further confirmation toward the contact of a record would
 *  change nothing: the contact shows verified both ways by records of this
 *  one relationship, and the counterpart is known to hold the own
 *  credential. Read over the records on the tuples of the record's
 *  relationship that belong to the record's entry:
 *   - the entry, as the contact view forms `verification` (a relationship
 *     behind two entries, 2145, verifies each by its own tuples);
 *   - the relationship, since tuples are one relationship once the
 *     continuity showed they are (6a.4), which a merge of entries (2140)
 *     does not show;
 *   - one of them holds the counterpart's credential, and one the own
 *     credential acknowledged (`outAcked`: a verified ack of the document
 *     that carried it). An own credential that did not arrive leaves the
 *     counterpart unverified, and the request of a later meeting is what
 *     repairs it; an adapter's report of delivery is no such knowledge,
 *     and a record written before codec 8 carries none. */
function settledBothWays (state: Readonly<HolderState>, r: Readonly<EnactmentRecord>): boolean {
  const at = tupleByLabel(state, r.label)
  if (!at) return false
  const entry = findContact(state, at.tuple.entryId)
  const ids = new Set(entry ? [entry.id, ...entry.aliases] : [at.tuple.entryId])
  const tuples = new Set(at.rel.tuples.filter((t) => ids.has(t.entryId)).map((t) => t.ownPairLabel))
  const rs = Object.values(state.encounter.records).filter((x) => tuples.has(x.label))
  if (!rs.some((x) => x.in !== null)) return false
  return rs.some((x) => x.out !== null && x.outAcked === true)
}

/** The confirm prompts that are not asked any more, of a record whose own
 *  credential is not issued: its tuple was deactivated by a chain append,
 *  so no decision can accept it (6240: the later encounter's tuple is the
 *  relationship's head, and its record carries the counter-step); or a
 *  decision would change nothing (settledBothWays). A fresh tuple's
 *  request opens with its record, when nothing says yet whose relationship
 *  it continues, and goes here once the continuity chained it onto one
 *  settled both ways. */
function deadPrompts (state: Readonly<HolderState>): string[] {
  const out: string[] = []
  for (const p of Object.values(state.prompts)) {
    if (p.kind !== 'encounter-confirm') continue
    const r = state.encounter.records[p.id.slice('encounter:'.length)]
    if (r && r.out === null && (!counterTuple(state, r) || settledBothWays(state, r))) out.push(p.id)
  }
  return out.sort()
}
/** The sweep that ends them (resume runs it after the duties; a commit
 *  that leaves one wakes it at once): the prompts go without a decision,
 *  as an expired prompt goes with tick. Until then accepting one of a
 *  deactivated tuple is refused as tuple-deactivated; one of a
 *  relationship settled both ways is still taken (the human saw it). */
const deadPromptSweep: SweepHandler<null> = {
  pending: (state) => deadPrompts(state),
  reads: ['prompts', 'encounter', 'relationships', 'contacts'],
  prepare: async () => null,
  apply (state, _p, _when, room) {
    const dead = deadPrompts(state)
    if (!dead.length) return { state: state as HolderState }
    const prompts = { ...state.prompts }
    let gone = false
    for (const id of dead) {
      const of = prompts[id].contactId, contact = of === undefined ? undefined : findContact(state, of)
      const piece: WorkPiece = { work: 'prompt', ref: id, ...(contact ? { contactId: contact.id } : {}) }
      if (room && (!room.begin(piece) || !room.take(piece, [[['prompts', id], prompts[id], undefined]]))) continue
      delete prompts[id]
      gone = true
    }
    return { state: gone ? { ...state, prompts } : state as HolderState }
  },
}

// ── the own credential acknowledged ────────────────────────────────────

/** The record whose own credential the outbox item `ref` carried: a
 *  scanner's bundle by its digest (the opening one, or one re-issued on a
 *  later thread); a displayer's counter-step document by the tuple it went
 *  out on and its thread, the bundle's. No other document of the module
 *  carries an own credential. */
function recordOfSent (state: Readonly<HolderState>, ref: string): EnactmentRecord | undefined {
  const item = state.outbox[ref]
  if (!item) return undefined
  for (const r of Object.values(state.encounter.records)) {
    if (r.out === null) continue
    if (item.type === BUNDLE_TYPE && r.role === 'scanner' &&
      ((r.bundleDigest !== null && sameDigest(r.bundleDigest, ref)) || Object.values(r.threads).some((d) => sameDigest(d, ref)))) return r
    if (item.type === DELIVERY_TYPE && r.role === 'displayer' && r.thread === item.threadId && tupleByLabel(state, r.label)?.tuple.rkid === item.recipient.rkid) return r
  }
  return undefined
}

/** A verified acknowledgement of a document that carried an own credential
 *  (the engine runs this for an ack alone, never for an adapter's report):
 *  the record says from now on that the counterpart holds it. */
const credentialAcked: AckHandler = (state, ref) => {
  const r = recordOfSent(state, ref)
  return { state: !r || r.outAcked === true ? state as HolderState : withRecord(state as HolderState, { ...r, outAcked: true }) }
}

/** When retainChallenges drops an aged challenge (5.3): the first whole
 *  second past its maximum age and the skew (the timer contract, engine.ts). */
const challengeDeadlines = (state: Readonly<HolderState>): Millis[] =>
  Object.values(state.encounter.challenges).map((c) => (Math.floor(c.tCh / 1000) + (CHALLENGE_MAX_AGE + SKEW_TOLERANCE) / 1000 + 1) * 1000)

/** The encounter module createHolder registers. */
export function encounterModule (): HolderModule {
  return Object.freeze({
    name: 'encounter',
    commands: Object.freeze({
      [ENCOUNTER_COMMANDS.show]: showDef,
      [ENCOUNTER_COMMANDS.scan]: scanDef,
      [ENCOUNTER_COMMANDS.capture]: captureDef,
      [ENCOUNTER_COMMANDS.counter]: counterDef,
    }),
    tasks: Object.freeze({ [BUNDLE_TYPE]: bundleTask, [DELIVERY_TYPE]: deliveryTask }),
    decisions: Object.freeze({ 'encounter-confirm': confirmDecision }),
    sweeps: Object.freeze({ 'encounter.deadPrompts': deadPromptSweep }),
    acks: Object.freeze({ [BUNDLE_TYPE]: credentialAcked, [DELIVERY_TYPE]: credentialAcked }),
    retain: retainChallenges,
    deadlines: challengeDeadlines,
  })
}
