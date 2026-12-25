// shared-connect 0.1 on the holder (design/interop/shared-connect-app-modell, B1/B2; design (d) of
// 9 November 2026): the enactments a holder opens (as inviter) or joins (as responder), run by the
// step machines of shared-connect-flow.ts, persisted in HolderState.sharedConnect, with the human's
// confirmation as a prompt and, at completion, a relationship like encounter-scan's where the
// counterpart's issue carried the RLTP card (its pair X25519 key); without one (Keyring, Consensual) the
// enactment stays as held credentials.
//
// Identities (design (d)): the pairwise identifier is a register label (`pair/<digest(nonce)>`, Identity
// §6.1: anchor and X25519 key from the KeyProvider, as encounter-scan does); the messaging identity is
// the per-encounter did:peer:2 the KeyProvider derives from the 16-byte challenge this side minted
// (`sharedConnectMessaging`, DEVIATION D5), whose key the app's carrier also holds for TSP.
//
// What it registers:
//   human acts  sharedconnect.show      the inviter: fresh pair label, fresh handle, messaging identity,
//                                       the trigger link; event sharedconnect.shown
//               sharedconnect.propose   the responder: the link read, fresh pair label and challenge,
//                                       the propose; events sharedconnect.proposed, .send
//               sharedconnect.back      the responder, without a carrier: its proposal shown back as a
//                                       code with its card; the relationship opens from the inviter's
//                                       card in the link; event sharedconnect.shown (the back-code)
//   act         sharedconnect.receive   a document the carrier delivered (opened; the TSP sender named):
//                                       the machine's answer as events and .send
//               sharedconnect.readBack  the inviter's camera read a back-code: the proposal as if delivered,
//                                       the responder's card kept; the relationship opens when the person
//                                       accepts
//
// The offline path (two codes, no carrier): a link shown in person carries the inviter's card, the
// back-code the responder's. The responder opens when it shows the back-code, the inviter when its
// person accepts a proposal read from one; the acceptance, the credentials and the receipts follow by
// a carrier whenever there is one, and complete the enactment as they do otherwise.
//   decision    shared-connect-confirm  the inviter's accept / decline of the proposal
//   keepKeys    the pair labels' keys of open enactments
//   retain      enactments closed longer than RETENTION ago are dropped
//
// Documents go out through the event sharedconnect.send (and, after a restart, the view's `outbox`):
// the app's carrier is the TSP wire, outside the holder's RLTP outbox. The persistence rule of the
// machines holds here by construction: the snapshot is in the commit before the event is released.
import type { HolderModule, CommandDef, DecisionDef, PrepareCtx, Applied, Refusal } from './engine.js'
import { leaving } from './tick-room.js'
import type { Room } from './resume-room.js'
import type { HolderState, SharedConnectEnactment, Prompt, Millis } from './state.js'
import { metInEnactment, petnameOf, theirChannelOf } from './state.js'
import type { Json, JsonObject } from './core.js'
import type { ActError } from './results.js'
import type { EventDraft } from './engine.js'
import { jcs, b64uOf, fromB64u } from './core.js'
import { digestBytes } from './crypto.js'
import { withPairNonce, withCarrierNonce, canonicalCarrierNonce } from './identity-state.js'
import { idsOf, offerRefusal, nonceStale, type CarrierOfferInput } from './encounter/ceremony.js'
import { openTuple } from './trust/continuity.js'
import * as sc from './shared-connect.js'
import type { Party, Relay, Channel } from './shared-connect.js'
import { Inviter, Responder, type FlowResult, type InviterSnapshot, type ResponderSnapshot, type FlowOptions, Machine } from './shared-connect-flow.js'

export const SC_COMMANDS = Object.freeze({ show: 'sharedconnect.show', propose: 'sharedconnect.propose', receive: 'sharedconnect.receive', back: 'sharedconnect.back', readBack: 'sharedconnect.readBack', rename: 'sharedconnect.rename' })
export const SC_PROMPT = 'shared-connect-confirm' as const
export const promptIdOf = (id: string): string => 'sharedconnect:' + id
/** a declined, failed or never answered enactment is kept this long after it closed (or its link expired);
 *  a complete enactment stays: its flow snapshot holds both signed credentials and the propose they cite,
 *  the only place the holder keeps them (the relationship stores identifiers and keys, no credentials) */
export const RETENTION = 30 * 24 * 3_600_000

/** `carrier`: the carrier offer as show and scan take it (Encounter 6080, 6090; Identity §7a.3): the nonce N
 *  enters the register under the relationship the pair label opens, the hints travel in this side's card of
 *  the issue step, so the relationship the ceremony opens is carried like one of encounter-scan. The hints
 *  are the act's: fixed and journaled with it, signed into the card when the issue step comes (for a sent
 *  link up to days later); a carrier changed in between is not reflected, the app starts a new enactment */
/** `origin`: the link's host (`https://…`, no path), where the app that shows it is reachable as an app link and
 *  a page explains the code to someone without the app; the flow stays the registered URI (`_type` absolute).
 *  Default: the VTI link host. */
/** `assertion: false`: this side's messaging identity is written without the `.A` segment (`peer2Of`'s option,
 *  50 characters shorter in the link); the step proofs need only `authentication`. Default: with `.A`. The
 *  identity is stored with the enactment, so a restart keeps the form chosen here. */
/** `card: false`: a code shown in person without this side's card, about a third shorter (a smaller QR code). Its
 *  scanner then has no way back without a carrier (`no-card`); an app leaves the card out where a carrier is in reach.
 *  Taken only where the code names a relay: a code without one keeps the card, its only way back. */
export interface ShowInput { relays: Relay[], minutes?: number, name?: string, channel?: 'displayed' | 'sent', carrier?: CarrierOfferInput, origin?: string, assertion?: boolean, card?: boolean }
export interface ProposeInput { link: string, relays: Relay[], channel: 'scan' | 'link', name?: string, carrier?: CarrierOfferInput, assertion?: boolean }
export interface ReceiveInput { doc: unknown, sender: string }
/** `id`: the enactment this side answered as responder; `origin`: the host of the code, as `show` takes it */
/** `link`: the full rendering of the same invitation, read now, where this side scanned the smaller one first: its card
 *  is taken (`Responder.takeCard`) and the back-code made with it */
export interface BackInput { id: string, origin?: string, link?: string }
/** `id`: the enactment whose link this side shows; `code`: the back-code its camera read */
export interface ReadBackInput { id: string, code: string }

const no = (code: ActError, ref?: string): Refusal => ({ ok: false, code, ...(ref ? { ref } : {}) })
/** the register with the offer's carrier nonce under the relationship `label` opens, or unchanged without an offer */
const carrierOf = (r: HolderState['register'], label: string, carrier: CarrierOfferInput | undefined): HolderState['register'] =>
  carrier === undefined ? r : withCarrierNonce(r, idsOf(label).relId, carrier.nonce)
/** `origin` as a bare https origin, as the URL parser reads it: no credentials, no path, no query or fragment,
 *  no port (the link host is a public name); anything else falls back to the default host */
const linkOrigin = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  let u: URL
  try { u = new URL(v) } catch { return undefined }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.pathname !== '/' || u.search || u.hash) return undefined
  return u.origin === v ? v : undefined
}
/** the messaging identity of an act: `.A` left out only where the input says `assertion: false` */
const messagingDid = (m: { ed: Uint8Array, x: Uint8Array }, relays: Relay[], assertion: unknown): string =>
  assertion === false ? sc.peer2Of(m.ed, m.x, relays, { assertion: false }) : sc.peer2Of(m.ed, m.x, relays)
const isRefusal = (x: unknown): x is Refusal => !!x && typeof x === 'object' && (x as Refusal).ok === false
type Snap = InviterSnapshot | ResponderSnapshot

/** the nonce the messaging identity derives from: the inviter's handle, the responder's own challenge */
const nonceB64Of = (e: Pick<SharedConnectEnactment, 'role' | 'id' | 'flow'>): string => e.role === 'inviter' ? e.id : (e.flow as unknown as ResponderSnapshot).challenge
const nonceOf = (e: SharedConnectEnactment): Uint8Array => fromB64u(nonceB64Of(e))

async function partyOf (ctx: PrepareCtx, e: Pick<SharedConnectEnactment, 'role' | 'id' | 'label' | 'did' | 'name' | 'flow'>): Promise<Party | null> {
  if (!ctx.keys.sharedConnectMessaging) return null
  const m = await ctx.keys.sharedConnectMessaging(nonceOf(e as SharedConnectEnactment))
  const own = await ctx.keys.anchorOf(e.label)
  const p: Party = { messaging: { did: e.did, sign: m.sign }, pair: { anchor: own.anchor, keyAgreement: own.keyAgreement, sign: (h) => ctx.keys.sign(e.label, h) } }
  if (e.name) p.name = e.name
  return p
}
/** the options of one preparation: document ids from this holder's entropy; never shared between holders */
const flowOpts = (ctx: PrepareCtx, carrier?: CarrierOfferInput): FlowOptions => ({ newId: () => ctx.entropy.id('doc.id'), card: true, ...(carrier ? { deliveryHints: [...carrier.deliveryHints] } : {}) })
const machineOf = (ctx: PrepareCtx, party: Party, e: SharedConnectEnactment): Inviter | Responder => e.role === 'inviter'
  ? new Inviter(party, { id: e.id, exp: e.link.exp }, flowOpts(ctx), e.flow as unknown as InviterSnapshot)
  : new Responder(party, e.link, (e.flow as unknown as ResponderSnapshot).challenge, e.channel, flowOpts(ctx), e.flow as unknown as ResponderSnapshot)

// ── the machine's result into the holder's state ───────────────────────

interface Step { id: string, before: string, after: Snap, r: FlowResult }

/** The relationship an enactment opens, from the counterpart's card (design (d)): a tuple under the
 *  enactment's pair label, a contact for it. Null where it cannot open (the label's key is not held, or the
 *  relationship or the contact exists). */
function openFor (s: HolderState, e: SharedConnectEnactment, theirPair: string, keyAgreement: string, when: Millis): (Applied & { contactId: string }) | null {
  const ids = idsOf(e.label)
  const rkid = Object.entries(s.addresses.keys).find(([, k]) => k.label === e.label)?.[0]
  if (!rkid || Object.hasOwn(s.relationships, ids.relId) || Object.hasOwn(s.contacts, ids.contactId)) return null
  const opened = openTuple(s, { relId: ids.relId, contactId: ids.contactId, ownPairLabel: e.label, counterpartAnchor: theirPair, counterpartKeyAgreement: keyAgreement, provenance: { kind: 'ceremony' } }, rkid, when)
  return { ...opened, contactId: ids.contactId }
}

/** The counterpart's card a completed enactment opens from: the card in its issue; for the responder, where that
 *  issue carries none, the inviter's card from the link it read, verified then, and only for the pair the
 *  acceptance names (the machine already refuses an acceptance for another pair and an issue card with another
 *  key). The inviter takes no such fallback: a card from a back-code opens only at the acceptance and only for a
 *  link shown in person (below in applyStep). Null where there is no card to open from. */
function openingCardOf (e: SharedConnectEnactment, after: Snap, theirPair: string | null): { keyAgreement: unknown } | null {
  const issued = sc.cardOfIssue(after.issueTheirs)
  if (issued || e.role !== 'responder') return issued
  const code = after.codeCard as { anchor: unknown, keyAgreement: unknown } | undefined
  return code && theirPair !== null && code.anchor === theirPair ? code : null
}

function applyStep (state: Readonly<HolderState>, step: Step, when: Millis, extra: EventDraft[] = []): Applied | Refusal {
  const e = state.sharedConnect.enactments[step.id]
  if (!e) return no('enactment-unknown')
  if (jcs(e.flow) !== step.before) return no('concurrent')
  const after = step.after
  const events: EventDraft[] = [...extra]
  let s: HolderState = state as HolderState
  let duties: Applied['duties'] = []
  let prompts = state.prompts
  let status = e.status
  let contactId = e.contactId
  let theirPair = e.theirPair
  for (const ev of step.r.events) {
    switch (ev.kind) {
      case 'proposed': {
        const prompt: Prompt = { id: promptIdOf(e.id), kind: SC_PROMPT, openedAt: when, expiresAt: (e.link.exp + sc.CLOCK_TOLERANCE_S) * 1000 + RETENTION }
        prompts = { ...prompts, [prompt.id]: prompt }
        theirPair = ev.relationshipDid
        events.push({ type: 'prompt.opened', promptId: prompt.id, kind: SC_PROMPT }, { type: 'sharedconnect.pending', id: e.id, promptId: prompt.id, name: ev.name })
        break
      }
      case 'accepted': theirPair = ev.relationshipDid; events.push({ type: 'sharedconnect.accepted', id: e.id }); break
      case 'declined': status = 'declined'; events.push({ type: 'sharedconnect.declined', id: e.id }); break
      case 'credential': events.push({ type: 'sharedconnect.credential', id: e.id, step: ev.step }); break
      case 'failed': {
        status = 'failed'
        // the counterpart ended the enactment while the person had not decided: the prompt closes with it,
        // silently (as membership does); `sharedconnect.failed` is the event the app reads, no `prompt.*`
        if (Object.hasOwn(prompts, promptIdOf(e.id))) { prompts = { ...prompts }; delete prompts[promptIdOf(e.id)] }
        events.push({ type: 'sharedconnect.failed', id: e.id, code: ev.code })
        break
      }
      case 'refused': events.push({ type: 'sharedconnect.refused', id: e.id, docType: ev.type, reason: ev.reason }); break
      case 'complete': {
        status = 'complete'
        // design (d): the counterpart's card opens the relationship; without one the credentials stay here
        const card = openingCardOf(e, after, theirPair)
        if (card && theirPair && contactId === null) {
          const opened = openFor(s, e, theirPair, card.keyAgreement as string, when)
          if (opened) { s = opened.state; contactId = opened.contactId; events.push(...(opened.events ?? [])); duties = opened.duties ?? [] }
        }
        events.push({ type: 'sharedconnect.complete', id: e.id, contactId })
        break
      }
      default: break // held, ignored: nothing to show
    }
  }
  // the offline path, inviter: its camera read the responder's card from a back-code and its person accepted.
  // Only for a link this side showed in person: a sent link carries no card of ours, the other side cannot open
  if (contactId === null && status === 'open' && e.role === 'inviter' && e.channel === 'displayed' && after.accept && after.codeCard && theirPair === after.codeCard.anchor) {
    const opened = openFor(s, e, after.codeCard.anchor as string, after.codeCard.keyAgreement as string, when)
    if (opened) { s = opened.state; contactId = opened.contactId; events.push(...(opened.events ?? [])); duties = opened.duties ?? [] }
  }
  // each document goes to the party it names as recipient: the responder always to the inviter; the inviter to the
  // proposer of the enactment, and its answer to a proposal on a spent handle to that proposal's sender. One
  // event per recipient, in the order the machine returned the documents
  if (e.role === 'responder') { if (step.r.send.length) events.push({ type: 'sharedconnect.send', id: e.id, to: e.link.from, docs: step.r.send as JsonObject[] }) }
  else {
    const by = new Map<string, JsonObject[]>()
    for (const d of step.r.send as JsonObject[]) { const to = String(d.recipient); by.set(to, [...(by.get(to) ?? []), d]) }
    for (const [to, docs] of by) events.push({ type: 'sharedconnect.send', id: e.id, to, docs })
  }
  const next: SharedConnectEnactment = { ...e, flow: after as unknown as Record<string, Json>, status, contactId, theirPair, closedAt: e.closedAt ?? (status !== 'open' ? when : null) }
  return { state: { ...s, prompts, sharedConnect: { enactments: { ...s.sharedConnect.enactments, [e.id]: next } } }, events, duties }
}

// ── show ───────────────────────────────────────────────────────────────

type ShowPrep = Refusal | { label: string, nonce: string, rkid: string, id: string, did: string, link: string, exp: number, flow: Snap, relays: Relay[], name: string | null, linkLabel: string | null, channel: 'displayed' | 'sent' }

const showDef: CommandDef<ShowInput, ShowPrep> = {
  human: true,
  async prepare (ctx, input) {
    if (!ctx.keys.sharedConnectMessaging) return no('keys-missing')
    const offer = offerRefusal(input?.carrier)
    if (offer) return offer
    const relays = Array.isArray(input?.relays) ? input.relays : []
    const channel = input?.channel === 'sent' ? 'sent' : 'displayed'
    const n32 = ctx.entropy.bytes('founding.nonce', 32)
    const label = 'pair/' + await digestBytes(n32, ctx.crypto.subtle)
    const own = await ctx.keys.anchorOf(label)
    const id16 = ctx.entropy.bytes('challenge', 16)
    const id = sc.challengeOf16(id16)
    const m = await ctx.keys.sharedConnectMessaging(id16)
    const did = messagingDid(m, relays, input?.assertion)
    const nowS = Math.floor(ctx.when / 1000)
    const cap = channel === 'sent' ? sc.MAX_EXP_LINK_S : sc.MAX_EXP_CODE_S
    const exp = nowS + Math.min(Math.max(60, Math.round((input?.minutes ?? 10) * 60)), cap)
    const name = typeof input?.name === 'string' && input.name.length ? input.name : null
    const origin = linkOrigin(input?.origin)
    const party: Party = { messaging: { did, sign: m.sign }, pair: { anchor: own.anchor, keyAgreement: own.keyAgreement, sign: (h) => ctx.keys.sign(label, h) }, ...(name ? { name } : {}) }
    // a code shown in person carries this side's card (the pair keys; the delivery hints come with the issue
    // step) and the name as its label. Too long, the label goes first: without the card the counterpart can
    // open no contact offline (`no-card`), without the label it only lacks the name. A link without the card
    // is the last form, for a counterpart reached by a carrier
    // `card: false` only for a code that names a relay a reader takes (the relays read back from the identity the
    // code carries, as `relayed` reads them): without one the card in the code is the only way back
    const relayedCode = input?.card === false && ((await sc.parsePeer(did))?.relays.length ?? 0) > 0
    const card = channel === 'displayed' && !relayedCode ? await sc.issueCard(party, await sc.linkCardChallenge(did, id, exp), nowS * 1000) : undefined
    // the name as the link carries it (NFC, the one label rule); an invalid name is refused as before, only a
    // valid one that does not fit is dropped
    const shownName = name && channel === 'displayed' ? sc.normalLabel(name) ?? null : undefined
    if (shownName === null) return no('link-invalid')
    const forms: Array<{ card?: Record<string, any>, label?: string }> = card
      ? [{ card, label: shownName }, { card }, { label: shownName }, {}]
      : [{ label: shownName }, {}]
    let link: string | undefined
    let linkLabel: string | null = null
    for (const f of forms) {
      try { link = await sc.sharedConnectLink({ from: did, id, exp, kind: channel === 'sent' ? 'link' : 'code', ...(f.label ? { label: f.label } : {}), ...(f.card ? { card: f.card } : {}) }, origin, nowS); linkLabel = f.label ?? null; break } catch { /* the next, shorter form */ }
    }
    if (link === undefined) return no('link-invalid')
    const flow = new Inviter(party, { id, exp }, flowOpts(ctx, input?.carrier)).snapshot()
    return { label, nonce: b64uOf(n32), rkid: own.keyAgreement, id, did, link, exp, flow, relays, name, linkLabel, channel }
  },
  apply (state, prepared, input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    if (nonceStale(state, input?.carrier, p.nonce)) return no('carrier-nonce-invalid')
    if (state.register.labels.includes(p.label) || Object.hasOwn(state.sharedConnect.enactments, p.id)) throw new Error('sharedconnect.show: the label or the handle is not fresh')
    const e: SharedConnectEnactment = {
      id: p.id, role: 'inviter', label: p.label, did: p.did, relays: p.relays.map((r) => ({ kind: r.kind, address: r.address, ...(r.multiaddrs ? { multiaddrs: [...r.multiaddrs] } : {}) })),
      link: { from: p.did, id: p.id, exp: p.exp, label: p.linkLabel }, channel: p.channel, openedAt: when, closedAt: null, status: 'open',
      flow: p.flow as unknown as Record<string, Json>, contactId: null, theirPair: null, name: p.name,
    }
    return {
      state: {
        ...state,
        // the carrier nonce beside the label, under the relationship the label opens (as encounter.show does)
        register: carrierOf(withPairNonce(state.register, p.label, p.nonce), p.label, input?.carrier),
        addresses: { ...state.addresses, keys: { ...state.addresses.keys, [p.rkid]: { label: p.label, lastShown: when } } },
        sharedConnect: { enactments: { ...state.sharedConnect.enactments, [p.id]: e } },
      },
      events: [{ type: 'sharedconnect.shown', id: p.id, link: p.link, did: p.did }],
    }
  },
}

// ── propose ────────────────────────────────────────────────────────────

type ProposePrep = Refusal | { label: string, nonce: string, rkid: string, id: string, did: string, link: SharedConnectEnactment['link'], flow: Snap, send: any[], relays: Relay[], name: string | null, channel: 'scan' | 'link' }

const proposeDef: CommandDef<ProposeInput, ProposePrep> = {
  human: true,
  async prepare (ctx, input) {
    if (!ctx.keys.sharedConnectMessaging) return no('keys-missing')
    if (typeof input?.link !== 'string') return no('link-invalid')
    const offer = offerRefusal(input.carrier)
    if (offer) return offer
    const nowS = Math.floor(ctx.when / 1000)
    const read = await sc.readSharedConnectLink(input.link, nowS)
    if (!read.ok) return no('link-invalid', read.reason)
    const relays = Array.isArray(input.relays) ? input.relays : []
    const channel = input.channel === 'link' ? 'link' : 'scan'
    const n32 = ctx.entropy.bytes('founding.nonce', 32)
    const label = 'pair/' + await digestBytes(n32, ctx.crypto.subtle)
    const own = await ctx.keys.anchorOf(label)
    const ch16 = ctx.entropy.bytes('challenge', 16)
    const challenge = sc.challengeOf16(ch16)
    const m = await ctx.keys.sharedConnectMessaging(ch16)
    const did = messagingDid(m, relays, input.assertion)
    const name = typeof input.name === 'string' && input.name.length ? input.name : null
    const party: Party = { messaging: { did, sign: m.sign }, pair: { anchor: own.anchor, keyAgreement: own.keyAgreement, sign: (h) => ctx.keys.sign(label, h) }, ...(name ? { name } : {}) }
    const R = new Responder(party, read.link, challenge, channel, flowOpts(ctx, input.carrier))
    const r = await R.start(ctx.when)
    const link = { from: read.link.from.did, id: read.link.id, exp: read.link.exp, label: read.link.label ?? null }
    return { label, nonce: b64uOf(n32), rkid: own.keyAgreement, id: read.link.id, did, link, flow: R.snapshot(), send: r.send, relays, name, channel }
  },
  apply (state, prepared, input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    if (nonceStale(state, input?.carrier, p.nonce)) return no('carrier-nonce-invalid')
    if (state.register.labels.includes(p.label)) throw new Error('sharedconnect.propose: the label is not fresh')
    if (Object.hasOwn(state.sharedConnect.enactments, p.id)) return no('enactment-closed', state.sharedConnect.enactments[p.id].role === 'responder' ? 'this link was already answered' : 'this is the handle of an own link')
    const e: SharedConnectEnactment = {
      id: p.id, role: 'responder', label: p.label, did: p.did, relays: p.relays.map((r) => ({ kind: r.kind, address: r.address, ...(r.multiaddrs ? { multiaddrs: [...r.multiaddrs] } : {}) })),
      link: p.link, channel: p.channel, openedAt: when, closedAt: null, status: 'open', flow: p.flow as unknown as Record<string, Json>, contactId: null, theirPair: null, name: p.name,
    }
    return {
      state: {
        ...state,
        register: carrierOf(withPairNonce(state.register, p.label, p.nonce), p.label, input?.carrier),
        addresses: { ...state.addresses, keys: { ...state.addresses.keys, [p.rkid]: { label: p.label, lastShown: when } } },
        sharedConnect: { enactments: { ...state.sharedConnect.enactments, [p.id]: e } },
      },
      events: [{ type: 'sharedconnect.proposed', id: p.id, did: p.did }, { type: 'sharedconnect.send', id: p.id, to: p.link.from, docs: p.send as JsonObject[] }],
    }
  },
}

// ── receive ────────────────────────────────────────────────────────────

const receiveDef: CommandDef<ReceiveInput, Refusal | Step> = {
  human: false,
  async prepare (ctx, input) {
    const doc = input?.doc as { ceremony?: { enactment?: unknown } } | undefined
    const id = doc?.ceremony?.enactment
    if (typeof id !== 'string') return no('enactment-unknown')
    const e = ctx.snapshot.sharedConnect.enactments[id]
    if (!e) return no('enactment-unknown')
    if (typeof input?.sender !== 'string') return no('enactment-unknown', 'sender')
    const party = await partyOf(ctx, e); if (!party) return no('keys-missing')
    const machine = machineOf(ctx, party, e)
    const r = await machine.receive(input.doc, input.sender, ctx.when)
    return { id, before: jcs(e.flow), after: machine.snapshot(), r }
  },
  apply (state, prepared, _input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    return applyStep(state, p, when)
  },
}

// ── the local name of another app's party ─────────────────────────────

/** `name: null` clears the local name */
export interface RenameInput { id: string, name: string | null }

/** The person names the counterpart of a complete enactment that opened no contact (another app's party, whose
 *  credentials stay in the enactment), or clears that name: local state only, nothing is sent. An enactment with a
 *  contact is renamed through the contact (`trust.rename`); one that did not complete has no party to name. */
const renameDef: CommandDef<RenameInput, null> = {
  human: true,
  apply (state, _p, input) {
    if (typeof input?.id !== 'string' || (input.name !== null && typeof input.name !== 'string')) throw new TypeError('sharedconnect.rename needs {id, name: string | null}')
    const e = state.sharedConnect.enactments[input.id]
    if (!e) return no('enactment-unknown')
    if (e.contactId !== null) return no('has-contact')
    if (e.status !== 'complete') return no('not-complete')
    let name: string | undefined
    if (input.name !== null) {
      const n = petnameOf(input.name)
      if (n === null) return no('bad-name')
      name = n
    }
    if (name === e.petname) return { state: state as HolderState }
    const { petname: _old, ...rest } = e
    const next: SharedConnectEnactment = name === undefined ? rest as SharedConnectEnactment : { ...rest, petname: name }
    return { state: { ...state, sharedConnect: { enactments: { ...state.sharedConnect.enactments, [e.id]: next } } }, events: [{ type: 'sharedconnect.renamed', id: e.id }] }
  },
}

// ── the offline path: the back-code ────────────────────────────────────

const acceptTaken = (e: SharedConnectEnactment): boolean => { const a = (e.flow as unknown as ResponderSnapshot).accept; return a !== null && a !== undefined }
type BackPrep = Refusal | { id: string, before: string, after: ResponderSnapshot, code: string }

const backDef: CommandDef<BackInput, BackPrep> = {
  human: true,
  async prepare (ctx, input) {
    const e = typeof input?.id === 'string' ? ctx.snapshot.sharedConnect.enactments[input.id] : undefined
    if (!e || e.role !== 'responder') return no('enactment-unknown')
    if (e.status !== 'open') return no('enactment-closed')
    // the inviter's acceptance is taken: the proposal is decided, the code is no longer needed, and the contact
    // comes from the inviter's card in its issue step. Not shown, nor shown again
    if (acceptTaken(e)) return no('not-pending')
    const party = await partyOf(ctx, e); if (!party) return no('keys-missing')
    const machine = machineOf(ctx, party, e) as Responder
    // only a code this side's camera read counts as shown in person; and only a link with the inviter's card
    // lets this side open without a carrier
    if (e.channel !== 'scan') return no('not-met')
    // the smaller code was scanned, the full one of the same invitation now: its card, verified by the reader
    if (!machine.codeCard && typeof input.link === 'string') {
      const read = await sc.readSharedConnectLink(input.link, Math.floor(ctx.when / 1000))
      if (read.ok) await machine.takeCard(read.link)
    }
    if (!machine.codeCard) return no('no-card')
    // the inviter takes the proposal only while its link lives (`expired-link` after): a code shown later
    // would open a contact here that the other side can no longer get
    if (Math.floor(ctx.when / 1000) >= e.link.exp) return no('enactment-closed', 'expired')
    // a code too long to show as one QR code is not shown and opens nothing (the proposal's name is signed
    // into it; the enactment stays open and completes by a carrier as it would have). Only that is the
    // refusal: a signer that fails is the key provider's failure and is thrown as every act throws it
    let code: string | null
    try { code = await machine.back(linkOrigin(input.origin)) } catch (e) { if (e instanceof sc.BackCodeTooLong) return no('code-too-long'); throw e }
    if (code === null) return no('no-card')
    return { id: e.id, before: jcs(e.flow), after: machine.snapshot(), code }
  },
  apply (state, prepared, _input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    const e = state.sharedConnect.enactments[p.id]
    if (!e) return no('enactment-unknown')
    // the acceptance may have committed after the preparation: named as such, before the generic `concurrent`
    if (acceptTaken(e)) return no('not-pending')
    if (jcs(e.flow) !== p.before) return no('concurrent')
    if (e.status !== 'open') return no('enactment-closed')
    const card = p.after.codeCard as { anchor: string, keyAgreement: string }
    let s: HolderState = state as HolderState
    let contactId = e.contactId
    const events: EventDraft[] = []
    let duties: Applied['duties'] = []
    if (contactId === null) {
      const opened = openFor(s, e, card.anchor, card.keyAgreement, when)
      if (opened) { s = opened.state; contactId = opened.contactId; events.push(...(opened.events ?? [])); duties = opened.duties ?? [] }
    }
    events.push({ type: 'sharedconnect.shown', id: e.id, link: p.code, did: e.did })
    const next: SharedConnectEnactment = { ...e, flow: p.after as unknown as Record<string, Json>, contactId, theirPair: e.theirPair ?? card.anchor }
    return { state: { ...s, sharedConnect: { enactments: { ...s.sharedConnect.enactments, [e.id]: next } } }, events, duties }
  },
}

const readBackDef: CommandDef<ReadBackInput, Refusal | Step> = {
  human: false,
  async prepare (ctx, input) {
    const e = typeof input?.id === 'string' ? ctx.snapshot.sharedConnect.enactments[input.id] : undefined
    if (!e || e.role !== 'inviter') return no('enactment-unknown')
    if (typeof input.code !== 'string') return no('link-invalid')
    const party = await partyOf(ctx, e); if (!party) return no('keys-missing')
    const machine = machineOf(ctx, party, e) as Inviter
    const r = await machine.receiveBack(input.code, ctx.when)
    return { id: e.id, before: jcs(e.flow), after: machine.snapshot(), r }
  },
  apply (state, prepared, _input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    return applyStep(state, p, when)
  },
}

// ── the inviter's decision ─────────────────────────────────────────────

const confirmDecision: DecisionDef<Refusal | Step> = {
  async prepare (ctx, prompt, choice) {
    const id = prompt.id.slice('sharedconnect:'.length)
    const e = ctx.snapshot.sharedConnect.enactments[id]
    if (!e || e.role !== 'inviter') return no('enactment-unknown')
    const flow = e.flow as unknown as InviterSnapshot
    if (!flow.propose || flow.accept || flow.decline || flow.failed) return no('not-pending')
    const party = await partyOf(ctx, e); if (!party) return no('keys-missing')
    const machine = machineOf(ctx, party, e) as Inviter
    const r = choice === 'accept' ? await machine.accept(ctx.when, e.channel as Channel) : await machine.decline(ctx.when)
    return { id, before: jcs(e.flow), after: machine.snapshot(), r }
  },
  apply (state, _prompt, _choice, when, prepared) {
    const p = prepared.value
    if (isRefusal(p)) return p
    return applyStep(state, p, when)
  },
}

// ── retention and keys ─────────────────────────────────────────────────

/** when a not complete enactment leaves the state; `null` for a complete one (it stays) and for an open one before any decision */
const leavesAt = (e: SharedConnectEnactment): Millis | null =>
  // an enactment that opened a relationship stays whatever its end: the contact's `met` is read from its
  // channel, and the counterpart's delivery hints from the card of its issue step once that came
  e.contactId !== null ? null : e.status === 'open' ? (e.link.exp + sc.CLOCK_TOLERANCE_S) * 1000 + RETENTION
    : e.status === 'complete' ? null
      : e.closedAt === null ? null : e.closedAt + RETENTION

function retain (state: Readonly<HolderState>, when: Millis, room?: Room): HolderState {
  // complete enactments stay (see RETENTION); declined and failed ones leave RETENTION after they closed,
  // never answered ones RETENTION after the link expired (their prompt, if any, expires with them)
  const enactments = leaving(state.sharedConnect.enactments, ['sharedConnect', 'enactments'], 'enactment', (e) => { const d = leavesAt(e); return d !== null && when >= d }, room)
  return enactments === state.sharedConnect.enactments ? state as HolderState : { ...state, sharedConnect: { enactments } }
}

export function sharedConnectModule (): HolderModule {
  return Object.freeze({
    name: 'shared-connect',
    commands: Object.freeze({ [SC_COMMANDS.show]: showDef, [SC_COMMANDS.propose]: proposeDef, [SC_COMMANDS.receive]: receiveDef, [SC_COMMANDS.back]: backDef, [SC_COMMANDS.readBack]: readBackDef, [SC_COMMANDS.rename]: renameDef }),
    decisions: Object.freeze({ [SC_PROMPT]: confirmDecision }),
    keepKeys: (state: Readonly<HolderState>) => Object.entries(state.addresses.keys).filter(([, k]) => Object.values(state.sharedConnect.enactments).some((e) => e.label === k.label)).map(([rkid]) => rkid),
    retain,
    deadlines: (state: Readonly<HolderState>) => Object.values(state.sharedConnect.enactments).map(leavesAt).filter((d): d is Millis => d !== null),
  })
}

// ── view ───────────────────────────────────────────────────────────────

export interface SharedConnectView {
  id: string
  role: 'inviter' | 'responder'
  status: SharedConnectEnactment['status']
  link: SharedConnectEnactment['link']
  did: string
  /** the nonce this side's messaging identity (`did`) derives from, base64url (16 bytes once decoded): the
   *  inviter's handle (`id`), the responder's own challenge (not `id`, which is the inviter's handle). Decoded
   *  to bytes, the argument a wire gives `KeyProvider.sharedConnectMessaging` for this enactment. Not `carrierNonce`. */
  nonce: string
  /** the acceptance happened: the inviter's person accepted the proposal / the inviter's acceptance arrived at
   *  the responder. Each side stores its own credential's issue in the same step, so `accepted` and this
   *  side's `myCredential` change together; the counterpart's credential may come later */
  accepted: boolean
  /** the responder showed its proposal back as a code (`sharedconnect.back`); false for the inviter */
  backShown: boolean
  /** the link of this enactment names at least one relay (a service entry `parsePeer` reads as a relay): the
   *  inviter's own link (`did`), the link the responder read (`link.from`, as resolved when it was read). Null
   *  where it is not known: a responder's enactment stored before the reading was kept, whose `link.from` is a
   *  did:peer:4 (a did:peer:2 is read from the link as stored) */
  relayed: boolean | null
  /** the counterpart's messaging identity once known (the propose issuer / the link's from) */
  theirDid: string | null
  theirPair: string | null
  name: string | null
  channel: SharedConnectEnactment['channel']
  /** the counterpart's channel as its credential states it; null before its credential came or where the profile names none */
  theirChannel: SharedConnectEnactment['channel'] | null
  /** both sides state a code read in one place (`scan` / `displayed`); false over a link (`link` / `sent`) on either side,
   *  and while the counterpart's credential has not come: no trust toward a contact that did not meet (A3) */
  met: boolean
  /** the open confirmation, inviter side */
  promptId: string | null
  contactId: string | null
  /** the credential the counterpart issued, held here (the relationship stores none) */
  theirCredential: JsonObject | null
  /** the credential this side issued */
  myCredential: JsonObject | null
  /** the carrier nonce the act's offer put into the register for the relationship this enactment may open
   *  (null without an offer). It stays in the register whatever the enactment's end: where no relationship
   *  came of it (declined, failed, never answered, a counterpart without a card), the app that set up a
   *  carrier for it reads here which one to take down */
  carrierNonce: string | null
  /** how the counterpart ended the enactment (`status: 'failed'`); null otherwise. The document was checked
   *  (issuer, recipient, thread, enactment, signature), its content is the counterpart's: `code` (up to 256
   *  characters) and `step` (up to 64) as it named them, `message` its free text as sent (up to 1024 code
   *  points, any characters, not filtered): an app shows it as plain text, never as markup. Kept as long as
   *  the enactment, 30 days after it closed. */
  failure: { code: string, step: string, message: string | null } | null
  /** the decline that ended the enactment (`status: 'declined'`); null otherwise. Responder: the inviter's decline,
   *  `spent` where it answered a proposal on a code already used (as an RLTP inviter marks it; a counterpart that
   *  does not mark it reads as a person's decline), `message` its free text as sent (unverified, plain text).
   *  Inviter: its own person's decline (`spent: false`). Read from the stored decline document. */
  decline: { spent: boolean, message: string | null } | null
  /** the person's own local name for the counterpart of an enactment that opened no contact (`sharedconnect.rename`) */
  petname?: string
  /** the own documents to send again after a restart */
  outbox: JsonObject[]
  openedAt: Millis
  closedAt: Millis | null
}

/** see `SharedConnectView.relayed` */
function relayedOf (e: SharedConnectEnactment): boolean | null {
  const read = e.role === 'responder' ? (e.flow as unknown as ResponderSnapshot).linkRelayed : undefined
  if (typeof read === 'boolean') return read
  const p = sc.parsePeer2(e.link.from)
  return p ? p.relays.length > 0 : null
}

export function sharedConnectView (state: Readonly<HolderState>): SharedConnectView[] {
  return Object.values(state.sharedConnect.enactments).sort((a, b) => a.openedAt - b.openedAt).map((e) => {
    const f = e.flow as unknown as Snap
    const pending = e.role === 'inviter' && f.propose && !f.accept && !f.decline && e.status === 'open'
    return {
      id: e.id, role: e.role, status: e.status, link: e.link, did: e.did,
      nonce: nonceB64Of(e),
      accepted: f.accept !== null && f.accept !== undefined,
      backShown: e.role === 'responder' && (f as ResponderSnapshot).backShown === true,
      relayed: relayedOf(e),
      theirDid: e.role === 'inviter' ? (f as InviterSnapshot).propose?.issuer ?? null : e.link.from,
      theirPair: e.theirPair, name: e.role === 'inviter' ? ((f as InviterSnapshot).propose?.payload?.reason ?? null) : e.link.label,
      channel: e.channel, theirChannel: theirChannelOf(e), met: metInEnactment(e), promptId: pending ? promptIdOf(e.id) : null, contactId: e.contactId,
      carrierNonce: canonicalCarrierNonce(state.register, idsOf(e.label).relId)?.nonce ?? null,
      failure: f.failed ? { code: f.failed.code, step: f.failed.step, message: f.failed.message } : null,
      decline: f.decline ? { spent: e.role === 'responder' && sc.isSpentDecline(f.decline), message: sc.declineMessage(f.decline) } : null,
      ...(e.petname !== undefined ? { petname: e.petname } : {}),
      theirCredential: f.issueTheirs?.payload?.vrc ?? null, myCredential: f.issueMine?.payload?.vrc ?? null, outbox: Machine.outboxOf(f) as JsonObject[], openedAt: e.openedAt, closedAt: e.closedAt,
    }
  })
}
