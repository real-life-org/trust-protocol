// membership/holder — groups on the holder (lib Stage 2, PR 7a; Membership
// Tasks 0.21 on Access 0.58, Delivery 0.85): founding, the prelude and
// the invite, the accept, admission and welcome, evidence and vouches, on
// HolderState and the engine. The pure forms and checks are the root
// module's (membership.ts).
//
// What it registers (membershipModule):
//   human acts  membership.found   a group founded under a fresh pair
//                                  label, its genesis signed (Access 3.4.1:
//                                  that context is the founder's member
//                                  anchor, its memberOp the genesis)
//               membership.invite  the prelude toward a contact (Membership
//                                  3.5); the invite follows its answer
//               membership.vouch   a vouch@2 for a held consent pair
//                                  (Access 5.3), relayed as evidence
//   decision    group-invite: accept signs and sends the accept (3.2),
//               decline closes
//   tasks       membership-invite/0.2 (proof absent), membership-accept/0.2
//               (proof required), membership-evidence/0.2 and /0.1 (proof
//               absent): channel bindings on member keys (receive.ts);
//               membership-prelude-request/0.1 and membership-prelude-
//               reply/0.1 (proof required, tuple binding; Membership 3.5),
//               and x-membership-welcome/0.1 (channel binding), this
//               library's experimental form; all signature-class: signed acks
//   keepKeys    the member keys of held groups and of groups on the way in,
//               and the tuple rkid of every prelude sent and held, and of an
//               answered one while its answer may still travel
//   retain      declined and expired invitations leave `joining`; a
//               binding once its relationship ended and no open or accepted
//               invitation rests on it (RLTP-MT-3945)
//
// Implementation choices and deviations:
//   - the prelude (Membership 3.5) travels over the relationship tuple as
//     its two registered types; the invitee's holder answers on its own
//     (3960), registering its member label and key first (Identity 6.1),
//     with a displayed member card (2.6) whose key the invite is sealed
//     to. An answer is taken only on a thread whose request this holder
//     sent and still holds, on its tuple (3965)
//   - the welcome: Membership 3.3 carries it in access-operation/0.1 with
//     a member.add envelope and a sealed rltp-welcome/0.1 (Section 4),
//     Access's materialization deciding. Here the admitting member writes
//     the member.add envelope into its own log (admission, below) and sends
//     in place of access-operation/0.1 x-membership-welcome/0.1, signed
//     under its member anchor: the group's name, DID, genesis, rules and the
//     roster it holds, and the accept's document digest. A member's memberOp
//     is the operation id the materialization of the log gives it
//     (replica.ts); the founder's is the genesis's
//   - the admission without a human act at the admitting member: the
//     invitation stands as the inviter's act of admission (RLTP-MT-3282),
//     so the accept (n = 1) or the evidence that completes the vouches
//     admits in the same commit — before invite.validUntil +
//     membership-skew + the longest give-up horizon by the inviter's
//     clock; later the consent stays as evidence (an admission prompt is
//     not built)
//   - founding: the genesis admits under the rule of one (vouchThreshold
//     "1"); a stricter rule needs policy.change, which is not built, so
//     found refuses another (threshold-unsupported). A member's own vouch
//     for its own invitee never counts beside its admission and is refused
//     (own-admission)
//   - the prelude is bound both ways: the request names the inviter's
//     member anchor and the answering holder keeps the binding under
//     (genesis digest, inviter) with the arrival tuple (3925), so an invite
//     surfaces as the contact that asked as that inviter; the inviter files its request by thread
//     (group, contact, own rkid) and takes an answer only for exactly that
//     group on exactly that thread and tuple
//   - invitations are kept per thread: a new invite opens its own thread
//     beside earlier ones, so an accept signed in time on an earlier thread
//     still answers it; an accept answers exactly the invitation of its
//     thread, and an admission answers every invitation to its subject
//   - the lock keys of 3950–3957 and 3980: the engine serializes every
//     operation of a holder and commits by CAS over the whole state
//     (receive.ts), a superset of every key the rules name
//   - bounded state (tick): an issued invitation leaves past validUntil +
//     membership-skew + the longest give-up horizon (P90D, RLTP-MT-3090),
//     as does evidence (an accept signed in time may arrive that late), or
//     once its subject is on the roster; an outgoing prelude past an
//     invite's life and the horizon (its answer may travel that long); an
//     answered prelude's binding once its relationship ended and no open
//     or accepted invitation rests on it (3945); an accepted or joined invitation past
//     validUntil + skew + two horizons — the accept's delivery and the
//     welcome's — so the welcome finds the accepted state and the member
//     key (kept while an invitation is open or accepted); no document
//     withdraws an invitation earlier (Membership Open Issue MO-8). A member key leaving keepKeys leaves `addresses`
//     without a tombstone (an identity context, engine.ts tick), so a later
//     invitation to the same group derives and uses the same key again
//   - the prelude request proves its claimed inviter: a binding signed
//     under the inviter's member key over (anchor, group, thread, and both
//     pair anchors of the channel it travels on, checked against the
//     document's issuer and recipient as stage 8 authenticated them), so
//     no other contact can replay it on its own channel (3905, 3910); the
//     answering holder keeps one binding per relationship (3930, 3935):
//     a request from another relationship is refused while the bound one
//     is current, whichever entries they feed. Residue: the binding links the inviter's member
//     anchor to its pair channel transferably (the invite names that
//     anchor before consent anyway)
//   - the admission policy: the group rule vouchThreshold n is this
//     library's: n distinct members stand behind an admission, the
//     admitting member counted as one of them, the others by vouch@2
//     credentials whose issuer is on its roster. n = 1 admits on the accept.
//     It is not the `vouch` rule of Access 4.2, which counts presented
//     vouches and requires the subject's own signature over the envelope
//     (RLTP-ACC-4220); the genesis states no explicit rule, so member.add
//     falls to the default any-member (Access 4.1, access/genesis.ts). Only the inviter (the
//     holder that recorded the accept) admits; with n > 1 it relays the
//     consent pair as membership-evidence/0.2 to the other members on its
//     roster (candidacy false still permits this silent relay, 3250), and
//     a member's vouch travels back to it as evidence with its vouch
//   - membership-evidence: Membership registers /0.2 and keeps /0.1
//     receivable (3815), as the registry of Delivery 0.85 §4.4 lists them:
//     both are registered here, /0.2 is the one issued. Evidence for a
//     group this holder holds no state for is refused validation-failed
//     without a rule reference, where 3750 disposes it incomplete(missing:
//     group-state), a pending disposition this engine does not have; a
//     relayer that is not on the roster of a group in phase `member` is
//     refused validation-failed without a rule reference (the text names
//     no rule for it; its key is unknown, so the document cannot be
//     acknowledged)
//   - the accept's candidacy is false (the decision carries only accept
//     or decline); surfacing a candidacy (3765) is not built
//   - the in-library Access (localAccess): where createHolder gets no
//     Access port, every preparation sees one over its own snapshot's
//     `groups`, so a group star opens between members whose rosters the
//     holder holds: isMember by the roster, resolve(oid) by the roster
//     entry whose op it is (its member anchor and card key)
//   - a member group is listed in the group star (5420: listed unless
//     switched off)
import { b64uOf, fromB64u, iso, sameDigest, toU } from '../core.js'
import { ADD_OP, emptyLog, genesisDigestOf, genesisUnsigned, openLog, signGenesis } from '../access/index.js'
import type { Envelope } from '../access/index.js'
import { EXCHANGE_TASKS, SYNC_TYPE, advance, authored, committed, exchangeDeadlines, factsOf, genesisEnvelope, isStep, leaveDef, replicaOf, retainExchange, storedLog, syncDef } from './replica.js'
import type { Step } from './replica.js'
import type { Json, JsonObject } from '../core.js'
import { anchorOfEd, diSignWith, diVerify, digestBytes, digestDoc } from '../crypto.js'
import { seal } from '../delivery.js'
import { cardBody } from '../encounter.js'
import {
  ACCEPT_TYPE, EVIDENCE_TYPE, EVIDENCE_TYPE_01, INVITE_TYPE, MEMBERSHIP_SKEW, PRELUDE_REPLY_TYPE, PRELUDE_REQUEST_TYPE, acceptProblem, enclosedCardOk, evidenceProblem,
  inviteCredentialBody, inviteProblem, inviterBindingBody, memberLabelOf, membershipSchemaOk, preludeRequestProblem, vouchCredentialBody, vouchProblem, withinBudget,
} from '../membership.js'
import { withLabel, withPairNonce } from '../identity-state.js'
import { communityLabel } from '../identity.js'
import { ED_PKCS8 } from '../keys-seed.js'
import { tupleByRkid } from '../receive.js'
import type { Channel, TaskRefusal } from '../receive.js'
import { arrival, channelTo, draft, isRefusal, no, refuse, rkidOf, sealed, signDoc, signer } from './shared.js'
import type { Doc, Sealed } from './shared.js'
import type { Applied, CommandDef, DecisionDef, HolderModule, PrepareCtx, Refusal, TaskHandler } from '../engine.js'
import { expiry, goes, leaving } from '../tick-room.js'
import type { Room } from '../resume-room.js'
import type { Access, GroupAccess, Recipient } from '../ports.js'
import type { Evidence, Group, HolderState, Joining, Millis, OpenInvitation, Prompt, ReceivedInvite, RosterEntry } from '../state.js'
import { INVITE_RATE, blockedRel, rateCount, relOfRkid, withRate } from '../message/holder.js'
import { liveRel } from '../trust/state.js'
import { TASK_NAMESPACE as TT } from '../task-uri.js'

/** This library's experimental form of the welcome (receive.ts SIGNATURE_CLASS). */
export const WELCOME_TYPE = TT + 'x-membership-welcome/0.1'
export { INVITE_TYPE, ACCEPT_TYPE, EVIDENCE_TYPE, PRELUDE_REQUEST_TYPE, PRELUDE_REPLY_TYPE }

/** How long an invite is answerable (validUntil − validFrom), as the probe had it. */
export const INVITE_LIFE = 24 * 3_600_000
/** The longest give-up horizon (Delivery [P1D, P90D]): what late answers may still need (RLTP-MT-3090). */
const HORIZON_MAX = 90 * 86_400_000

export const MEMBERSHIP_COMMANDS = Object.freeze({
  found: 'membership.found',
  foundPersonal: 'membership.foundPersonal',
  invite: 'membership.invite',
  vouch: 'membership.vouch',
  leave: 'membership.leave',
  sync: 'membership.sync',
})

export interface FoundInput { name: string, vouchThreshold?: string, listed?: boolean }
export interface FoundPersonalInput { name: string }
export interface InviteInput { groupId: string, contactId: string }
export interface VouchInput { groupId: string, member: string, provenance?: 'met' | 'introduced' }

/** A displayed member card (Membership 2.6): no challenge, no sentTo/boundTo/hints. */
async function memberCard (ctx: PrepareCtx, label: string, name: string | undefined, at: string): Promise<Json> {
  const me = await ctx.keys.anchorOf(label)
  const body = cardBody(me, name !== undefined ? { name } : {})
  return await signDoc(ctx, label, me.anchor, body as unknown as Record<string, Json>, at) as unknown as Json
}

const ownName = (state: Readonly<HolderState>): string | undefined => {
  const n = (state.profile.body as { name?: unknown } | null)?.name
  return typeof n === 'string' && n.length ? [...n].slice(0, 200).join('') : undefined
}

const groupOfLabel = (state: Readonly<HolderState>, label: string | undefined): Group | undefined =>
  label === undefined ? undefined : Object.values(state.groups).find((g) => g.memberLabel === label)

/** RLTP-MT-3282: the inviter admits on its own invitation without a
 *  further human act only before invite.validUntil + membership-skew +
 *  the longest give-up horizon, by its own clock; later, the admission
 *  would wait for a human act, which this library does not offer — the
 *  consent stays as evidence until its retention lets it go. */
const admissionOpen = (invite: Json, when: Millis): boolean => when < untilOf(invite) + MEMBERSHIP_SKEW + HORIZON_MAX

/** The policy (see the header): admitted when vouchThreshold distinct
 *  members stand behind it, the admitting member one of them. */
function policyMet (g: Readonly<Group>, ev: Readonly<Evidence>): boolean {
  const backers = new Set<string>([g.memberAnchor ?? ''])
  for (const v of ev.vouches as Doc[]) if (Object.hasOwn(g.roster, v.issuer)) backers.add(v.issuer)
  return BigInt(backers.size) >= BigInt(g.rules.vouchThreshold)
}

// ── the in-library Access over the holder's own groups ─────────────────

const groupAccess = (g: Readonly<Group>): GroupAccess => Object.freeze({
  group: g.id,
  isMember: (a: string) => Object.hasOwn(g.roster, a),
  resolve: (oid: string) => {
    const e = Object.values(g.roster).find((x) => x.op === oid)
    return e ? { subject: e.anchor, keyAgreement: e.keyAgreement } : null
  },
})

/** An Access over one snapshot's `groups` (note §3 Access; the header). */
export function localAccess (state: Readonly<HolderState>): Access {
  return Object.freeze({
    memberships: async () => Object.values(state.groups).filter((g) => g.phase === 'member').map(groupAccess),
    membership: async (id: string) => (Object.hasOwn(state.groups, id) && state.groups[id].phase === 'member' ? groupAccess(state.groups[id]) : null),
  })
}

// ── founding (Access 3.4.1) ────────────────────────────────────────────

interface FoundPrep { label: string, nonce: string, rkid: string, anchor: string, did: string, genesis: Envelope, genesisDigest: string, keyAgreement: string, name?: string }

/** The founding: a genesis under linear/0.1 (access/genesis.ts), signed by
 *  the group DID's key and by the founder, a fresh pair context (3275).
 *  The group key signs once and is not kept (3060); the epoch-0 content
 *  key the genesis commits to (9710) is the key provider's derivation for
 *  the group DID: never stored, derived again when the key port needs it. The group's name is local and travels in the
 *  welcome; the genesis does not carry it. */
const foundDef: CommandDef<FoundInput, FoundPrep> = {
  human: true,
  async prepare (ctx, input) {
    if (typeof input?.name !== 'string' || !input.name.length) throw new TypeError('membership.found needs {name}')
    const S = ctx.crypto.subtle
    const n = ctx.entropy.bytes('founding.nonce', 32)
    const label = 'pair/' + await digestBytes(n, S)
    const me = await ctx.keys.anchorOf(label)
    // the group address: a probe mint until Identity names the group key's origin
    const k = await S.importKey('pkcs8', Uint8Array.from([...ED_PKCS8, ...ctx.entropy.bytes('group.seed', 32)]), { name: 'Ed25519' }, true, ['sign'])
    const did = anchorOfEd(fromB64u((await S.exportKey('jwk', k)).x!))
    const contentKey = await ctx.keys.contentKey(did)
    const name = ownName(ctx.snapshot)
    const card = await memberCard(ctx, label, name, iso(ctx.when))
    const unsigned = await genesisUnsigned({ group: did, founder: me.anchor, card, serviceIdentity: await ctx.keys.serviceIdentity(did), contentKey }, S)
    const genesis = await signGenesis(unsigned, { signer: did, sign: async (b) => new Uint8Array(await S.sign({ name: 'Ed25519' }, k, b as BufferSource)) }, { signer: me.anchor, sign: signer(ctx, label) }, S)
    return { label, nonce: b64uOf(n), rkid: me.keyAgreement, anchor: me.anchor, did, genesis, genesisDigest: await genesisDigestOf(genesis, S), keyAgreement: me.keyAgreement, ...(name !== undefined ? { name } : {}) }
  },
  apply (state, prepared, input, when) {
    const p = prepared.value
    if (state.register.labels.includes(p.label)) throw new Error('membership.found: the founding label is not fresh')
    if (Object.hasOwn(state.groups, p.genesisDigest)) throw new Error('membership.found: the genesis exists')
    const threshold = input.vouchThreshold ?? '1'
    if (!/^[1-9][0-9]?$/.test(threshold)) throw new TypeError('membership.found: vouchThreshold is a positive decimal')
    if (threshold !== '1') return no('threshold-unsupported')
    const group: Group = {
      id: p.genesisDigest, name: input.name, did: p.did, phase: 'member', log: storedLog({ log: emptyLog(p.genesisDigest, p.genesis), repairs: {} }),
      memberLabel: p.label, rules: { vouchThreshold: threshold },
      listed: input.listed ?? true, memberAnchor: p.anchor, memberOp: p.genesis.id,
      roster: { [p.anchor]: { anchor: p.anchor, op: p.genesis.id, keyAgreement: p.keyAgreement, ...(p.name !== undefined ? { name: p.name } : {}), addedAt: when } },
      invitations: {}, evidence: {}, preludes: {}, syncs: {},
    }
    return {
      state: {
        ...state,
        register: withPairNonce(state.register, p.label, p.nonce),
        addresses: { ...state.addresses, keys: { ...state.addresses.keys, [p.rkid]: { label: p.label, lastShown: when } } },
        groups: { ...state.groups, [group.id]: group },
      },
      events: [{ type: 'group.founded', groupId: group.id }],
    }
  },
}

// ── the personal community (Identity §2, §5.4, §9.3) ───────────────────

/** The founding of the holder's personal community: an ordinary group
 *  under a fresh pair anchor (Access 3.4.1, the founding above), whose
 *  genesis digest D names the community anchor group/<D> at generation 1
 *  (Identity §5.4). The label is registered with the founding, before any
 *  key derived from it is presented; register.community takes D at head
 *  1, which the Trust act (2770) and the rotation (Identity §5.4) build on.
 *  The group is the holder's own: unlisted, so it stands in no group star
 *  (5420: nobody can match a group of one), out of the groups view, and
 *  no invitation leads into it (inviteDef). Founded once (already-founded). */
const foundPersonalDef: CommandDef<FoundPersonalInput, FoundPrep> = {
  human: true,
  prepare: (ctx, input) => foundDef.prepare!(ctx, { name: input?.name as string }),
  apply (state, prepared, input, when) {
    if (state.register.community !== null) return no('already-founded')
    const r = foundDef.apply(state, prepared, { name: input.name, listed: false }, when)
    if (!('state' in r)) return r
    const genesis = prepared.value.genesisDigest
    return {
      ...r,
      state: { ...r.state, register: { ...withLabel(r.state.register, communityLabel(genesis, 1)), community: { genesis, head: '1' } } },
    }
  },
}

/** Whether `groupId` is the holder's personal community. */
export const isPersonalCommunity = (state: Readonly<HolderState>, groupId: string): boolean => state.register.community?.genesis === groupId

// ── the prelude (Membership 1.2) ───────────────────────────────────────

const inviteDef: CommandDef<InviteInput, Refusal | Sealed> = {
  human: true,
  async prepare (ctx, input) {
    const g = ctx.snapshot.groups[input?.groupId]
    if (!g || g.memberAnchor === undefined || !g.log) return no('unknown-group')
    if (isPersonalCommunity(ctx.snapshot, g.id)) return no('personal-community')
    // the gate: only a member by its own log authors (S1-6)
    if (g.phase !== 'member') return no('not-yet-canonical')
    const ch = channelTo(ctx.snapshot, input.contactId)
    if (!ch) return no('no-own-channel')
    // no invitation toward a blocked relationship (Message Tasks 6410)
    if (blockedRel(ctx.snapshot, ch.rel.id)) return no('blocked', 'RLTP-MSG-6410')
    const own = await ctx.keys.anchorOf(ch.tuple.ownPairLabel)
    const at = iso(ctx.when)
    const body = {
      id: ctx.entropy.id('doc.id'), type: PRELUDE_REQUEST_TYPE, issuer: own.anchor, recipient: ch.tuple.counterpartAnchor,
      threadId: ctx.entropy.id('thread.id'), issuedAt: at, payload: { genesisDigest: g.id, group: g.did ?? '', name: g.name, inviter: g.memberAnchor, binding: {} as Doc },
    }
    // the inviter binding (RLTP-MT-3905): signed under the member anchor
    // over (inviter, genesis digest, thread, from, to)
    body.payload.binding = await signDoc(ctx, g.memberLabel, g.memberAnchor,
      inviterBindingBody({ inviter: g.memberAnchor, genesisDigest: g.id, threadId: body.threadId, from: own.anchor, to: ch.tuple.counterpartAnchor }), at)
    const doc = await signDoc(ctx, ch.tuple.ownPairLabel, own.anchor, body, at)
    return sealed(ctx, doc, { contactId: ch.contact.id, rkid: ch.tuple.rkid, keyAgreement: ch.tuple.counterpartKeyAgreement })
  },
  apply (state, prepared, input, when) {
    const p = prepared.value
    if (isRefusal(p)) return p
    const g = state.groups[input.groupId]
    const preludes = { ...g.preludes, [p.threadId]: { contactId: p.recipient.contactId, rkid: p.recipient.rkid, at: when } }
    return { state: { ...state, groups: { ...state.groups, [g.id]: { ...g, preludes } } }, outbound: [draft(p)] }
  },
}

interface PreludeRequestPayload { genesisDigest: string, group: string, name: string, inviter: string, binding: Doc }

/** An answered prelude's key: the group and the inviter that asked. */
const preludeKey = (group: string, inviter: string): string => `${group} ${inviter}`

const preludeRequestTask: TaskHandler<PreludeRequestPayload, { reply: Sealed, label: string, rkid: string }> = {
  proof: 'required',
  // stage 7: the payload schema (RLTP-MT-3905)
  decode (p) {
    if (!membershipSchemaOk('payload-membership-prelude-request.schema.json', p)) return refuse('malformed', 'RLTP-MT-3905')
    return memberLabelOf((p as PreludeRequestPayload).genesisDigest) === null ? refuse('validation-failed') : p as PreludeRequestPayload
  },
  async prepare (ctx, doc, arr) {
    // the document proof under its issuer, the binding's fields (genesis
    // digests by their decoded bytes) and its proof under the inviter
    // (RLTP-MT-3905, 3910); the issuer and recipient are the arrival
    // tuple's pair anchors by the core's tuple binding (receive.ts)
    const bad = await preludeRequestProblem(doc, ctx.crypto.subtle)
    if (bad) return refuse('validation-failed', bad === 'documentProof' ? 'RLTP-MT-3900' : 'RLTP-MT-3905')
    const a = arrival(ctx.snapshot, arr.rkid)!
    const label = memberLabelOf(doc.payload.genesisDigest)!
    const member = await ctx.keys.anchorOf(label)
    const at = iso(ctx.when)
    const card = await memberCard(ctx, label, ownName(ctx.snapshot), at)
    const own = await ctx.keys.anchorOf(a.label)
    const body = {
      id: ctx.entropy.id('doc.id'), type: PRELUDE_REPLY_TYPE, issuer: own.anchor, recipient: doc.issuer, threadId: doc.threadId, issuedAt: at,
      payload: { genesisDigest: doc.payload.genesisDigest, card },
    }
    const reply = await sealed(ctx, await signDoc(ctx, a.label, own.anchor, body, at), { contactId: a.contactId, rkid: arr.rkid, keyAgreement: a.tuple.counterpartKeyAgreement })
    return { reply, label, rkid: member.keyAgreement }
  },
  apply (state, prepared, doc, arr) {
    const p = prepared.value
    const a = arrival(state, arr.rkid)!
    // the binding per relationship (RLTP-MT-3925–3935): a request under a
    // held key from a tuple of the bound tuple's relationship replaces the
    // tuple (3930); from another relationship it is refused while the bound
    // one is current, whatever entry either feeds (3935), and replaces the
    // binding once that one has ended. The relationships are read through
    // the tuples now (3940): a merge, a split or a chaining moves them
    const bound = state.joining.preludes[preludeKey(toU(doc.payload.genesisDigest)!, doc.payload.inviter)]
    const was = bound ? tupleByRkid(state, bound.rkid) : null
    const here = tupleByRkid(state, arr.rkid)!
    if (was && liveRel(was.rel) && was.rel.id !== here.rel.id) return refuse('validation-failed', 'RLTP-MT-3935')
    const keys = Object.hasOwn(state.addresses.keys, p.rkid) ? state.addresses.keys : { ...state.addresses.keys, [p.rkid]: { label: p.label, lastShown: arr.when } }
    return {
      state: {
        ...state,
        // the member label in the register before its anchor is shown (Identity 6.1)
        register: withLabel(state.register, p.label),
        addresses: { ...state.addresses, keys },
        joining: { ...state.joining, preludes: { ...state.joining.preludes, [preludeKey(toU(doc.payload.genesisDigest)!, doc.payload.inviter)]: { group: toU(doc.payload.genesisDigest)!, inviter: doc.payload.inviter, contactId: a.contactId, rkid: arr.rkid, memberLabel: p.label, at: arr.when } } },
      },
      outbound: [draft(p.reply)],
    }
  },
}

interface PreludeReplyPayload { genesisDigest: string, card: Doc }

const preludeReplyTask: TaskHandler<PreludeReplyPayload, Sealed & { invitee: string, credDigest: string, invite: Doc, validUntil: Millis }> = {
  proof: 'required',
  // stage 7: the payload schema (RLTP-MT-3960)
  decode (p) {
    return membershipSchemaOk('payload-membership-prelude-reply.schema.json', p) ? p as PreludeReplyPayload : refuse('malformed', 'RLTP-MT-3960')
  },
  async prepare (ctx, doc, arr) {
    const s = ctx.snapshot
    if (!(await diVerify(doc, doc.issuer, ctx.crypto.subtle))) return refuse('validation-failed', 'RLTP-MT-3960')
    // the answer to exactly the prelude this holder sent and still holds:
    // its group (genesis digests by their decoded bytes), thread and tuple (3965)
    const g = s.groups[toU(doc.payload.genesisDigest) ?? '']
    const asked = g?.preludes[doc.threadId]
    if (!g || g.memberAnchor === undefined || g.phase !== 'member' || !asked || asked.rkid !== arr.rkid) return refuse('validation-failed', 'RLTP-MT-3965')
    const card = doc.payload.card
    if (!(await enclosedCardOk(card, card.anchor, ctx.crypto.subtle))) return refuse('validation-failed', 'RLTP-MT-3960')
    const a = arrival(s, arr.rkid)!
    const S = ctx.crypto.subtle
    const at = iso(ctx.when)
    const until = ctx.when + INVITE_LIFE
    const threadId = ctx.entropy.id('thread.id')
    const inviterCard = await memberCard(ctx, g.memberLabel, ownName(s), at)
    const cred = inviteCredentialBody({
      issuer: g.memberAnchor, invitee: card.anchor, group: g.did ?? '', genesisDigest: g.id, card: inviterCard, name: g.name,
      validFrom: at, validUntil: iso(until), taskContext: threadId,
    })
    const invite = await signDoc(ctx, g.memberLabel, g.memberAnchor, cred, at)
    const inviteDoc = { id: ctx.entropy.id('doc.id'), type: INVITE_TYPE, issuer: g.memberAnchor, recipient: card.anchor, threadId, issuedAt: at, payload: { invite } }
    // its own payload schema (no rule of the text names the sender's check), then the size
    if (!membershipSchemaOk('payload-membership-invite.schema.json', inviteDoc.payload)) return refuse('validation-failed')
    if (!withinBudget(inviteDoc)) return refuse('validation-failed', 'RLTP-MT-2210')
    const out = await sealed(ctx, inviteDoc, { contactId: a.contactId, rkid: rkidOf(s, g.memberLabel) ?? '', keyAgreement: card.keyAgreement, anchor: card.anchor, via: arr.rkid })
    return { ...out, invitee: card.anchor, credDigest: await digestDoc(invite, S), invite: inviteDoc, validUntil: until }
  },
  apply (state, prepared, doc, arr) {
    const p = prepared.value
    const g = state.groups[toU(doc.payload.genesisDigest)!]
    const preludes = { ...g.preludes }
    delete preludes[doc.threadId]
    // under a block of the relationship the reply arrives on: the waiting
    // prelude closes, acknowledged, and no invitation is issued or sent —
    // one transaction with the block check (RLTP-MT-3975, 3980)
    const rel = relOfRkid(state, arr.rkid)
    if (rel !== null && blockedRel(state, rel)) return { state: { ...state, groups: { ...state.groups, [g.id]: { ...g, preludes } } } }
    // a member is not invited again; every invitation is its own thread,
    // kept beside earlier ones (an accept signed in time may still travel)
    if (Object.hasOwn(g.roster, p.invitee)) return { state: { ...state, groups: { ...state.groups, [g.id]: { ...g, preludes } } } }
    if (!p.recipient.rkid) throw new Error(`membership: no address key for ${g.memberLabel}`)
    const inv = { invitee: p.invitee, keyAgreement: p.recipient.keyAgreement, contactId: p.recipient.contactId, rkid: arr.rkid, threadId: p.threadId, credDigest: p.credDigest, invite: p.invite as JsonObject, validUntil: p.validUntil }
    return {
      state: { ...state, groups: { ...state.groups, [g.id]: { ...g, preludes, invitations: { ...g.invitations, [p.threadId]: inv } } } },
      outbound: [draft(p)],
    }
  },
}

// ── the invite at the invitee (Membership 3.1) ─────────────────────────

const invitePromptId = (credDigest: string): string => 'invite:' + credDigest

/** The invitation's attribution (RLTP-MT-3100): the relationship of the
 *  prelude binding held for its genesis digest and issuer, read through
 *  the binding's tuple now (3940), or none. */
function attribution (state: Readonly<HolderState>, inv: Doc): { pre: Joining['preludes'][string], relId: string } | null {
  const pre = state.joining.preludes[preludeKey(toU(inv.credentialSubject.genesisDigest) ?? '', inv.issuer)]
  const relId = pre ? relOfRkid(state, pre.rkid) : null
  return pre && relId !== null ? { pre, relId } : null
}

/** Whether the holder holds the credential digest in any record (3105):
 *  surfaced, declined, or a received invitation. */
const knownInvite = (state: Readonly<HolderState>, credDigest: string): boolean =>
  state.joining.surfaced.includes(credDigest) || state.joining.declined.includes(credDigest) || Object.hasOwn(state.joining.invites, credDigest)

const sortedWith = (xs: readonly string[], x: string): string[] => (xs.includes(x) ? [...xs] : [...xs, x].sort())

const inviteTask: TaskHandler<Doc, { credDigest: string }> = {
  proof: 'absent',
  decode: (p) => (membershipSchemaOk('payload-membership-invite.schema.json', p) ? p as Doc : refuse('malformed')),
  // the prelude check (3030): the invite reaches the key of the own
  // derivation from its genesis digest. The ack is sealed to the inviter's
  // card and filed under the contact of the binding's relationship, or
  // under the member where no binding attributes it (3100)
  channel (state, doc, rkid): Channel | TaskRefusal {
    const inv = doc.payload.invite
    const label = memberLabelOf(inv.credentialSubject.genesisDigest)
    if (label === null || state.addresses.keys[rkid]?.label !== label) return refuse('validation-failed', 'RLTP-MT-3030')
    const at = attribution(state, inv)
    return at
      ? { keyAgreement: inv.credentialSubject.card.keyAgreement, contactId: at.pre.contactId, via: at.pre.rkid }
      : { keyAgreement: inv.credentialSubject.card.keyAgreement, contactId: 'member:' + inv.issuer }
  },
  async prepare (ctx, doc) {
    const bad = await inviteProblem(doc, ctx.crypto.subtle)
    if (bad) return refuse('validation-failed', bad)
    const credDigest = await digestDoc(doc.payload.invite, ctx.crypto.subtle)
    // the rate (3105, Message Tasks 4115): a digest new to the holder, on a
    // relationship that accepted 20 new ones in the window, counted before
    // the block, waits at its carrier: failed(rate-limited) at stage 8,
    // nothing committed (Delivery RLTP-DEL-6270); a known digest never
    // counts and is never refused by it
    const s = ctx.snapshot
    const at = attribution(s, doc.payload.invite)
    if (at && !knownInvite(s, credDigest) && rateCount(s, at.relId, 'invites', ctx.when) >= INVITE_RATE) return refuse('rate-limited', 'RLTP-MT-3105')
    return { credDigest }
  },
  // the defined effect (3095): durable buffering and the surfacing
  // decision, in one transaction under the credential digest's key (3110;
  // the engine serializes the whole state, receive.ts): exactly one of
  // decline, surface, or no new effect
  apply (state, prepared, doc, arr) {
    const inv = doc.payload.invite
    const gd = toU(inv.credentialSubject.genesisDigest)!
    const { credDigest } = prepared.value
    const at = attribution(state, inv)
    // the rate counts the new digest before the block is applied (3105, Message Tasks 4130)
    let next: HolderState = at && !knownInvite(state, credDigest) ? withRate(state, at.relId, 'invites', arr.when) : state as HolderState
    // decline under a block (3115, Message Tasks 6.4): the register holds
    // the digest, an open prompt of it closes as declined, silently
    if (at && blockedRel(state, at.relId)) {
      const promptId = invitePromptId(credDigest)
      const prompts = { ...next.prompts }
      delete prompts[promptId]
      const held = next.joining.invites[credDigest]
      const invites = held && held.status === 'open' ? { ...next.joining.invites, [credDigest]: { ...held, status: 'declined' as const } } : next.joining.invites
      return { state: { ...next, prompts, joining: { ...next.joining, invites, declined: sortedWith(next.joining.declined, credDigest) } } }
    }
    // no new effect: the register holds it (3120), or it surfaced before
    // (3125). An invitation into a group the holder holds surfaces like any
    // other: 3125 names no exception, and the person decides
    if (next.joining.declined.includes(credDigest) || next.joining.surfaced.includes(credDigest) || Object.hasOwn(next.joining.invites, credDigest)) return { state: next }
    // surface (3125): a prompt opened, the digest kept for the holder's life (3130)
    const validUntil = Date.parse(inv.validUntil)
    const r: ReceivedInvite = {
      credDigest, group: gd, name: typeof inv.credentialSubject.name === 'string' ? inv.credentialSubject.name : '',
      ...(at ? { contactId: at.pre.contactId, rkid: at.pre.rkid } : {}),
      memberLabel: memberLabelOf(gd)!, invite: doc as unknown as JsonObject, promptId: invitePromptId(credDigest), validUntil, status: 'open', at: arr.when,
    }
    const prompt: Prompt = { id: r.promptId, kind: 'group-invite', ...(r.contactId !== undefined ? { contactId: r.contactId } : {}), groupId: gd, openedAt: arr.when, expiresAt: validUntil + MEMBERSHIP_SKEW }
    return {
      state: {
        ...next,
        joining: { ...next.joining, invites: { ...next.joining.invites, [credDigest]: r }, surfaced: sortedWith(next.joining.surfaced, credDigest) },
        prompts: { ...next.prompts, [prompt.id]: prompt },
      },
      events: [{ type: 'prompt.opened', promptId: prompt.id, kind: 'group-invite' }],
    }
  },
}

// ── the accept (Membership 3.2): the group-invite decision ─────────────

const inviteOfPrompt = (state: Readonly<HolderState>, promptId: string): ReceivedInvite | undefined =>
  Object.values(state.joining.invites).find((i) => i.promptId === promptId)

const acceptDecision: DecisionDef<(Sealed & { acceptDigest: string }) | Refusal | null> = {
  async prepare (ctx, prompt, choice) {
    if (choice !== 'accept') return null
    const r = inviteOfPrompt(ctx.snapshot, prompt.id)
    if (!r || r.status !== 'open') return no('unknown-group')
    const inv = (r.invite as Doc).payload.invite
    const me = await ctx.keys.anchorOf(r.memberLabel)
    const at = iso(ctx.when)
    const card = await memberCard(ctx, r.memberLabel, ownName(ctx.snapshot), at)
    const body = {
      id: ctx.entropy.id('doc.id'), type: ACCEPT_TYPE, issuer: me.anchor, recipient: inv.issuer, threadId: (r.invite as Doc).threadId, issuedAt: at,
      payload: { accept: { group: inv.credentialSubject.group, subject: me.anchor, ref: r.credDigest, card, candidacy: false } },
    }
    const doc = await signDoc(ctx, r.memberLabel, me.anchor, body, at)
    if (!withinBudget(doc)) return no('unknown-group', 'RLTP-MT-2210')
    const out = await sealed(ctx, doc, { contactId: r.contactId ?? 'member:' + inv.issuer, rkid: rkidOf(ctx.snapshot, r.memberLabel) ?? '', keyAgreement: inv.credentialSubject.card.keyAgreement, anchor: inv.issuer, ...(r.rkid !== undefined ? { via: r.rkid } : {}) })
    return { ...out, acceptDigest: await digestDoc(doc, ctx.crypto.subtle) }
  },
  apply (state, prompt, choice, when, prepared) {
    const r = inviteOfPrompt(state, prompt.id)
    if (!r) return { state: state as HolderState }
    if (choice === 'decline') return { state: { ...state, joining: { ...state.joining, invites: { ...state.joining.invites, [r.credDigest]: { ...r, status: 'declined' } } } } }
    const p = prepared.value
    if (p === null || isRefusal(p)) return p ?? no('unknown-group')
    // beside the prompt's expiry (prompts.ts): a stored prompt may lack expiresAt (the codec takes one)
    if (when > r.validUntil + MEMBERSHIP_SKEW) return no('prompt-expired')
    if (!p.recipient.rkid) throw new Error(`membership: no address key for ${r.memberLabel}`)
    return {
      state: { ...state, joining: { ...state.joining, invites: { ...state.joining.invites, [r.credDigest]: { ...r, status: 'accepted', acceptDigest: p.acceptDigest } } } },
      outbound: [draft(p)],
    }
  },
}

// ── admission at the inviter ───────────────────────────────────────────

/** A member as the welcome names it: for display alone (the log decides, Access 3015). */
interface WelcomeMember { anchor: string, keyAgreement: string, name?: string }

/** An admission: the member.add in the admitting member's log with all it
 *  sets off there (the step), and the welcome to the new member. */
interface Admission { step: Step, welcome: Sealed }

/** Admits the subject of a consent pair (Access 5.3): the admitting
 *  member authors the member.add at its position, its body the invite, the
 *  accept and the digest of the welcome's payload (5290), takes it into
 *  its own log and forwards it along its edges, never to the subject
 *  (replica.ts). The welcome (this library's form, the header) names the
 *  group, carries the genesis and the members for display, and no
 *  operation id: the new member fetches the log. null where the holder is no member, the operation
 *  would be oversize, or it would not make the subject a member (rules
 *  0–5): then nothing is authored and the consent stays as evidence. */
async function admission (ctx: PrepareCtx, g: Readonly<Group>, ev: Readonly<Evidence>, acceptDigest: string): Promise<Admission | null> {
  if (g.phase !== 'member' || !g.log || g.memberAnchor === undefined) return null
  const S = ctx.crypto.subtle
  const acc = (ev.accept as Doc).payload.accept
  const at = iso(ctx.when)
  const facts = await factsOf(replicaOf(g)!.log, S)
  const roster: WelcomeMember[] = [
    ...facts.m.members.map((a) => ({ anchor: a, keyAgreement: facts.m.keyAgreement[a]!, ...(Object.hasOwn(facts.names, a) ? { name: facts.names[a] } : {}) })),
    { anchor: acc.subject, keyAgreement: acc.card.keyAgreement, ...(typeof acc.card.name === 'string' ? { name: acc.card.name } : {}) },
  ]
  const payload = { genesisDigest: g.id, group: g.did ?? '', name: g.name, genesis: genesisEnvelope(g)!, vouchThreshold: g.rules.vouchThreshold, accept: acceptDigest, roster }
  const env = await authored(ctx, g, ADD_OP, { subject: acc.subject, admission: { invite: ev.invite, accept: ev.accept, welcome: await digestDoc(payload, S) } } as unknown as Json)
  if (env === 'oversize') return null
  // the contact the member was invited as, on the tuple its prelude went on: the invitation edge
  const by = Object.values(g.invitations).find((i) => i.invitee === acc.subject)
  const step = await advance(ctx, g, [env], { source: null, ...(by ? { edges: { [acc.subject]: { contactId: by.contactId, rkid: by.rkid } } } : {}) })
  if (!isStep(step) || !Object.hasOwn(step.group.roster, acc.subject)) return null
  const body = { id: ctx.entropy.id('doc.id'), type: WELCOME_TYPE, issuer: g.memberAnchor, recipient: acc.subject, threadId: (ev.accept as Doc).threadId, issuedAt: at, payload }
  const doc = await signDoc(ctx, g.memberLabel, g.memberAnchor, body, at)
  const welcome = await sealed(ctx, doc, { ...contactOfInvitation(g, acc.subject), rkid: rkidOf(ctx.snapshot, g.memberLabel) ?? '', keyAgreement: acc.card.keyAgreement, anchor: acc.subject })
  return { step, welcome }
}

/** For n > 1: the consent pair relayed to the other members for their vouches. */
async function evidenceRelays (ctx: PrepareCtx, g: Readonly<Group>, ev: Readonly<Evidence>): Promise<Sealed[]> {
  const acc = (ev.accept as Doc).payload.accept
  const at = iso(ctx.when)
  const relays: Sealed[] = []
  for (const m of Object.values(g.roster)) {
    if (m.anchor === g.memberAnchor || m.anchor === acc.subject) continue
    const body = {
      id: ctx.entropy.id('doc.id'), type: EVIDENCE_TYPE, issuer: g.memberAnchor!, recipient: m.anchor, threadId: (ev.accept as Doc).threadId, issuedAt: at,
      payload: { evidence: { invite: ev.invite, accept: ev.accept } },
    }
    relays.push(await sealed(ctx, body, { ...contactOfMember(m), rkid: rkidOf(ctx.snapshot, g.memberLabel) ?? '', keyAgreement: m.keyAgreement, anchor: m.anchor }))
  }
  return relays
}

/** The invitation of a thread to a subject (Membership 3.2: the accept answers the invite of its thread). */
const invitationOf = (g: Readonly<Group>, threadId: string, subject: string) => {
  const i = Object.hasOwn(g.invitations, threadId) ? g.invitations[threadId] : undefined
  return i && i.invitee === subject ? i : undefined
}
/** The contact an invitee was invited as, with the tuple its prelude went on (Recipient.via). */
const contactOfInvitation = (g: Readonly<Group>, subject: string): { contactId: string, via?: string } => {
  const i = Object.values(g.invitations).find((x) => x.invitee === subject)
  return i ? { contactId: i.contactId, via: i.rkid } : { contactId: 'member:' + subject }
}
/** A member as a recipient's contact: the contact it is known as, with its tuple (Recipient.via). */
const contactOfMember = (m: Readonly<RosterEntry>): { contactId: string, via?: string } =>
  (m.contactId !== undefined ? { contactId: m.contactId, ...(m.rkid !== undefined ? { via: m.rkid } : {}) } : { contactId: 'member:' + m.anchor })

/** The admission's commit: the step's group (the log, the roster with the
 *  new member), every invitation to it answered, its evidence gone, the
 *  step's documents and the welcome. */
function admitted (state: Readonly<HolderState>, a: Admission, acceptDigest: string, subject: string): Applied {
  const g = a.step.group
  const invitations = Object.fromEntries(Object.entries(g.invitations).filter(([, i]) => i.invitee !== subject))
  const evidence = { ...g.evidence }
  delete evidence[acceptDigest]
  const c = committed(state, { ...a.step, group: { ...g, invitations, evidence } })
  return { ...c, outbound: [...(c.outbound ?? []), draft(a.welcome)] }
}

interface AcceptPrep { group: string, acceptDigest: string, admission: Admission | null, relays: Sealed[] }

const acceptTask: TaskHandler<Doc, AcceptPrep> = {
  proof: 'required',
  decode: (p) => (membershipSchemaOk('payload-membership-accept.schema.json', p) ? p as Doc : refuse('malformed')),
  // to the member key that issued the invitation this accept answers
  channel (state, doc, rkid): Channel | TaskRefusal {
    const g = groupOfLabel(state, state.addresses.keys[rkid]?.label)
    const inv = g && invitationOf(g, doc.threadId, doc.issuer)
    if (!g || !inv) return refuse('validation-failed', 'RLTP-MT-3270')
    return { keyAgreement: doc.payload.accept.card.keyAgreement, contactId: inv.contactId, via: inv.rkid }
  },
  async prepare (ctx, doc, arr) {
    const g = groupOfLabel(ctx.snapshot, ctx.snapshot.addresses.keys[arr.rkid].label)!
    const inv = invitationOf(g, doc.threadId, doc.issuer)!
    const bad = await acceptProblem(doc, inv.invite, inv.credDigest, ctx.crypto.subtle)
    if (bad) return refuse('validation-failed', bad)
    const acceptDigest = await digestDoc(doc, ctx.crypto.subtle)
    const ev: Evidence = { invite: inv.invite, accept: doc as unknown as JsonObject, vouches: [], at: arr.when }
    const met = policyMet(g, ev)
    const adm = met && admissionOpen(inv.invite, arr.when) ? await admission(ctx, g, ev, acceptDigest) : null
    return { group: g.id, acceptDigest, admission: adm, relays: met ? [] : await evidenceRelays(ctx, g, ev) }
  },
  // the defined effect: the consent recorded (3280); the admission where
  // the policy holds, else the pair relayed for vouches (the header)
  apply (state, prepared, doc, arr) {
    const p = prepared.value
    if (p.admission) return admitted(state, p.admission, p.acceptDigest, doc.issuer)
    const g = state.groups[p.group]
    // a member already (admitted on another invitation): the consent has nothing left to do
    if (Object.hasOwn(g.roster, doc.issuer)) return { state: state as HolderState }
    const ev: Evidence = { invite: invitationOf(g, doc.threadId, doc.issuer)!.invite, accept: doc as unknown as JsonObject, vouches: [], at: arr.when }
    // the consent waits as evidence; the invitation stays until the
    // admission (its contact goes onto the roster then)
    return {
      state: { ...state, groups: { ...state.groups, [g.id]: { ...g, evidence: { ...g.evidence, [p.acceptDigest]: ev } } } },
      outbound: p.relays.map(draft),
    }
  },
}

// ── evidence (Membership 3.4) and vouches ──────────────────────────────

interface EvidencePrep { group: string, acceptDigest: string, vouches: Doc[], admission: Admission | null }

const evidenceTask = (schema: string): TaskHandler<Doc, EvidencePrep> => ({
  proof: 'absent',
  decode: (p) => (membershipSchemaOk(schema, p) ? p as Doc : refuse('malformed')),
  // 3745: this holder is a member of the pair's group; the relayer is on its roster
  channel (state, doc, rkid): Channel | TaskRefusal {
    const inv = doc.payload.evidence.invite.payload.invite
    const g = groupOfLabel(state, state.addresses.keys[rkid]?.label)
    // no group state for the key: 3750 would hold it pending, which this engine does not have (the header)
    if (!g) return refuse('validation-failed')
    if (g.phase !== 'member' || !sameDigest(g.id, inv.credentialSubject.genesisDigest)) return refuse('validation-failed', 'RLTP-MT-3755')
    const m = g.roster[doc.issuer]
    if (!m) return refuse('validation-failed')   // no rule of the text names an unknown relayer
    return { keyAgreement: m.keyAgreement, ...contactOfMember(m) }
  },
  async prepare (ctx, doc, arr) {
    const { invite, accept, vouches = [] } = doc.payload.evidence
    const S = ctx.crypto.subtle
    const credDigest = await digestDoc(invite.payload.invite, S)
    const bad = await evidenceProblem(invite, accept, credDigest, S)
    if (bad) return refuse('validation-failed', bad)
    const acceptDigest = await digestDoc(accept, S)
    for (const v of vouches) {
      const vb = await vouchProblem(v, accept.payload.accept.subject, acceptDigest, invite.payload.invite.credentialSubject.genesisDigest, S)
      if (vb) return refuse('validation-failed', vb)
    }
    const g = groupOfLabel(ctx.snapshot, ctx.snapshot.addresses.keys[arr.rkid].label)!
    const held = g.evidence[acceptDigest]
    const merged = mergeVouches(held?.vouches as Doc[] ?? [], vouches)
    const ev: Evidence = { invite, accept, vouches: merged as JsonObject[], at: arr.when }
    // the inviter admits once the policy holds (the header)
    const admit = invite.payload.invite.issuer === g.memberAnchor && !Object.hasOwn(g.roster, accept.payload.accept.subject) && policyMet(g, ev) && admissionOpen(invite, arr.when)
    return { group: g.id, acceptDigest, vouches, admission: admit ? await admission(ctx, g, ev, acceptDigest) : null }
  },
  apply (state, prepared, doc, arr) {
    const p = prepared.value
    const g = state.groups[p.group]
    const { invite, accept } = doc.payload.evidence
    if (Object.hasOwn(g.roster, accept.payload.accept.subject)) return { state: state as HolderState }
    if (p.admission) return admitted(state, p.admission, p.acceptDigest, accept.payload.accept.subject)
    const held = g.evidence[p.acceptDigest]
    const ev: Evidence = { invite, accept, vouches: mergeVouches(held?.vouches as Doc[] ?? [], p.vouches) as JsonObject[], at: held?.at ?? arr.when }
    // keyed by the accept: one decision per consent, vouches added up to 16 (3795)
    return { state: { ...state, groups: { ...state.groups, [g.id]: { ...g, evidence: { ...g.evidence, [p.acceptDigest]: ev } } } } }
  },
})

/** Vouches by distinct issuers, the held ones first, at most 16 (3805, 3795). */
function mergeVouches (held: readonly Doc[], more: readonly Doc[]): Doc[] {
  const out = [...held]
  for (const v of more) if (out.length < 16 && !out.some((x) => x.issuer === v.issuer)) out.push(v)
  return out
}

type VouchPrep = Refusal | { group: string, acceptDigest: string, vouch: Doc, relay: Sealed | null }

const vouchDef: CommandDef<VouchInput, VouchPrep> = {
  human: true,
  async prepare (ctx, input) {
    const g = ctx.snapshot.groups[input?.groupId]
    if (!g || g.memberAnchor === undefined) return no('unknown-group')
    if (g.phase !== 'member') return no('not-yet-canonical')
    const held = Object.entries(g.evidence).find(([, e]) => (e.accept as Doc).payload.accept.subject === input.member)
    if (!held) return no('no-evidence')
    const [acceptDigest, ev] = held
    // the admitting member stands behind its admission already (the header)
    if ((ev.invite as Doc).payload.invite.issuer === g.memberAnchor) return no('own-admission')
    if ((ev.vouches as Doc[]).some((v) => v.issuer === g.memberAnchor)) return no('already-given')
    const at = iso(ctx.when)
    const body = vouchCredentialBody({ issuer: g.memberAnchor, subject: input.member, genesisDigest: g.id, accept: acceptDigest, provenance: input.provenance ?? 'met', validFrom: at })
    const vouch = await signDoc(ctx, g.memberLabel, g.memberAnchor, body, at)
    const inv = (ev.invite as Doc).payload.invite
    const to = g.roster[inv.issuer]
    if (!to) return no('no-evidence')
    const doc = {
      id: ctx.entropy.id('doc.id'), type: EVIDENCE_TYPE, issuer: g.memberAnchor, recipient: inv.issuer, threadId: (ev.accept as Doc).threadId, issuedAt: at,
      payload: { evidence: { invite: ev.invite, accept: ev.accept, vouches: [vouch] } },
    }
    const relay = await sealed(ctx, doc, { ...contactOfMember(to), rkid: rkidOf(ctx.snapshot, g.memberLabel) ?? '', keyAgreement: to.keyAgreement, anchor: to.anchor })
    return { group: g.id, acceptDigest, vouch, relay }
  },
  apply (state, prepared, input) {
    const p = prepared.value
    if (isRefusal(p)) return p
    const g = state.groups[p.group]
    const ev = g.evidence[p.acceptDigest]
    const next: Evidence = { ...ev, vouches: mergeVouches(ev.vouches as Doc[], [p.vouch]) as JsonObject[] }
    return {
      state: { ...state, groups: { ...state.groups, [g.id]: { ...g, evidence: { ...g.evidence, [p.acceptDigest]: next } } } },
      events: [{ type: 'group.vouched', groupId: g.id, member: input.member }],
      outbound: p.relay ? [draft(p.relay)] : [],
    }
  },
}

// ── the welcome at the new member ──────────────────────────────────────

interface WelcomePayload { genesisDigest: string, group: string, name: string, genesis: Doc, vouchThreshold: string, accept: string, roster: WelcomeMember[] }

const isStr = (x: unknown): x is string => typeof x === 'string'
const welcomeShape = (p: unknown): p is WelcomePayload => {
  const x = p as Record<string, unknown>
  if (x === null || typeof x !== 'object') return false
  if (![x.genesisDigest, x.group, x.name, x.vouchThreshold, x.accept].every(isStr) || x.genesis === null || typeof x.genesis !== 'object' || !Array.isArray(x.roster)) return false
  if (!/^[1-9][0-9]?$/.test(x.vouchThreshold as string) || toU(x.genesisDigest) !== x.genesisDigest) return false
  return (x.roster as unknown[]).every((m) => {
    const e = m as Record<string, unknown>
    return e !== null && typeof e === 'object' && Object.keys(e).every((k) => k === 'anchor' || k === 'keyAgreement' || k === 'name') && isStr(e.anchor) && isStr(e.keyAgreement) && (e.name === undefined || isStr(e.name))
  })
}

/** A welcome names each member once. No rule of Membership 0.21 names it
 *  for this library's welcome form, so a repeat is validation-failed
 *  without a ref. */
const rosterDistinct = (roster: readonly WelcomeMember[]): boolean => new Set(roster.map((m) => m.anchor)).size === roster.length

/** The invite this holder accepted whose welcome `doc` would be. */
const acceptedInvite = (state: Readonly<HolderState>, doc: Doc): ReceivedInvite | undefined =>
  Object.values(state.joining.invites).find((i) => i.status !== 'open' && i.status !== 'declined' &&
    (i.invite as Doc).payload.invite.issuer === doc.issuer && (i.invite as Doc).threadId === doc.threadId && i.group === doc.payload.genesisDigest)

/** The welcome opens the join, it does not complete it (S1-6): the genesis
 *  it carries is validated on its own against the digest the invite pinned
 *  (Access 3070, 3085), the group stands as `joining` with the members the
 *  welcome names for display, and the holder asks the issuer for the log
 *  (x-access-sync, on the pair channel its invitation was attributed to).
 *  It is a member once that log confirms its admission (replica.ts). An
 *  invitation attributed to no relationship has no channel to ask on: its
 *  join stays unconfirmed and becomes void at joinUntil. */
const welcomeTask: TaskHandler<WelcomePayload, { log: Group['log'], sync: Sealed | null }> = {
  proof: 'required',
  decode: (p) => (!welcomeShape(p) ? refuse('malformed') : !rosterDistinct(p.roster) ? refuse('validation-failed') : p),
  // the welcome answers an invitation this holder accepted: in its thread,
  // from its inviter, to the member key of its group
  channel (state, doc, rkid): Channel | TaskRefusal {
    const i = acceptedInvite(state, doc)
    if (!i || state.addresses.keys[rkid]?.label !== i.memberLabel) return refuse('validation-failed')
    return { keyAgreement: (i.invite as Doc).payload.invite.credentialSubject.card.keyAgreement, contactId: i.contactId ?? 'member:' + doc.issuer, ...(i.rkid !== undefined ? { via: i.rkid } : {}) }
  },
  async prepare (ctx, doc) {
    const S = ctx.crypto.subtle
    // the proof under its issuer: 2130 names the accept's proof; no rule of the text names this library's welcome form
    if (!(await diVerify(doc, doc.issuer, S))) return refuse('validation-failed')
    const i = acceptedInvite(ctx.snapshot, doc)!
    const w = doc.payload
    const opened = await openLog(w.genesis, (i.invite as Doc).payload.invite.credentialSubject.genesisDigest, S)
    if ('problem' in opened) return refuse('validation-failed', 'RLTP-ACC-3070')
    // the welcome's group DID is the genesis's: no rule of the text names this library's welcome form
    if ((w.genesis as { group?: unknown }).group !== w.group) return refuse('validation-failed')
    const log = storedLog({ log: opened.log, repairs: {} })
    // the first request, where a channel leads to the issuer
    let sync: Sealed | null = null
    const ch = i.contactId !== undefined ? channelTo(ctx.snapshot, i.contactId) : null
    if (ch && !blockedRel(ctx.snapshot, ch.rel.id)) {
      const own = await ctx.keys.anchorOf(ch.tuple.ownPairLabel)
      const body = {
        id: ctx.entropy.id('doc.id'), type: SYNC_TYPE, issuer: own.anchor, recipient: ch.tuple.counterpartAnchor, threadId: ctx.entropy.id('thread.id'), issuedAt: iso(ctx.when),
        payload: { group: w.group, genesisDigest: w.genesisDigest, have: Object.keys(opened.log.accepted) },
      }
      sync = await sealed(ctx, body, { contactId: ch.contact.id, rkid: ch.tuple.rkid, keyAgreement: ch.tuple.counterpartKeyAgreement })
    }
    return { log, sync }
  },
  apply (state, p, doc, arr) {
    const i = acceptedInvite(state, doc)!
    const w = doc.payload
    // a welcome for a group already held changes nothing; a void join may be opened again by a new admission
    if (Object.hasOwn(state.groups, w.genesisDigest) && state.groups[w.genesisDigest].phase !== 'void') return { state: state as HolderState }
    if (!w.roster.some((m) => m.anchor === doc.recipient) || !w.roster.some((m) => m.anchor === doc.issuer) || i.acceptDigest === undefined || !sameDigest(w.accept, i.acceptDigest)) {
      return refuse('validation-failed')
    }
    const roster: Record<string, RosterEntry> = {}
    for (const m of w.roster) roster[m.anchor] = { anchor: m.anchor, op: '', keyAgreement: m.keyAgreement, ...(m.name !== undefined ? { name: m.name } : {}), addedAt: arr.when }
    const { sync } = p.value
    const g: Group = {
      id: w.genesisDigest, name: w.name, did: w.group, phase: 'joining', log: p.value.log!, memberLabel: i.memberLabel, rules: { vouchThreshold: w.vouchThreshold },
      listed: false, memberAnchor: doc.recipient, roster, invitations: {}, evidence: {}, preludes: {}, acceptDigest: i.acceptDigest,
      syncs: sync ? { [sync.threadId]: { contactId: sync.recipient.contactId, rkid: sync.recipient.rkid, at: arr.when } } : {},
      issuer: { anchor: doc.issuer, ...(i.contactId !== undefined && i.rkid !== undefined ? { contactId: i.contactId, rkid: i.rkid } : {}) },
      joinUntil: arr.when + HORIZON_MAX,
    }
    return {
      state: {
        ...state, groups: { ...state.groups, [g.id]: g },
        joining: { ...state.joining, invites: { ...state.joining.invites, [i.credDigest]: { ...i, status: 'joined' } } },
      },
      events: [{ type: 'group.joining', groupId: g.id }],
      outbound: sync ? [draft(sync)] : [],
    }
  },
}

// ── keys and retention ─────────────────────────────────────────────────

/** The member keys still needed: held groups' and those on the way in
 *  (an answered prelude, an invitation open or accepted). */
function memberKeys (state: Readonly<HolderState>, when: Millis): string[] {
  // a group left or void needs its member key no more (a new invitation keeps it through joining)
  const labels = new Set<string>(Object.values(state.groups).filter((g) => g.phase !== 'left' && g.phase !== 'void').map((g) => g.memberLabel))
  for (const p of Object.values(state.joining.preludes)) labels.add(p.memberLabel)
  for (const i of Object.values(state.joining.invites)) if (i.status === 'open' || i.status === 'accepted') labels.add(i.memberLabel)
  const out = Object.entries(state.addresses.keys).filter(([, k]) => labels.has(k.label)).map(([rkid]) => rkid)
  // the tuple a held prelude travelled on: a chaining may deactivate it
  // while the prelude is open, and its answer, its acks and the invitation
  // bound to it still arrive under that key
  for (const g of Object.values(state.groups)) for (const p of Object.values(g.preludes)) out.push(p.rkid)
  // an answered prelude's tuple, while its answer and the acks may still
  // travel; the binding itself lives longer (3945) and needs no key
  for (const p of Object.values(state.joining.preludes)) if (p.at + INVITE_LIFE + MEMBERSHIP_SKEW + HORIZON_MAX >= when) out.push(p.rkid)
  return out
}

const untilOf = (invite: Json): Millis => Date.parse((invite as Doc).payload.invite.validUntil)

/** Bounded membership state (the header): what tick lets go. */
function retainMembership (state: Readonly<HolderState>, when: Millis, room?: Room): HolderState {
  let changed = false
  const groups: Record<string, Group> = {}
  for (const [id, g] of Object.entries(state.groups)) {
    const invitations = Object.fromEntries(Object.entries(g.invitations).filter(([, i]) => i.validUntil + MEMBERSHIP_SKEW + HORIZON_MAX >= when))
    const evidence = Object.fromEntries(Object.entries(g.evidence).filter(([, e]) =>
      untilOf(e.invite) + MEMBERSHIP_SKEW + HORIZON_MAX >= when && !Object.hasOwn(g.roster, (e.accept as Doc).payload.accept.subject)))
    const preludes = Object.fromEntries(Object.entries(g.preludes).filter(([, p]) => p.at + INVITE_LIFE + MEMBERSHIP_SKEW + HORIZON_MAX >= when))
    const same = Object.keys(invitations).length === Object.keys(g.invitations).length && Object.keys(evidence).length === Object.keys(g.evidence).length &&
      Object.keys(preludes).length === Object.keys(g.preludes).length
    const kept = same ? g : { ...g, invitations, evidence, preludes }
    const next = retainExchange(kept, when)
    if (next !== g && goes(room, expiry('group', id), [[['groups', id], g, next]])) { groups[id] = next; changed = true } else groups[id] = g
  }
  // the accept → admission → welcome chain: two deliveries, each within a give-up horizon
  const late = (i: ReceivedInvite): boolean => i.validUntil + MEMBERSHIP_SKEW + 2 * HORIZON_MAX < when
  const invites = leaving(state.joining.invites, ['joining', 'invites'], 'invite', (i) =>
    i.status === 'declined' || (i.status === 'open' && i.validUntil + MEMBERSHIP_SKEW < when) || ((i.status === 'accepted' || i.status === 'joined') && late(i)), room)
  // a binding lives while the relationship of its tuple is current or an
  // invitation attributed to it is open or accepted (RLTP-MT-3945); tick
  // deletes it in its own serialized commit, deciding on the state it reads
  // there (3947)
  // an invitation rests on the binding of its key (genesis digest, inviter):
  // a renewal may have moved the binding to a newer tuple since (3930)
  const rests = (p: Joining['preludes'][string]): boolean => Object.values(invites).some((i) =>
    i.group === p.group && (i.invite as Doc).payload.invite.issuer === p.inviter && (i.status === 'open' || i.status === 'accepted'))
  const current = (p: Joining['preludes'][string]): boolean => { const t = tupleByRkid(state, p.rkid); return t !== null && liveRel(t.rel) }
  const preludes = leaving(state.joining.preludes, ['joining', 'preludes'], 'prelude', (p) => !current(p) && !rests(p), room)
  if (invites !== state.joining.invites || preludes !== state.joining.preludes) changed = true
  return changed ? { ...state, groups, joining: { ...state.joining, preludes, invites } } : state as HolderState
}

/** When retainMembership lets something go (the timer contract, engine.ts). */
function membershipDeadlines (state: Readonly<HolderState>): Millis[] {
  const out: Millis[] = []
  for (const g of Object.values(state.groups)) {
    for (const i of Object.values(g.invitations)) out.push(i.validUntil + MEMBERSHIP_SKEW + HORIZON_MAX + 1)
    for (const e of Object.values(g.evidence)) out.push(untilOf(e.invite) + MEMBERSHIP_SKEW + HORIZON_MAX + 1)
    for (const p of Object.values(g.preludes)) out.push(p.at + INVITE_LIFE + MEMBERSHIP_SKEW + HORIZON_MAX + 1)
    out.push(...exchangeDeadlines(g))
  }
  for (const i of Object.values(state.joining.invites)) {
    if (i.status === 'open') out.push(i.validUntil + MEMBERSHIP_SKEW + 1)
    if (i.status === 'accepted' || i.status === 'joined') out.push(i.validUntil + MEMBERSHIP_SKEW + 2 * HORIZON_MAX + 1)
  }
  // an answered prelude's tuple key leaves keepKeys then (memberKeys)
  for (const p of Object.values(state.joining.preludes)) out.push(p.at + INVITE_LIFE + MEMBERSHIP_SKEW + HORIZON_MAX + 1)
  return out
}

/** The membership module createHolder registers. */
export function membershipModule (): HolderModule {
  return Object.freeze({
    name: 'membership',
    commands: Object.freeze({
      [MEMBERSHIP_COMMANDS.found]: foundDef,
      [MEMBERSHIP_COMMANDS.foundPersonal]: foundPersonalDef,
      [MEMBERSHIP_COMMANDS.invite]: inviteDef,
      [MEMBERSHIP_COMMANDS.vouch]: vouchDef,
      [MEMBERSHIP_COMMANDS.leave]: leaveDef(isPersonalCommunity),
      [MEMBERSHIP_COMMANDS.sync]: syncDef,
    }),
    tasks: Object.freeze({
      [PRELUDE_REQUEST_TYPE]: preludeRequestTask,
      [PRELUDE_REPLY_TYPE]: preludeReplyTask,
      [INVITE_TYPE]: inviteTask,
      [ACCEPT_TYPE]: acceptTask,
      [EVIDENCE_TYPE]: evidenceTask('payload-membership-evidence.schema.json'),
      [EVIDENCE_TYPE_01]: evidenceTask('payload-membership-evidence-0.1.schema.json'),
      [WELCOME_TYPE]: welcomeTask,
      ...EXCHANGE_TASKS,
    }),
    decisions: Object.freeze({ 'group-invite': acceptDecision }),
    keepKeys: memberKeys,
    retain: retainMembership,
    deadlines: membershipDeadlines,
  })
}
