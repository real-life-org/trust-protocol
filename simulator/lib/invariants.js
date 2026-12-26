// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// invariants — predicates over one holder state and over one commit
// (before, after), for tests and an optional runtime check (lib Stage 2,
// note §4.7). createHolder(ports, {invariants: true}) runs them on every
// commit, before the store's CAS, and throws InfraError
// 'invariant-violated' with the violations as its cause: a violating
// state never lands. A testing mode, not a production guard; the property
// generator (test/invariants.test.mjs) checks them after every step.
//
// Rule numbers: bare four-digit numbers are RLTP-TRU (trust-layer.md);
// Identity §n is identity-layer.md, Delivery §n delivery-contract.md.
//
// Over one state (stateViolations):
//   register    every revocation mark names a held device name; the
//               lineage is chained (each prev the preceding next) and no
//               longer than the head allows; at most one rotation runs,
//               from the head to the next generation, its label persisted
//               (6360), its step-2 duty open; a rotation duty names a
//               running rotation (Identity §5.4, §5.5)
//   entries     every tuple's entryId names a contact or an alias (2145);
//               every contact's relIds exist, are distinct, are no husks;
//               every relationship's contactId resolves (2090, 2140);
//               an id or alias names one contact only, never itself as an
//               alias (2140); every live relationship belongs to the entry
//               its identity resolves to and to the entry its active tuple
//               feeds, and otherwise only to entries one of its tuples
//               names: an earlier appended tuple's entry stays behind the
//               chain after a later re-encounter appended another, until a
//               merge duty merges them (2145, 2146); a position exactly
//               where the status is not `none` (2060, 2250); the matches
//               of an accepted star name contacts (6160);
//               entry positions are distinct and below nextPos (2120);
//               entryOrder.heads names each live relationship once (2180)
//   head        an entry all of whose relationships feed it holds as its
//               anchor head one of their newest heads, none where they
//               hold none (6560)
//   bindings    every binding list is non-empty, sorted and distinct; two
//               bindings for one anchor are the flagged conflict of a
//               chaining's union (6610); two links from one prev to
//               different nexts only beside such a flag
//   salts       per tuple and reconciled artifact: every in-flight salt in
//               [1, lastSalt], hwm ≤ lastSalt (5630, 5660, 5690); probe
//               sequences likewise (6680). That a view a sender side names
//               stands in `trustViews` under its digest is the codec's
//               (codec.ts viewsStand)
//   assembly    an open assembly's salt lies above both the completed hwm
//               and the lower bound (5150, 5366); an accepted star or group
//               star carries the hwm as its salt
//   duties      a class duty (class-on, reissue-mapping, profile) is owed
//               on an existing relationship that is no husk, under the
//               entry its verifications go to, whose class is on (6410,
//               2790: the drop rule holds); a class-on duty has its
//               deterministic id (trust/duties.ts)
//   encounter   no challenge both open and recorded (5220); challenge and
//               record labels in the register (4110); a scanner's record
//               holds its credential (5630), a pending counter document its
//               credential (5770); an encounter-confirm prompt names a record
//   groups      the own member anchor on a held roster, its label in the
//               register; no evidence for a member already admitted
//   introductions  a mediator completes only with ack, reply forwarded and
//               vouchers sent (8360); completed, consented and vouched hold
//               a reply; forwarded holds the target pin (8270)
//   owed        a duty class on for a live relationship (2850, 6595) with
//               an artifact to send has it out or owed there: the anchor
//               mapping issued on the active tuple or a class-on or
//               re-issue duty open on it; the profile (once one exists)
//               issued at the counter's revision on the active tuple
//               (profileOut) or a class-on or profile duty open on it
//
//   messages    a block names a relationship the holder holds (Message
//               Tasks 6010)
//   login-state the services held (`logins`) keep the rules of the slice
//               beyond its shape (login/state.ts `violations`)
//
// Over one commit (transitionViolations):
//   commitSeq   strictly +1 per commit; lastWhen never falls (4.7)
//   register    labels, pair nonces, carriers, device names and revocation
//               marks only grow; the community keeps its genesis and its
//               head never falls; the lineage only extends (Identity §2); a
//               device.added of an act never names a name revoked before
//               (§5.5); names and marks are sets (a state check); the head
//               moves one generation at a time, with exactly one lineage
//               element, onto a label persisted in an earlier commit (6360)
//   profile     the own profile's one counter never falls and its content
//               changes only with it (6450)
//   addresses   tombstones never shrink; a key leaves only as a tombstone,
//               a member key (group/…, an identity context) excepted
//               (Delivery §5)
//   salts       per tuple label: lastSalt, probe seq and the issued
//               revisions never fall, exhausted is sticky, a new in-flight
//               salt is above the old lastSalt (a salt is never issued
//               twice, 5110) with the digest of its view; what a salt or
//               probe committed (view, viewDigest, digests) never changes,
//               only acked grows within its digests (5130; a rename may
//               rewrite the star's members, 2100); an entry leaves only
//               completed at or below hwm, or with no document left in the
//               outbox; hwm and lowerBound never fall (5140, 5366)
//   baseline    hwm and snapshotDigest change only together,
//               upward, by the delivery-ack that completes the in-flight
//               entry of the new hwm, to that entry's view (5660, 5670,
//               5680; star and group star); a rename rewrites the star
//               baseline's members only. The probe's done is sticky and
//               set only by the ack completing a probe (6830)
//   tuples      a tuple new in this commit carries fresh per-tuple state:
//               every salt, revision and sequence at 0, no baseline,
//               assembly, in-flight entry or verified artifact (6250)
//               and its candidates as opened are the labels of its
//               prior-candidate set; the candidates of a tuple held
//               before never change, and its kept probe (the highest
//               completed one, under `salts`) is neither dropped nor
//               replaced by a lower one; it leaves with a tick after
//               KEPT_PROBE_MS since it completed. While the highest
//               completed sequence stands, the kept probe is the one
//               held before, value for value, or none: one that left
//               does not come back
//   positions   a position once assigned stays with its entry (2120,
//               2190; after a split with what remains of it, 2080, 2100):
//               it leaves only with the entry, merged into one at an
//               earlier position or departed, and is never assigned again;
//               nextPos never falls; entryOrder.heads only appends, a
//               departed relationship leaving it and a relationship that
//               took another in standing where the one whose head leads
//               it stood (2180)
//   bindings    a second binding for one anchor arises only where a
//               chaining appended a tuple in this commit (6610, the union of
//               4c); a relationship's held anchor head moves only along the
//               links it holds (6150, 6170), except at such a chaining
//   messages    the record of surfaced invitations and the register of
//               declined ones only grow (RLTP-MT-3130, RLTP-MSG-6310); a
//               block is set only by the block act, a merge, or a
//               union that takes a blocked relationship in, through every
//               union of the commit (6030),
//               cleared only by the block act or with its relationship; a
//               completion-record entry never changes and leaves only by
//               tick (4340); an inbox entry arises only in a unique
//               receive of its document, with its record entry, and leaves
//               only by the take-over (4420)
//   outbox      `accepted` appears only through report; a new item starts
//               submitted (Delivery §6.1, note §4.3); an item that is open
//               or failed has its envelope, and an envelope never changes:
//               it leaves in the commit that delivers a star or a group
//               star, there always, and nowhere else (state.ts
//               ENVELOPE_LEAVES)
//   effects     a new cache entry only through a unique receive, one, the
//               document's digest; entries leave only by tick (Delivery
//               4.2)
//   duties      a duty disappears only where a rule lets it (dutyDrops):
//               (a) fulfilment: resume ran its handler and the handler
//                   returned Applied in this commit (CommitOp.fulfilled)
//               (b) the drop rules: a class duty whose class is off toward
//                   the entry its relationship's verifications go to (6410,
//                   2790; a split's 2115 included), any known duty whose
//                   relationship departed or became a husk (2260, the move
//                   at a chaining)
//               (c) the merge into one of its kind owed on the same
//                   relationship with its urgency kept: a re-issue into one
//                   no later and not waiting where it was due (awaitHead
//                   null wins, 6596), a profile duty into one of no lower
//                   revision
//               (d) the same delivery: an anchor mapping issued on the
//                   relationship in this commit meets every class-on and
//                   re-issue of the anchor mapping owed there (6596); a
//                   profile issued there (its revision rose on the active
//                   tuple, or a profile duty owed there was fulfilled)
//                   meets every class-on and profile duty owed there
//               (e) a received document that ends its continuity step: a
//                   probe duty by the ack that completes an in-flight probe
//                   (done set in this commit, 6830); a mapping duty by its
//                   current issuance answered (aligned in this commit) —
//                   the ack of one of that issuance's documents, or a
//                   continuity mapping arriving on the tuple (6850)
//               (g) the duty of a continuity mapping 0.1, in the commit
//                   that begins the recognition register; a probe duty
//                   that sends the probe once more (`from`) by the ack
//                   completing a probe of that sequence or above, and
//                   it says so only from that commit on, unchanged
//               (f) a rotation duty, by its rotation's completion in this
//                   commit (the act's step 2: the head moved, the rotation
//                   gone)
//               expiry: no duty kind expires yet. A duty of a kind (or
//               version) the library does not know leaves only by (a), a
//               module's handler: never where none is registered
//   journal     act records leave only by tick (retention)
//   encounter   records only grow, a credential held in a direction never
//               changes (5.6 step 8, 5660); a challenge leaves only into a
//               record or aged at lastWhen (5290)
//   introductions  an act leaves only past its absolute lifetime (8310)
//   groups      a held group and its roster members stay (removal is not built)
//   login-goes-on  the services held go on: none disappears, no head goes
//               back, a deactivation stays, an identifier is never replaced
//               (login/state.ts `goesOn`)
//
// Choices where the brief and the note leave them open (PR 5):
//   - "effects holds only completed digests" is read as: an entry enters
//     only with the stage-9 commit of a unique receive. A chunk held in an
//     open assembly is such a completed effect (every chunk is acked on
//     its own, Delivery 4.2, 5.2a), so "no effect digest in an open
//     assembly" would contradict the per-chunk ack; it is not checked
//   - "lowerBound ≥ hwm when set" does not hold: a discard raises the lower
//     bound to a salt above hwm, and a later, higher salt completing
//     raises hwm past it (5140, 5366). Checked instead: both never fall,
//     and an open assembly lies above both
import { MESSAGE_LIFETIME_MS } from './message.js';
import { jcs } from './core.js';
import { ackAlive, ackFactKey, uncheckedVersionOf } from './own/holder.js';
import { OWN_LOG_VERSIONS } from './own-log/record.js';
import { ENVELOPE_LEAVES, adoptedStands, envelopeMayBeAbsent, triasOf } from './state.js';
import { groups as recognitionGroups, heads as recognitionHeads, noRest, outstanding as recognitionOutstanding, relationships, reprobes, tuplesOf as pairTuples, withHits, withUpgrade } from './trust/recognition.js';
import { CONTINUITY_MAPPING_2_TYPE, RECOGNITION_DUTY, nextHandOver, termsFor } from './trust/recognition-wire.js';
import { departed } from './trust/pair-register.js';
import { ADMISSION_BOUND, candidatesOf, classOnToward, entryOf, entryRelationships, feeding, findContact, liveRel, newestHeads, newestOf } from './trust/state.js';
import { phaseOf, recognitionOf, storedRecognitionOf } from './trust/recognition-holder.js';
import { carriedFacts } from './trust/recognition-start.js';
import { classOfDuty, classOnId, hasArtifact, onFor, owedOn } from './trust/duties.js';
import { CONTINUITY_MAPPING_TYPE, CONTINUITY_PROBE_TYPE, KEPT_PROBE_MS } from './trust/continuity.js';
import { PROBE_CHUNK } from './continuity.js';
import { viewDigest } from './trust/star.js';
import { isKnownDuty } from './codec.js';
import { communityLabel } from './identity.js';
import { challengeAged } from './encounter.js';
import { ACT_EXPIRY, ACT_SKEW } from './introduction.js';
import { goesOn as loginsGoOn, violations as loginViolations } from './login/state.js';
/** why an unchecked piece of the own devices' stock is no record (own/holder.ts: its form, its community, its
 *  signature, who signed an admission) */
const NO_RECORD = ['malformed', 'oversize', 'other-group', 'signature', 'not-the-founder'];
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const big = (d) => BigInt(d);
const isHusk = (r) => r.chainedInto !== null;
// ── one state ──────────────────────────────────────────────────────────
function seqOutViolations(v, where, o) {
    const last = big(o.lastSalt);
    for (const salt of Object.keys(o.inflight)) {
        if (big(salt) < 1n || big(salt) > last)
            v.push({ invariant: 'salts', detail: `${where}: in-flight salt ${salt} outside [1, lastSalt ${o.lastSalt}]` });
    }
    if (big(o.hwm) > last)
        v.push({ invariant: 'salts', detail: `${where}: hwm ${o.hwm} above lastSalt ${o.lastSalt}` });
    if (o.exhausted && last < ADMISSION_BOUND)
        v.push({ invariant: 'salts', detail: `${where}: exhausted below the bound` });
}
function seqInViolations(v, where, i, accepted) {
    if (i.assembly !== null) {
        const s = big(i.assembly.salt);
        if (s <= big(i.hwm) || s <= big(i.lowerBound))
            v.push({ invariant: 'assembly', detail: `${where}: open assembly at salt ${i.assembly.salt} not above hwm ${i.hwm} and lowerBound ${i.lowerBound}` });
    }
    if (accepted && i.accepted !== null && i.accepted.salt !== i.hwm) {
        v.push({ invariant: 'assembly', detail: `${where}: accepted salt ${i.accepted.salt} is not hwm ${i.hwm}` });
    }
}
function tupleViolations(v, state, r, t) {
    const where = `${r.id}/${t.ownPairLabel}`;
    if (!findContact(state, t.entryId))
        v.push({ invariant: 'entries', detail: `${where}: entryId ${t.entryId} names no contact` });
    seqOutViolations(v, `${where} starOut`, t.starOut);
    seqOutViolations(v, `${where} groupStarOut`, t.groupStarOut);
    for (const p of Object.keys(t.probeOut.inflight)) {
        if (big(p) < 1n || big(p) > big(t.probeOut.seq))
            v.push({ invariant: 'salts', detail: `${where}: probe ${p} outside [1, seq ${t.probeOut.seq}]` });
    }
    seqInViolations(v, `${where} starIn`, t.starIn, true);
    seqInViolations(v, `${where} groupStarIn`, t.groupStarIn, true);
    seqInViolations(v, `${where} probeIn`, { ...t.probeIn, accepted: null }, false);
    // the kept probe is the highest completed one (6690)
    if (t.probeIn.kept !== null && (t.probeIn.kept.blinded.length === 0 || t.probeIn.kept.blinded.length % PROBE_CHUNK !== 0))
        v.push({ invariant: 'salts', detail: `${where}: the kept probe holds ${t.probeIn.kept.blinded.length} blinded values, not whole chunks of ${PROBE_CHUNK} (6670)` });
    if (t.probeIn.kept !== null && t.probeIn.kept.probe !== t.probeIn.hwm)
        v.push({ invariant: 'salts', detail: `${where}: the kept probe ${t.probeIn.kept.probe} is not the highest completed one (${t.probeIn.hwm})` });
}
function dutyViolations(v, state, d) {
    const cls = classOfDuty(d);
    if (cls === null)
        return;
    const relId = d.relId;
    if (d.kind === 'class-on' && d.id !== classOnId(cls, relId))
        v.push({ invariant: 'duties', detail: `${d.id}: a class-on duty's id is ${classOnId(cls, relId)}` });
    if (!Object.hasOwn(state.relationships, relId) || isHusk(state.relationships[relId])) {
        v.push({ invariant: 'duties', detail: `${d.id}: owed on ${relId}, which is gone or a husk` });
        return;
    }
    const e = entryOf(state, state.relationships[relId]);
    const named = findContact(state, d.contactId);
    if (!e || !named || named.id !== e.id)
        v.push({ invariant: 'duties', detail: `${d.id}: owed under ${d.contactId}, not the entry ${e?.id} its relationship's verifications go to` });
    else if (!classOnToward(e, cls))
        v.push({ invariant: 'duties', detail: `${d.id}: the class ${cls} is off toward ${e.id} (6410)` });
}
/** The register (Identity §2, §5.4, §5.5) and the running rotations. */
function registerViolations(v, state) {
    const r = state.register;
    for (const n of r.devices.revoked)
        if (!r.devices.names.includes(n))
            v.push({ invariant: 'register', detail: `revocation mark ${n} without its device name` });
    if (new Set(r.devices.names).size !== r.devices.names.length || new Set(r.devices.revoked).size !== r.devices.revoked.length)
        v.push({ invariant: 'register', detail: 'device names or revocation marks repeat: they are sets' });
    const lin = r.lineage;
    for (let i = 1; i < lin.length; i++)
        if (lin[i].body?.prev !== lin[i - 1].body?.next)
            v.push({ invariant: 'register', detail: `lineage element ${i} does not continue element ${i - 1}` });
    if (r.community !== null && big(r.community.head) - 1n < BigInt(lin.length))
        v.push({ invariant: 'register', detail: `${lin.length} lineage elements beyond head ${r.community.head}` });
    for (const rot of Object.values(state.rotations)) {
        if (r.community === null || big(rot.from) !== big(r.community.head) || big(rot.to) !== big(rot.from) + 1n)
            v.push({ invariant: 'register', detail: `rotation ${rot.id} ${rot.from} → ${rot.to} does not start at the head ${r.community?.head}` });
        else if (!r.labels.includes(communityLabel(r.community.genesis, Number(rot.to))))
            v.push({ invariant: 'register', detail: `rotation ${rot.id}: the label of generation ${rot.to} is not persisted (6360)` });
    }
    if (Object.keys(state.rotations).length > 1)
        v.push({ invariant: 'register', detail: 'more than one rotation running' });
    // a running rotation has its step-2 duty open, and a rotation duty names a running rotation
    for (const rot of Object.values(state.rotations)) {
        if (!Object.values(state.duties).some((d) => d.kind === 'rotation' && d.rotationId === rot.id))
            v.push({ invariant: 'register', detail: `rotation ${rot.id} has no rotation duty: it would never complete` });
    }
    for (const d of Object.values(state.duties)) {
        if (d.kind === 'rotation' && isKnownDuty(d) && !Object.hasOwn(state.rotations, d.rotationId))
            v.push({ invariant: 'duties', detail: `${d.id}: no rotation ${d.rotationId} runs` });
    }
}
/** The invariants of one state (see the header); empty where all hold. */
/** The encounter, the groups and the introduction acts (PR 7a). */
function socialViolations(v, state) {
    const labels = new Set(state.register.labels);
    const e = state.encounter;
    for (const c of Object.values(e.challenges)) {
        if (Object.hasOwn(e.records, c.value))
            v.push({ invariant: 'encounter', detail: `challenge ${c.value} both open and recorded (5220)` });
        if (!labels.has(c.label))
            v.push({ invariant: 'encounter', detail: `challenge ${c.value}: its label is not in the register (4110)` });
    }
    for (const r of Object.values(e.records)) {
        if (!labels.has(r.label))
            v.push({ invariant: 'encounter', detail: `record ${r.own}: its label is not in the register (4110)` });
        if (r.role === 'scanner' && r.out === null)
            v.push({ invariant: 'encounter', detail: `record ${r.own}: a scanner's record without its step credential (5630)` });
        if (r.counterPending && r.out === null)
            v.push({ invariant: 'encounter', detail: `record ${r.own}: a counter document pending without the credential (5770)` });
        if (r.outAcked === true && r.out === null)
            v.push({ invariant: 'encounter', detail: `record ${r.own}: acknowledged without an own credential` });
    }
    for (const p of Object.values(state.prompts)) {
        if (p.kind === 'encounter-confirm' && !Object.hasOwn(e.records, p.id.slice('encounter:'.length)))
            v.push({ invariant: 'encounter', detail: `prompt ${p.id} names no record` });
    }
    for (const g of Object.values(state.groups)) {
        // the standing (membership/replica.ts standingProblem, the synchronous part)
        if (g.phase === 'member' && g.memberAnchor !== undefined && Object.keys(g.roster).length && !Object.hasOwn(g.roster, g.memberAnchor))
            v.push({ invariant: 'groups', detail: `${g.id}: the own member anchor is not on the roster` });
        if (g.phase === 'member' && g.log !== undefined && (g.memberOp === undefined || g.memberAnchor === undefined || g.roster[g.memberAnchor]?.op !== g.memberOp))
            v.push({ invariant: 'groups', detail: `${g.id}: a member without its canonical admission as memberOp` });
        if (g.phase !== 'member' && g.listed)
            v.push({ invariant: 'groups', detail: `${g.id}: listed while the holder is no member` });
        if (g.phase === 'joining' && g.memberOp !== undefined)
            v.push({ invariant: 'groups', detail: `${g.id}: joining with a memberOp` });
        if ((g.phase === 'void' || g.phase === 'left') && Object.keys(g.syncs).length)
            v.push({ invariant: 'groups', detail: `${g.id}: a terminal group with an open request` });
        if (Object.keys(g.roster).length && !labels.has(g.memberLabel))
            v.push({ invariant: 'groups', detail: `${g.id}: the member label is not in the register` });
        for (const ev of Object.values(g.evidence)) {
            const subject = ev.accept.payload?.accept?.subject;
            if (subject !== undefined && Object.hasOwn(g.roster, subject))
                v.push({ invariant: 'groups', detail: `${g.id}: evidence held for a member already admitted` });
        }
    }
    for (const a of Object.values(e.introductions)) {
        if (a.role === 'mediator' && a.status === 'completed' && !(a.ack !== null && a.replyForwarded && a.vouchersSent))
            v.push({ invariant: 'introductions', detail: `${a.key}: completed without its three duties (8360)` });
        if (a.vouched !== (a.voucher !== null))
            v.push({ invariant: 'introductions', detail: `${a.key}: vouched without its retained voucher, or the reverse (8200)` });
        if ((a.status === 'completed' && a.role === 'requester') || a.status === 'consented' || a.vouched) {
            if (a.reply === null)
                v.push({ invariant: 'introductions', detail: `${a.key}: ${a.status}${a.vouched ? ', vouched' : ''} without a reply` });
        }
        if (a.role === 'mediator' && a.status === 'forwarded' && a.pins.target === undefined)
            v.push({ invariant: 'introductions', detail: `${a.key}: forwarded without a target pin (8270)` });
    }
}
/**
 * The holder's openings against its relationships (trust/openings.ts): every tuple held has its entry; the
 * tuples that lead (the one tuple of a relationship that is not deactivated) are exactly those with an open
 * stretch; the bounds of an entry do not fall, begin at the number of an opening and lie within the count; two
 * tuples were not opened under one number. An entry of a tuple no longer held stays, closed.
 */
function openingsViolations(v, state) {
    const say = (detail) => { v.push({ invariant: 'openings', detail }); };
    const o = state.openings;
    const leading = new Set(), held = new Set();
    for (const r of Object.values(state.relationships))
        for (const t of r.tuples) {
            held.add(t.ownPairLabel);
            if (!t.deactivated)
                leading.add(t.ownPairLabel);
        }
    for (const l of held)
        if (!Object.hasOwn(o.led, l))
            say(`${l} is held and was never opened`);
    const numbers = new Set();
    for (const [l, b] of Object.entries(o.led)) {
        if (b.length < 1 || b[0] < 1 || b.some((x, i) => x > o.count || (i > 0 && x < b[i - 1])))
            say(`${l}: its bounds ${jcs(b)} do not begin at an opening, fall, or pass the count ${o.count}`);
        if (numbers.has(b[0]))
            say(`${l}: opened under the number ${b[0]} of another tuple`);
        numbers.add(b[0]);
        if ((b.length % 2 === 1) !== leading.has(l))
            say(`${l}: ${leading.has(l) ? 'leads and its stretch is closed' : 'does not lead and its stretch is open'}`);
    }
}
/**
 * The openings from one commit to the next: the count does not fall, and a tuple new in the commit took the
 * next number each; no entry leaves; what an entry said of the time before the count that stood stays (its
 * bounds below that count are a prefix of what it holds after), and the number of its opening never changes; and
 * the candidates of a tuple new in the commit, by the openings after, are the tuples that led the holder's
 * relationships before it (R1, 2300: read from the state before, not from what the state after says of itself).
 * A commit opens one tuple: what led before it is then what led before the commit.
 */
function openingsTransition(v, before, after) {
    const say = (detail) => { v.push({ invariant: 'openings', detail }); };
    const ob = before.openings, oa = after.openings;
    if (oa.count < ob.count)
        say(`the count fell from ${ob.count} to ${oa.count}`);
    for (const [l, b] of Object.entries(ob.led)) {
        if (!Object.hasOwn(oa.led, l)) {
            say(`the entry of ${l} left`);
            continue;
        }
        // the bounds below the count that stood, on both sides: none of them changes, and none is added among them
        const a = oa.led[l], past = (xs) => xs.filter((x) => x < ob.count);
        if (a[0] !== b[0] || jcs(past(a)) !== jcs(past(b)))
            say(`${l}: its bounds before the count ${ob.count} changed, ${jcs(b)} to ${jcs(a)}`);
    }
    const fresh = Object.keys(oa.led).filter((l) => !Object.hasOwn(ob.led, l));
    if (oa.count - ob.count !== fresh.length)
        say(`${fresh.length} tuples were opened and the count rose by ${oa.count - ob.count}`);
    const was = new Set(Object.values(before.relationships).flatMap((r) => r.tuples.map((t) => t.ownPairLabel)));
    const heads = Object.values(before.relationships).flatMap((r) => r.tuples.filter((t) => !t.deactivated).map((t) => t.ownPairLabel)).sort(cmp);
    const opened = Object.values(after.relationships).flatMap((r) => r.tuples).filter((t) => !was.has(t.ownPairLabel));
    if (opened.length > 1)
        say(`${opened.length} tuples were opened in one commit`);
    // an entry new in the commit is that of a tuple opened in it, under the number that follows
    if (jcs(fresh.slice().sort(cmp)) !== jcs(opened.map((t) => t.ownPairLabel).sort(cmp)))
        say(`the entries ${jcs(fresh)} are new, the tuples opened are ${jcs(opened.map((t) => t.ownPairLabel))}`);
    for (const l of fresh)
        if (oa.led[l][0] !== ob.count + 1)
            say(`${l}: opened under the number ${oa.led[l][0]}, the next was ${ob.count + 1}`);
    for (const t of opened) {
        const named = candidatesOf(after, t);
        if (jcs(named) !== jcs(heads))
            say(`${t.ownPairLabel}: opened with the candidates ${jcs(named)}, the tuples that led before were ${jcs(heads)}`);
        // no prior candidates are written: that is the list of the earlier rule's flow, which runs on no holder
        const prior = t.priorCandidates.map((pc) => pc.ownPairLabel).sort(cmp);
        if (prior.length > 0)
            say(`${t.ownPairLabel}: opened with the prior candidates ${jcs(prior)}`);
    }
}
export function stateViolations(state) {
    const v = [];
    registerViolations(v, state);
    openingsViolations(v, state);
    recognitionViolations(v, state);
    // a block names a relationship the holder holds (Message Tasks 6010)
    for (const r of state.messages.blocked)
        if (!Object.hasOwn(state.relationships, r))
            v.push({ invariant: 'messages', detail: `blocked ${r} names no relationship` });
    // what may still be handed out has what is handed out
    for (const [d, it] of Object.entries(state.outbox))
        if (it.envelope === undefined && !envelopeMayBeAbsent(it))
            v.push({ invariant: 'outbox', detail: `${d}: ${triasOf(it)}, and it has no envelope` });
    socialViolations(v, state);
    for (const detail of loginViolations(state.logins))
        v.push({ invariant: 'login-state', detail });
    const contacts = Object.values(state.contacts);
    const positions = new Set();
    const shared = sharedRelationships(state);
    for (const c of contacts) {
        if (!c.relIds.length || new Set(c.relIds).size !== c.relIds.length)
            v.push({ invariant: 'entries', detail: `${c.id}: relIds ${jcs(c.relIds)} empty or repeated` });
        for (const id of c.relIds) {
            if (!Object.hasOwn(state.relationships, id))
                v.push({ invariant: 'entries', detail: `${c.id}: relationship ${id} does not exist` });
            else if (isHusk(state.relationships[id]))
                v.push({ invariant: 'entries', detail: `${c.id}: relationship ${id} is a husk` });
        }
        if (c.pos !== null) {
            if (positions.has(c.pos))
                v.push({ invariant: 'entries', detail: `${c.id}: position ${c.pos} taken twice` });
            positions.add(c.pos);
            if (big(c.pos) >= big(state.entryOrder.nextPos))
                v.push({ invariant: 'entries', detail: `${c.id}: position ${c.pos} not below nextPos ${state.entryOrder.nextPos}` });
        }
        if (!c.relIds.some((id) => shared.has(id)))
            headViolations(v, state, c);
    }
    const holdersOf = new Map();
    for (const c of contacts)
        for (const id of c.relIds)
            holdersOf.set(id, [...(holdersOf.get(id) ?? []), c.id]);
    const names = new Map();
    for (const c of contacts) {
        if ((c.pos === null) !== (c.status === 'none'))
            v.push({ invariant: 'entries', detail: `${c.id}: position ${c.pos} with status ${c.status}` });
        for (const n of [c.id, ...c.aliases]) {
            if (names.has(n))
                v.push({ invariant: 'entries', detail: `${n} names ${names.get(n)} and ${c.id}` });
            names.set(n, c.id);
        }
    }
    for (const r of Object.values(state.relationships)) {
        if (!findContact(state, r.contactId))
            v.push({ invariant: 'entries', detail: `${r.id}: contactId ${r.contactId} resolves to no contact` });
        if (!isHusk(r)) {
            const holders = holdersOf.get(r.id) ?? [];
            const own = findContact(state, r.contactId)?.id;
            const fed = entryOf(state, r)?.id;
            const named = new Set(r.tuples.map((t) => findContact(state, t.entryId)?.id).filter((x) => x !== undefined));
            const ok = own !== undefined && holders.includes(own) && holders.every((h) => h === own || h === fed || named.has(h)) && (fed === undefined || holders.includes(fed));
            if (!ok)
                v.push({ invariant: 'entries', detail: `${r.id}: held by ${jcs(holders)}, its identity resolves to ${own}, its active tuple feeds ${fed}` });
        }
        for (const t of r.tuples) {
            for (const m of t.starIn.accepted?.matches ?? [])
                if (!findContact(state, m))
                    v.push({ invariant: 'entries', detail: `${r.id}/${t.ownPairLabel}: an accepted star matches ${m}, no contact` });
        }
        for (const t of r.tuples)
            tupleViolations(v, state, r, t);
        for (const [anchor, list] of Object.entries(r.bindings)) {
            if (!list.length || jcs(list) !== jcs([...new Set(list)].sort(cmp)))
                v.push({ invariant: 'bindings', detail: `${r.id}: bindings of ${anchor} not a sorted, distinct, non-empty list` });
        }
        for (const l of r.links) {
            if (r.links.some((m) => m.prev === l.prev && m.next !== l.next) && !((r.bindings[l.prev]?.length ?? 0) > 1)) {
                v.push({ invariant: 'bindings', detail: `${r.id}: links from ${l.prev} to different nexts without a flagged binding conflict` });
                break;
            }
        }
    }
    const heads = state.entryOrder.heads;
    if (new Set(heads).size !== heads.length)
        v.push({ invariant: 'entries', detail: 'entryOrder.heads repeats a relationship' });
    for (const id of heads)
        if (!Object.hasOwn(state.relationships, id) || isHusk(state.relationships[id]))
            v.push({ invariant: 'entries', detail: `entryOrder.heads names ${id}, gone or a husk` });
    const headSet = new Set(heads);
    for (const r of Object.values(state.relationships))
        if (liveRel(r) && !headSet.has(r.id))
            v.push({ invariant: 'entries', detail: `${r.id} is live but not in entryOrder.heads` });
    for (const d of Object.values(state.duties))
        dutyViolations(v, state, d);
    // 2850: on for a relationship, out there or owed there
    const duties = Object.values(state.duties);
    for (const r of Object.values(state.relationships)) {
        if (!liveRel(r))
            continue;
        for (const cls of ['anchorMapping', 'profile']) {
            if (!hasArtifact(state, cls) || !onFor(state, r, cls))
                continue;
            const head = r.tuples.find((t) => t.ownPairLabel === r.activeHead);
            const out = cls === 'anchorMapping' ? head.mappingOut.body !== null : head.profileOut.rev === state.profile.revision;
            if (!out && !duties.some((d) => owedOn(d, r.id, cls)))
                v.push({ invariant: 'owed', detail: `${r.id}: the ${cls} class is on for it, nothing is out there and no duty owes it (2850)` });
        }
    }
    return v;
}
/**
 * The recognition register against the rest of the holder, for a state
 * that keeps one (trust/recognition-holder.ts, trust/recognition-wire.ts;
 * trust-protocol#271):
 *   - its tuples are the tuples of the relationships, each relationship's
 *     tuples one group of the register (R9), and the relationship's active
 *     head the head the register names for that group (R13), the only
 *     tuple of it that is not deactivated
 *   - a tuple's candidates as opened are those the register holds for it
 *   - the tuples whose keys the register counts as gone are those whose
 *     address key is a tombstone, and every other tuple's address key is
 *     held live
 *   - every tuple of a group of several, and every end of a pair taken on,
 *     has its own anchor (the rank and the mapping need it)
 *   - a pair's record is open exactly while the rule still owes its
 *     mapping, resting or not
 *   - the register names what a kept probe lists only for a tuple that
 *     keeps one
 *   - a document a pair has under way is in the outbox
 *   - the register is no start carried over that was not upgraded (a chain
 *     carried over stands in one that was)
 *
 * What only two states show (a group that split, a union no mapping
 * explains, a record whose end was rewritten, an anchor that changed) is
 * `recognitionTransition`.
 */
function recognitionViolations(v, state) {
    // (with the holder's openings laid over the facts: the candidates of a tuple that keeps no list)
    const rec = recognitionOf(state);
    if (rec === null)
        return;
    const say = (detail) => { v.push({ invariant: 'recognition', detail }); };
    const f = rec.register.facts;
    const held = Object.values(state.relationships).filter((r) => r.tuples.length > 0);
    const labels = held.flatMap((r) => r.tuples.map((t) => t.ownPairLabel)).sort(cmp);
    if (jcs(labels) !== jcs(f.tuples)) {
        say(`the register holds ${jcs(f.tuples)}, the relationships ${jcs(labels)}`);
        return;
    }
    const gs = recognitionGroups(f);
    const groupsOf = jcs(gs.map((g) => [...g].sort(cmp)).sort((a, b) => cmp(a[0], b[0])));
    const sets = jcs(held.map((r) => r.tuples.map((t) => t.ownPairLabel).sort(cmp)).sort((a, b) => cmp(a[0], b[0])));
    if (groupsOf !== sets)
        say(`the register groups its tuples as ${groupsOf}, the relationships as ${sets}`);
    // the anchors the rank and a mapping need
    const need = new Set();
    for (const g of gs)
        if (g.length > 1)
            for (const t of g)
                need.add(t);
    for (const p of Object.keys(f.owed))
        for (const t of pairTuples(p))
            need.add(t);
    const without = [...need].filter((t) => !Object.hasOwn(rec.anchors, t)).sort(cmp);
    if (without.length)
        say(`no own anchor is held for ${jcs(without)}, tuples of a group of several or ends of a pair taken on`);
    else if (groupsOf === sets) {
        const leaders = recognitionHeads(f, termsFor(state, rec.anchors).above);
        for (const r of held) {
            const head = leaders.find((h) => r.tuples.some((t) => t.ownPairLabel === h));
            const active = r.tuples.filter((t) => !t.deactivated).map((t) => t.ownPairLabel);
            if (r.activeHead !== head || jcs(active) !== jcs([head]))
                say(`${r.id}: led by ${r.activeHead} with ${jcs(active)} not deactivated, the register names ${head}`);
        }
    }
    const heldLabels = new Set(f.tuples);
    for (const r of held) {
        for (const t of r.tuples) {
            // a list the tuple keeps is the one the register holds for it, as far as its tuples are still held (the
            // tuple's list is history: a candidate that left with its relationship stays written there); a tuple
            // that keeps none has none there
            const named = Object.hasOwn(f.candidates, t.ownPairLabel) ? f.candidates[t.ownPairLabel] : undefined;
            const kept = t.candidates === undefined ? null : t.candidates.filter((c) => heldLabels.has(c)).sort(cmp);
            if (jcs(kept) !== jcs((named ?? null)))
                say(`${t.ownPairLabel}: opened with the candidates ${jcs((t.candidates ?? null))}, of which ${jcs(kept)} are held, the register holds ${jcs((named ?? null))}`);
        }
    }
    const retired = held.flatMap((r) => r.tuples).filter((t) => state.addresses.tombstones.includes(t.rkid)).map((t) => t.ownPairLabel).sort(cmp);
    if (jcs(retired) !== jcs(f.gone))
        say(`the register counts the keys of ${jcs(f.gone)} as gone, the tombstones name ${jcs(retired)}`);
    // a tuple whose keys the register counts as there has a key the holder still agrees under: held under its
    // label and not retired (the engine answers `retired` for a key with retiredAt before any tick removes it)
    for (const r of held) {
        for (const t of r.tuples) {
            if (f.gone.includes(t.ownPairLabel))
                continue;
            const k = Object.hasOwn(state.addresses.keys, t.rkid) ? state.addresses.keys[t.rkid] : undefined;
            if (!k || k.label !== t.ownPairLabel || k.retiredAt !== undefined)
                say(`${t.ownPairLabel}: its address key is not held live, and the register does not count it as gone`);
        }
    }
    // a record is open exactly while the rule owes the pair's mapping (a pair at rest is owed and open)
    const owes = new Set(recognitionOutstanding(f, f.tuples, noRest()));
    for (const [p, r] of Object.entries(rec.register.pairs)) {
        if ((r.closed === null) !== owes.has(p))
            say(`${p}: its record is ${r.closed === null ? 'open' : 'closed'}, and the rule ${owes.has(p) ? 'still owes' : 'no longer owes'} its mapping`);
    }
    // a document a pair has under way is one the outbox holds (a hand-over ends with its document)
    for (const [p, r] of Object.entries(rec.register.pairs)) {
        if (r.out.flight !== null && !Object.hasOwn(state.outbox, r.out.flight))
            say(`${p}: the document it has under way is not in the outbox`);
    }
    // a chain carried over stands in a register that was upgraded; a start that was not is no state a holder keeps
    // (the chained pairs group tuples like united ones, so the relationships must hold them together: checked
    // above with the groups. A chain head is a tuple of a chained pair)
    for (const h of f.chainHeads)
        if (!Object.keys(f.chained).some((p) => pairTuples(p).includes(h)))
            say(`${h} is named a chain head and is the end of no chained pair`);
    // and every chain has its head: the tuples the chained pairs join, chain by chain, name exactly one
    for (const g of relationships(f.tuples, Object.keys(f.chained))) {
        if (g.length < 2)
            continue;
        const named = g.filter((t) => f.chainHeads.includes(t));
        if (named.length !== 1)
            say(`the chain ${jcs(g)} names ${named.length} heads`);
    }
    if (rec.register.old)
        say('the register is a start carried over that was not upgraded');
    // the names the register holds are those of a probe the tuple keeps: no probe kept, no names (they go with it
    // in the same commit), and none on a tuple whose keys are gone. Whether they are the names of the bytes kept
    // only the keys say
    for (const on of Object.keys(f.probes).sort(cmp)) {
        const t = held.flatMap((r) => r.tuples).find((x) => x.ownPairLabel === on);
        if (!t || t.probeIn.kept === null || f.gone.includes(on))
            say(`the register names what the probe on ${on} lists, and ${on} keeps no probe`);
    }
}
/** The order of the phases of recognition (codec 16): a commit never takes the phase back. */
const PHASE_RANK = { pending: 0, active: 1 };
/** The commit that begins the register: the phase is not `active` before it and is `active` after it. */
const begins = (before, after) => phaseOf(before) !== 'active' && phaseOf(after) === 'active';
/** The commit of one of the two steps a holder whose start is pending runs before a resume
 *  (trust/recognition-begin.ts `recognitionOpening`): what the earlier rule's mapping left is theirs to end. */
const settles = (before, op) => phaseOf(before) === 'pending' && op.kind === 'act' && (op.command === 'recognition.settle' || op.command === 'recognition.start');
/** The pair labels of the relationships that hold tuples before and are gone, or hold none, after. */
function departedLabels(before, after) {
    const held = new Set(Object.values(after.relationships).flatMap((r) => r.tuples.map((t) => t.ownPairLabel)));
    return Object.values(before.relationships).flatMap((r) => r.tuples.map((t) => t.ownPairLabel)).filter((l) => !held.has(l)).sort(cmp);
}
/** The register from one commit to the next: the phase never goes back (pending, active); a state that
 *  keeps one keeps it; one begins empty on a fresh state
 *  (no relationship, contact, outbox item, effect or duty) or as the start the state before gives, with the
 *  earlier rule's machine ended in that commit (trust/recognition-begin.ts); no tuple leaves it and no group splits; two groups
 *  are one only where a pair over them was verified in this commit, one pair a commit, and a pair once united
 *  stays so; a tuple that is new was opened with the
 *  heads the holder had before as its candidates (R1: read from the state before, not from the two lists the
 *  state after holds, which could be wrong alike); an own anchor once held stays; a record that ended keeps
 *  when and why; the duty stands where a mapping is to be handed over. */
function recognitionTransition(v, before, after, op) {
    const say = (detail) => { v.push({ invariant: 'recognition', detail }); };
    // the phase never goes back: the register leaving the state is `active` to `pending`
    const pb = phaseOf(before), pa = phaseOf(after);
    if (PHASE_RANK[pa] < PHASE_RANK[pb]) {
        say('the register left the state');
        return;
    }
    const rb = storedRecognitionOf(before), ra = storedRecognitionOf(after);
    if (ra === null)
        return;
    // where the register has a mapping to hand over, now or later, the duty that does it stands. A rule of the
    // commit: a state the version before wrote holds a mapping taken on and no duty, and stays as it is until a
    // commit writes the register or the tick takes it up; no commit makes such a state or ends the duty on one
    const bare = (s) => nextHandOver(s, s.lastWhen) !== null && !Object.hasOwn(s.duties, RECOGNITION_DUTY);
    if (rb === null) {
        // the register begins: empty on a fresh state, or as the start the state before gives
        // (trust/recognition-start.ts). What is read without keys is compared: the tuples, the candidate lists as
        // the tuples keep them (one that keeps none has none here), the chained pairs and their heads, the tuples
        // gone, and which tuples' kept probes are named (the names themselves only the keys say). Nothing is united
        // or acknowledged by the start, and no relationship, contact or tuple is written by it
        if (bare(after))
            say('the register has a mapping to hand over and no duty stands for it');
        const fa = ra.register.facts;
        if (fa.united.length || fa.acknowledged.length)
            say('the register began with a pair united or acknowledged');
        if (![before.relationships, before.contacts, before.outbox, before.effects, before.duties].some((x) => Object.keys(x).length > 0))
            return;
        const start = carriedFacts(before, fa.probes);
        if (start === null) {
            say('the register began on a state it cannot be the start of (the probes it names are not those the state keeps)');
            return;
        }
        for (const k of ['tuples', 'candidates', 'probes', 'chained', 'chainHeads', 'gone'])
            if (jcs(start[k]) !== jcs(fa[k]))
                say(`the register began with other ${k} than the state before gives`);
        if (jcs(Object.keys(ra.anchors).sort()) !== jcs(start.tuples))
            say('the register began without the own anchor of every tuple, or with one of a tuple it does not hold');
        if (after.relationships !== before.relationships && jcs(after.relationships) !== jcs(before.relationships))
            say('the start of the register wrote a relationship');
        if (after.contacts !== before.contacts && jcs(after.contacts) !== jcs(before.contacts))
            say('the start of the register wrote a contact');
        // the mapping over every chained pair whose two tuples have their keys is taken on (R12), and the probe goes
        // out once more on exactly the heads the rule names for it, each from the sequence above the tuple's: a
        // duty that named a lower one would be ended by the acknowledgement of a probe sent before
        if (jcs(Object.keys(ra.anchors).sort()) === jcs(start.tuples)) {
            const up = withUpgrade(start);
            for (const p of Object.keys(up.owed))
                if (!Object.hasOwn(fa.owed, p))
                    say(`the register began without the mapping over ${p} taken on`);
            const again = new Set(reprobes(up, termsFor(before, ra.anchors).above));
            for (const t of Object.values(before.relationships).flatMap((r) => r.tuples)) {
                const id = `continuity:probe:${t.ownPairLabel}`;
                const d = Object.hasOwn(after.duties, id) ? after.duties[id] : undefined;
                // (a duty of a version this library does not know stands as it was, whatever it says: the duties rule)
                if (d !== undefined && !isKnownDuty(d))
                    continue;
                const from = d?.from;
                const want = again.has(t.ownPairLabel) ? (big(t.probeOut.seq) + 1n).toString() : undefined;
                if (from !== want)
                    say(`${id}: the probe goes out once more from ${from ?? 'nowhere'}, and the start names ${want ?? 'no such probe'}`);
                // and the duty is the probe duty of that tuple in its relationship
                const c = d;
                if (want !== undefined && from === want && (c.step !== 'probe' || c.tuple !== t.ownPairLabel || after.relationships[c.relId]?.activeHead !== t.ownPairLabel))
                    say(`${id}: the probe that goes out once more is not the probe duty of the head ${t.ownPairLabel}`);
            }
            // nothing is taken on beyond that: a chained pair, or a hit of a kept probe by the rule
            const may = withHits(up, termsFor(before, ra.anchors).above).owed;
            for (const p of Object.keys(fa.owed))
                if (!Object.hasOwn(may, p))
                    say(`the register began with the mapping over ${p} taken on, which is no chained pair and no hit`);
        }
        // the start writes no duty but its own: one the codec does not know (another version of a known kind, a
        // module's kind) stands after it as it was. A rule of this commit alone: a module's handler rewrites its own
        for (const d of Object.values(before.duties))
            if (!isKnownDuty(d) && Object.hasOwn(after.duties, d.id) && jcs(after.duties[d.id]) !== jcs(d))
                say(`${d.id}: a duty the start does not know was rewritten by it`);
        // the earlier rule's machine ends in this commit: no duty of its mapping stands, and none of its mappings is
        // still under way
        if (Object.values(after.duties).some((d) => isKnownDuty(d) && d.kind === 'continuity' && d.step === 'mapping'))
            say('the register began and a duty of the mapping 0.1 stands');
        for (const [d, it] of Object.entries(after.outbox))
            if (it.type === CONTINUITY_MAPPING_TYPE && triasOf(it) !== 'delivered' && triasOf(it) !== 'failed')
                say(`the register began and the mapping 0.1 ${d} is still under way`);
        return;
    }
    if (bare(after) && !(bare(before) && jcs(rb.register) === jcs(ra.register)))
        say('the register has a mapping to hand over and no duty stands for it');
    // a departure (R15): the tuples of the relationships that left the state by this act are gone from the register,
    // with everything that names one of them, and the register is otherwise exactly what it was: what `departed`
    // gives for those tuples, read from the state before. Only the act `trust.depart` takes a tuple from the register
    const lost = departedLabels(before, after);
    if (lost.length && op.kind === 'act' && op.command === 'trust.depart') {
        // read from the state before: whole relationships left, and they are the ones the act says it let go
        const went = [];
        for (const r of Object.values(before.relationships)) {
            const n = r.tuples.filter((t) => lost.includes(t.ownPairLabel)).length;
            if (n > 0 && n < r.tuples.length)
                say(`the departure took ${n} of the ${r.tuples.length} tuples of ${r.id}: a relationship leaves whole`);
            if (n > 0)
                went.push(r.id);
        }
        const named = (op.events ?? []).filter((e) => e.type === 'contact.departed').flatMap((e) => e.relationshipIds).filter((id) => Object.hasOwn(before.relationships, id) && before.relationships[id].tuples.length > 0);
        if (jcs(went.sort(cmp)) !== jcs([...new Set(named)].sort(cmp)))
            say(`the relationships that lost their tuples are ${jcs(went)}, the act let ${jcs([...new Set(named)].sort(cmp))} go`);
        const want = departed(rb.register, lost);
        if (jcs(ra.register) !== jcs(want.register))
            say(`the register after the departure of ${jcs(lost)} is not the register before without them`);
        const anchors = Object.fromEntries(Object.entries(rb.anchors).filter(([t]) => !lost.includes(t)));
        if (jcs(ra.anchors) !== jcs(anchors))
            say('the own anchors after a departure are not those before without the tuples that left');
        // what the pairs that went had under way is ended in this commit
        for (const d of want.docs) {
            const it = Object.hasOwn(after.outbox, d) ? after.outbox[d] : undefined;
            if (it !== undefined && it.type === CONTINUITY_MAPPING_2_TYPE && triasOf(it) !== 'delivered' && triasOf(it) !== 'failed')
                say(`the mapping ${d} of a pair that left is still under way`);
        }
        return;
    }
    const fb = rb.register.facts, fa = ra.register.facts;
    const was = new Set(fb.tuples), now = new Set(fa.tuples);
    for (const t of was)
        if (!now.has(t))
            say(`${t} left the register`);
    // every group of before lies within one group of after; where two of before are one after, a pair across
    // them is united now and was not
    const groupOf = new Map();
    recognitionGroups(fa).forEach((g, i) => { for (const t of g)
        groupOf.set(t, i); });
    const gb = recognitionGroups(fb);
    for (const g of gb)
        if (new Set(g.map((t) => groupOf.get(t))).size > 1)
            say(`the group ${jcs(g)} split`);
    const fresh = fa.united.filter((p) => !fb.united.includes(p));
    // a pair once united stays united, and one commit unites one pair: a document verified is one mapping
    for (const p of fb.united)
        if (!fa.united.includes(p))
            say(`${p} was united and is not any more`);
    if (fresh.length > 1)
        say(`${jcs(fresh)} were united in one commit: one mapping unites one pair`);
    const indexBefore = new Map();
    gb.forEach((g, i) => { for (const t of g)
        indexBefore.set(t, i); });
    const joined = new Set(fresh.map((p) => pairTuples(p).map((t) => indexBefore.get(t)).sort().join('+')));
    for (let i = 0; i < gb.length; i++) {
        for (let j = i + 1; j < gb.length; j++) {
            if (groupOf.get(gb[i][0]) !== groupOf.get(gb[j][0]))
                continue;
            // joined directly, or through groups joined directly in this commit
            const seen = new Set([i]), todo = [i];
            while (todo.length) {
                const x = todo.pop();
                for (let y = 0; y < gb.length; y++)
                    if (!seen.has(y) && joined.has([x, y].sort().join('+'))) {
                        seen.add(y);
                        todo.push(y);
                    }
            }
            if (!seen.has(j))
                say(`the groups ${jcs(gb[i])} and ${jcs(gb[j])} are one, and no pair over them was verified in this commit`);
        }
    }
    for (const [t, a] of Object.entries(rb.anchors))
        if (ra.anchors[t] !== a)
            say(`the own anchor of ${t} changed`);
    for (const [p, r] of Object.entries(rb.register.pairs)) {
        if (r.closed === null)
            continue;
        const a = Object.hasOwn(ra.register.pairs, p) ? ra.register.pairs[p].closed : undefined;
        if (!a || a.at !== r.closed.at || a.why !== r.closed.why)
            say(`${p}: its record ended ${r.closed.why} at ${r.closed.at}, and says otherwise now`);
    }
}
/** The relationships that stand behind more than one entry (2145). */
function sharedRelationships(state) {
    const seen = new Set(), shared = new Set();
    for (const c of Object.values(state.contacts))
        for (const id of c.relIds) {
            if (seen.has(id))
                shared.add(id);
            else
                seen.add(id);
        }
    return shared;
}
/** 6560 for an entry all of whose relationships feed it: it holds a
 *  newest head of its relationships, and none where they hold none.
 *
 *  As a rule of every state this holds only for an entry none of whose
 *  relationships stands behind another entry too (2145). The entry such a
 *  relationship feeds follows its leading tuple (2146), and a head that
 *  moves without a verification (trust/unite.ts lead) leaves every entry
 *  the anchor head verified for it: the entry it feeds from then on may
 *  hold an older head, one that follows the relationship's, one that
 *  neither follows nor precedes it, or none, and no single state says
 *  which of these is right. For those entries the rule is one of a commit
 *  (transitionViolations): an entry whose anchor head a commit changes
 *  holds a newest head of its relationships after it. */
function headViolations(v, state, c) {
    const all = entryRelationships(state, c);
    const rels = feeding(state, c);
    if (all.length !== rels.length || all.length !== c.relIds.length)
        return;
    const newest = newestHeads(rels);
    if (!newest.length ? c.anchorHead !== null : (c.anchorHead === null || !newest.includes(c.anchorHead))) {
        v.push({ invariant: 'head', detail: `${c.id}: anchor head ${c.anchorHead} is not among the newest heads ${jcs(newest)} of its relationships` });
    }
}
// ── one commit ─────────────────────────────────────────────────────────
const superset = (after, before) => {
    const a = new Set(after);
    return before.filter((x) => !a.has(x));
};
/** Every tuple by its own pair label (labels are unique per holder). */
const tuplesByLabel = (state) => {
    const m = new Map();
    for (const r of Object.values(state.relationships))
        for (const t of r.tuples)
            m.set(t.ownPairLabel, t);
    return m;
};
/** Two kept probes are the same: sequence, time and every blinded value (compared one by one; no text of
 *  the whole list is built per commit). */
const sameKept = (x, y) => x === y || (x.probe === y.probe && x.at === y.at && x.blinded.length === y.blinded.length && x.blinded.every((e, i) => e === y.blinded[i]));
const dueOf = (d) => (Number.isSafeInteger(d.dueAt) ? d.dueAt : 0);
/** What a tuple new in this commit carries beyond fresh state (6250). */
function freshViolations(t) {
    const out = [];
    const seqOutFresh = (o) => o.lastSalt === '0' && o.hwm === '0' && !o.exhausted && o.snapshotDigest === null && Object.keys(o.inflight).length === 0;
    const seqInFresh = (i) => i.hwm === '0' && i.lowerBound === '0' && i.assembly === null && (i.accepted ?? null) === null;
    if (!seqOutFresh(t.starOut))
        out.push('starOut');
    if (!seqOutFresh(t.groupStarOut))
        out.push('groupStarOut');
    if (!seqInFresh(t.starIn))
        out.push('starIn');
    if (!seqInFresh(t.groupStarIn))
        out.push('groupStarIn');
    if (!seqInFresh(t.probeIn) || t.probeIn.kept !== null)
        out.push('probeIn');
    // opened without a list of its candidates: they follow from the holder's openings (`openingsTransition`)
    if (t.candidates !== undefined)
        out.push('candidates');
    if (t.probeOut.seq !== '0' || Object.keys(t.probeOut.inflight).length || t.probeOut.done)
        out.push('probeOut');
    if (t.mappingOut.rev !== '0' || t.mappingOut.body !== null)
        out.push('mappingOut');
    if (t.mappingIn.rev !== '0' || t.mappingIn.body !== null)
        out.push('mappingIn');
    if (t.continuityOut.rev !== '0' || t.continuityOut.body !== null)
        out.push('continuityOut');
    if (t.continuityIn.rev !== '0' || t.continuityIn.body !== null)
        out.push('continuityIn');
    if (t.profileIn.rev !== '0' || t.profileIn.body !== null)
        out.push('profileIn');
    if (t.profileOut.rev !== '0')
        out.push('profileOut');
    if (t.deactivated)
        out.push('deactivated');
    return out;
}
/**
 * 2120, 2190: a position once assigned stays with its entry. Every
 * position held before is held after, unless its entry merged into one at
 * an earlier position or left the state; a position new in this commit
 * lies at or above the old nextPos (never reused); nextPos never falls.
 */
function positionViolations(v, before, after) {
    if (big(after.entryOrder.nextPos) < big(before.entryOrder.nextPos))
        v.push({ invariant: 'positions', detail: `nextPos fell ${before.entryOrder.nextPos} → ${after.entryOrder.nextPos}` });
    const holder = new Map(Object.values(after.contacts).filter((c) => c.pos !== null).map((c) => [c.pos, c]));
    const had = new Set(Object.values(before.contacts).map((c) => c.pos).filter((p) => p !== null));
    for (const c of Object.values(before.contacts)) {
        if (c.pos === null)
            continue;
        const x = findContact(after, c.id);
        const y = holder.get(c.pos);
        if (y !== undefined) {
            // held by the same entry: the one c.id resolves to, or what remains of
            // c's entry under another identity (2100: a rename; 2080: a split whose
            // leaver took c.id, the remaining relationships keeping the position)
            if (x !== undefined && x !== y && !y.relIds.every((id) => c.relIds.includes(id)))
                v.push({ invariant: 'positions', detail: `${c.id}: position ${c.pos} moved to ${y.id}` });
            continue;
        }
        if (x !== undefined && !(x.pos !== null && big(x.pos) < big(c.pos) && !Object.hasOwn(after.contacts, c.id))) {
            v.push({ invariant: 'positions', detail: `${c.id}: position ${c.pos} changed to ${x.pos}` });
        }
    }
    const held = holder.keys();
    for (const p of held)
        if (!had.has(p) && big(p) < big(before.entryOrder.nextPos))
            v.push({ invariant: 'positions', detail: `position ${p} assigned again (nextPos was ${before.entryOrder.nextPos})` });
}
/** The relationships taken in by this commit (live before, a husk after),
 *  each with the way it went: the relationship it was taken into, the one
 *  that one was taken into in the same commit, and so on to the one it
 *  ended in (the last). Every check that reads what a union carried over
 *  asks here: what a relationship carried went along its way and nowhere
 *  else. */
function takenIn(before, after) {
    const step = new Map();
    for (const r of Object.values(after.relationships)) {
        if (r.chainedInto !== null && Object.hasOwn(before.relationships, r.id) && before.relationships[r.id].chainedInto === null)
            step.set(r.id, r.chainedInto);
    }
    const out = new Map();
    for (const id of step.keys()) {
        const way = [];
        const seen = new Set([id]);
        for (let at = step.get(id); at !== undefined && !seen.has(at); at = step.get(at)) {
            seen.add(at);
            way.push(at);
        }
        out.set(id, way);
    }
    return out;
}
/**
 * 2180: entryOrder.heads only appends, except that a departed relationship
 * leaves it and a relationship that took another in stands where the one
 * whose head leads it stood (a chain append: in the appended relationship's
 * place); the other's place leaves.
 */
function headsViolations(v, before, after) {
    const into = takenIn(before, after);
    const endOf = (id) => into.get(id)?.at(-1) ?? id;
    const chains = new Set([...into.keys()].map(endOf));
    // of those that became one, the place that stays is that of the one whose
    // head leads the result; every other place leaves
    const left = new Set();
    const stays = new Map();
    for (const end of chains) {
        const led = after.relationships[end]?.activeHead;
        const members = [end, ...[...into.keys()].filter((h) => endOf(h) === end)];
        const keeper = members.find((m) => Object.hasOwn(before.relationships, m) && before.relationships[m].activeHead === led) ?? end;
        for (const m of members)
            if (m !== keeper)
                left.add(m);
        stays.set(keeper, end);
    }
    const inAfter = new Set(after.entryOrder.heads);
    const inBefore = new Set(before.entryOrder.heads);
    const kept = before.entryOrder.heads.filter((id) => !left.has(id)).map((id) => stays.get(id) ?? id).filter((id) => inAfter.has(id));
    const a = after.entryOrder.heads;
    const added = a.slice(kept.length);
    if (jcs(a.slice(0, kept.length)) !== jcs(kept) || added.some((id) => inBefore.has(id) && !chains.has(id))) {
        v.push({ invariant: 'positions', detail: `entryOrder.heads ${jcs(before.entryOrder.heads)} → ${jcs(a)} is no append (2180)` });
    }
}
/** Whether a rule lets duty `d` of `before` be gone after the commit `op` (see the header). */
export function dutyDrops(before, after, d, op) {
    // (a) a registered handler ran it (only a kind the engine registers runs)
    if (op.kind === 'resume' && (op.fulfilled ?? []).includes(d.id))
        return true;
    if (!isKnownDuty(d))
        return false; // otherwise never, on any operation
    if (d.kind === 'intro-ack')
        return false; // only its handler's run ends it
    // (f) the rotation's step 2 completed in this commit (the act's own path)
    if (d.kind === 'rotation') {
        const id = d.rotationId;
        return !Object.hasOwn(after.rotations, id) && after.register.community !== null && before.register.community !== null &&
            big(after.register.community.head) === big(before.register.community.head) + 1n;
    }
    const relId = d.relId;
    const relGone = !Object.hasOwn(after.relationships, relId) || isHusk(after.relationships[relId]);
    if (d.kind === 'merge')
        return false;
    if (relGone)
        return true; // (b) departed, moved
    if (d.kind === 'continuity') {
        // (g) the duty of a mapping 0.1, in the commit that ends the earlier rule, and in the settling of a state
        // whose start is pending
        if (d.step === 'mapping' && settles(before, op))
            return true;
        // (e) on receive, by the end of its own step only
        if (op.kind !== 'receive')
            return false;
        const label = d.tuple;
        const tb = tuplesByLabel(before).get(label), ta = tuplesByLabel(after).get(label);
        if (!tb || !ta)
            return false;
        const ref = op.ref;
        if (d.step === 'probe') {
            // 6830: the ack that completes an in-flight probe, done set in this commit; where the probe goes out
            // once more (`from`), a probe of that sequence or above, on a tuple that may have completed one before
            const from = d.from;
            if ((from === undefined && tb.probeOut.done) || !ta.probeOut.done || ref === undefined)
                return false;
            return Object.entries(tb.probeOut.inflight).some(([s, e]) => (from === undefined || big(s) >= big(from)) && e.digests.includes(ref) && e.digests.every((x) => x === ref || e.acked.includes(x)));
        }
        // 6850: the current issuance answered, aligned in this commit — by the
        // ack of one of its own documents, or by a continuity mapping on the tuple
        if (tb.continuityOut.aligned || !ta.continuityOut.aligned)
            return false;
        if (ref !== undefined)
            return tb.continuityOut.sent.includes(ref) && before.outbox[ref]?.type === CONTINUITY_MAPPING_TYPE;
        return op.type === CONTINUITY_MAPPING_TYPE && op.rkid === tb.rkid;
    }
    const cls = classOfDuty(d);
    if (cls === null)
        return false;
    const e = entryOf(after, after.relationships[relId]);
    if (e !== undefined && !classOnToward(e, cls))
        return true; // (b) 6410
    // (c) merged into one of its kind on the same relationship, urgency kept
    const same = Object.values(after.duties).filter((x) => x.kind === d.kind && owedOn(x, relId, cls));
    if (d.kind === 'reissue-mapping') {
        const waits = d.awaitHead;
        if (same.some((x) => dueOf(x) <= dueOf(d) && (waits !== null || x.awaitHead === null)))
            return true;
    }
    if (d.kind === 'profile' && same.some((x) => BigInt(x.rev) >= BigInt(d.rev)))
        return true;
    // (d) the profile went out on the relationship in this commit: its
    // revision rose there, or a profile duty owed there was fulfilled
    if (cls === 'profile') {
        const was = before.relationships[relId], now = after.relationships[relId];
        const head = now.tuples.find((x) => x.ownPairLabel === now.activeHead);
        const prior = was?.tuples.find((x) => x.ownPairLabel === now.activeHead);
        if (head && prior && big(head.profileOut.rev) > big(prior.profileOut.rev))
            return true;
        if (op.kind === 'resume' && (op.fulfilled ?? []).some((id) => Object.hasOwn(before.duties, id) && owedOn(before.duties[id], relId, 'profile')))
            return true;
    }
    // (d) the anchor mapping went out on the relationship in this commit
    if (cls === 'anchorMapping') {
        const was = before.relationships[relId], now = after.relationships[relId];
        const head = now.tuples.find((x) => x.ownPairLabel === now.activeHead);
        const prior = was?.tuples.find((x) => x.ownPairLabel === now.activeHead);
        if (head && prior && big(head.mappingOut.rev) > big(prior.mappingOut.rev))
            return true;
    }
    return false;
}
const viewOf = (views, digest) => (Object.hasOwn(views, digest) ? views[digest] : undefined);
/** A star view renamed only (2100, 2140): the same anchor heads, members renamed. */
const renamedOnlyRead = (a, b) => {
    const heads = (x) => jcs(x.map((y) => y.head ?? null).sort());
    return a.length === b.length && a.every((y) => y.head !== undefined) && heads(a) === heads(b);
};
// A view is shared by every tuple and salt that names it: what the check reads of one (its digest, whether it is
// another renamed) is read once per view, not once per sender side. Only of a frozen view, which cannot have
// changed since (the engine's states are frozen); any other is read every time.
const deepFrozen = (view) => Object.isFrozen(view) && view.every((y) => Object.isFrozen(y));
const DIGESTS = new WeakMap();
const digestOnce = (view) => {
    if (!deepFrozen(view))
        return viewDigest(view);
    let d = DIGESTS.get(view);
    if (d === undefined) {
        d = viewDigest(view);
        DIGESTS.set(view, d);
    }
    return d;
};
const RENAMED = new WeakMap();
const renamedOnly = (a, b) => {
    if (!deepFrozen(a) || !deepFrozen(b))
        return renamedOnlyRead(a, b);
    let m = RENAMED.get(a);
    if (!m) {
        m = new WeakMap();
        RENAMED.set(a, m);
    }
    let r = m.get(b);
    if (r === undefined) {
        r = renamedOnlyRead(a, b);
        m.set(b, r);
    }
    return r;
};
/**
 * One reconciled sequence's sender side over a commit (5110, 5130, 5660,
 * 5670, 5680): lastSalt, hwm and exhausted never fall back; a salt is
 * issued once, with a view that stands under its viewDigest; what was
 * committed under a salt (viewDigest, digests) stays — only `acked`
 * grows, within the digests — except that a rename rewrites the members
 * of the star's views (`renames`), and with them the digest a salt names; an entry leaves only once completed at
 * or below hwm or once none of its documents is in the outbox; the
 * baseline (hwm, snapshotDigest) changes only together, upward,
 * by the ack (`ack`) that completes the in-flight entry of the new hwm,
 * to that entry's view. `viewsBefore`, `viewsAfter`: the artifact's views (`trustViews`).
 */
function seqOutTransition(v, where, b, a, after, ack, renames, viewsBefore, viewsAfter) {
    /** the view under one digest became the view under the other by a rename alone */
    const renamed = (from, to) => {
        const x = viewOf(viewsBefore, from), y = viewOf(viewsAfter, to);
        return renames && x !== undefined && y !== undefined && renamedOnly(y, x);
    };
    if (big(a.lastSalt) < big(b.lastSalt))
        v.push({ invariant: 'salts', detail: `${where}: lastSalt fell ${b.lastSalt} → ${a.lastSalt}` });
    if (b.exhausted && !a.exhausted)
        v.push({ invariant: 'salts', detail: `${where}: exhausted is sticky` });
    if (big(a.hwm) < big(b.hwm))
        v.push({ invariant: 'salts', detail: `${where}: hwm fell ${b.hwm} → ${a.hwm}` });
    for (const [s, e] of Object.entries(a.inflight)) {
        const was = Object.hasOwn(b.inflight, s) ? b.inflight[s] : undefined;
        if (!was) {
            if (big(s) <= big(b.lastSalt))
                v.push({ invariant: 'salts', detail: `${where}: salt ${s} issued again (lastSalt was ${b.lastSalt})` });
            const view = viewOf(viewsAfter, e.viewDigest);
            if (view === undefined || e.viewDigest !== digestOnce(view))
                v.push({ invariant: 'salts', detail: `${where}: salt ${s} issued with a viewDigest not of a view that stands` });
            if (e.acked.length)
                v.push({ invariant: 'salts', detail: `${where}: salt ${s} issued already acked` });
            continue;
        }
        if (jcs(e.digests) !== jcs(was.digests))
            v.push({ invariant: 'salts', detail: `${where}: the documents of salt ${s} changed` });
        if (e.viewDigest !== was.viewDigest && !renamed(was.viewDigest, e.viewDigest))
            v.push({ invariant: 'salts', detail: `${where}: the view of salt ${s} changed` });
        if (was.acked.some((x) => !e.acked.includes(x)) || e.acked.some((x) => !e.digests.includes(x)))
            v.push({ invariant: 'salts', detail: `${where}: acked of salt ${s} shrank or left its digests` });
    }
    for (const [s, e] of Object.entries(b.inflight)) {
        if (Object.hasOwn(a.inflight, s))
            continue;
        if (big(s) > big(a.hwm) && e.digests.some((x) => Object.hasOwn(after.outbox, x)))
            v.push({ invariant: 'salts', detail: `${where}: salt ${s} left in flight above hwm ${a.hwm} with documents still in the outbox` });
    }
    const baseline = a.hwm !== b.hwm || a.snapshotDigest !== b.snapshotDigest;
    if (!baseline)
        return;
    if (a.hwm === b.hwm) {
        // only a rename rewrites the baseline's members, never its heads (2100)
        if (!(a.snapshotDigest !== null && b.snapshotDigest !== null && renamed(b.snapshotDigest, a.snapshotDigest))) {
            v.push({ invariant: 'baseline', detail: `${where}: the baseline changed at hwm ${a.hwm} without a completion (5670, 5680)` });
        }
        return;
    }
    const e = Object.hasOwn(b.inflight, a.hwm) ? b.inflight[a.hwm] : undefined;
    if (!e || ack === undefined || !e.digests.includes(ack) || e.digests.some((x) => x !== ack && !e.acked.includes(x))) {
        v.push({ invariant: 'baseline', detail: `${where}: hwm ${b.hwm} → ${a.hwm} without the ack that completes salt ${a.hwm} (5660)` });
    }
    else if (a.snapshotDigest !== e.viewDigest) {
        v.push({ invariant: 'baseline', detail: `${where}: the baseline at hwm ${a.hwm} is not the view sent under it (5670)` });
    }
}
/** The probe's sender side over a commit (6680, 6830): seq never falls; a
 *  probe's documents stay, `acked` grows within them; `done` is sticky and
 *  set only by the ack completing an in-flight probe, which empties the
 *  in-flight set (also on a tuple done before, whose probe went out once
 *  more); otherwise an entry leaves only with its documents gone from the
 *  outbox. */
function probeTransition(v, where, b, a, after, ack) {
    if (big(a.seq) < big(b.seq))
        v.push({ invariant: 'salts', detail: `${where}: probe seq fell` });
    if (b.done && !a.done)
        v.push({ invariant: 'baseline', detail: `${where}: probe done is sticky` });
    const byAck = Object.values(b.inflight).some((e) => ack !== undefined && e.digests.includes(ack) && e.digests.every((x) => x === ack || e.acked.includes(x)));
    if (!b.done && a.done && !byAck)
        v.push({ invariant: 'baseline', detail: `${where}: probe done without the ack completing one (6830)` });
    // the in-flight set is emptied where the tuple came to be done (said above where no ack completed one), and
    // where an ack completes a probe on a tuple done before, whose probe went out once more
    const completed = a.done && (!b.done || byAck);
    for (const [s, e] of Object.entries(a.inflight)) {
        const was = Object.hasOwn(b.inflight, s) ? b.inflight[s] : undefined;
        if (!was) {
            if (big(s) <= big(b.seq))
                v.push({ invariant: 'salts', detail: `${where}: probe ${s} issued again` });
            continue;
        }
        if (jcs(e.digests) !== jcs(was.digests))
            v.push({ invariant: 'salts', detail: `${where}: the documents of probe ${s} changed` });
        if (was.acked.some((x) => !e.acked.includes(x)) || e.acked.some((x) => !e.digests.includes(x)))
            v.push({ invariant: 'salts', detail: `${where}: acked of probe ${s} shrank or left its digests` });
    }
    if (completed)
        return;
    for (const [s, e] of Object.entries(b.inflight)) {
        if (!Object.hasOwn(a.inflight, s) && e.digests.some((x) => Object.hasOwn(after.outbox, x)))
            v.push({ invariant: 'salts', detail: `${where}: probe ${s} left in flight with documents still in the outbox` });
    }
}
function seqInTransition(v, where, b, a) {
    if (big(a.hwm) < big(b.hwm))
        v.push({ invariant: 'salts', detail: `${where}: received hwm fell ${b.hwm} → ${a.hwm}` });
    if (big(a.lowerBound) < big(b.lowerBound))
        v.push({ invariant: 'salts', detail: `${where}: lowerBound fell ${b.lowerBound} → ${a.lowerBound}` });
}
/** The invariants of one commit from `before` to `after` by `op` (see the header). */
export function transitionViolations(before, after, op) {
    const v = [];
    recognitionTransition(v, before, after, op);
    openingsTransition(v, before, after);
    // 6560 behind a relationship two entries share (2145): an anchor head set in this commit is a newest head of
    // the entry's relationships (the state rule does not read these entries, see headViolations)
    {
        const shared = sharedRelationships(after);
        for (const c of Object.values(after.contacts)) {
            const was = Object.hasOwn(before.contacts, c.id) ? before.contacts[c.id] : undefined;
            if (was && was.anchorHead !== c.anchorHead && c.relIds.some((id) => shared.has(id)))
                headViolations(v, after, c);
        }
    }
    // the encounter (5.3, 5.5, 5.6): records only grow and a credential once
    // held in a direction stays; a challenge leaves only into a record or aged
    for (const [own, r] of Object.entries(before.encounter.records)) {
        const a = after.encounter.records[own];
        if (!a) {
            v.push({ invariant: 'encounter', detail: `record ${own} removed` });
            continue;
        }
        for (const dir of ['in', 'out']) {
            if (r[dir] !== null && (a[dir] === null || a[dir].digest !== r[dir].digest))
                v.push({ invariant: 'encounter', detail: `record ${own}: the ${dir} credential changed (5.6 step 8, 5660)` });
        }
    }
    for (const [value, c] of Object.entries(before.encounter.challenges)) {
        if (Object.hasOwn(after.encounter.challenges, value) || Object.hasOwn(after.encounter.records, value))
            continue;
        if (!challengeAged(c.tCh, after.lastWhen))
            v.push({ invariant: 'encounter', detail: `challenge ${value} left neither recorded nor aged (5290)` });
    }
    // introduction acts leave only past their absolute lifetime (8310)
    for (const [k, a] of Object.entries(before.encounter.introductions)) {
        if (!Object.hasOwn(after.encounter.introductions, k) && after.lastWhen < a.issuedAt + ACT_EXPIRY + ACT_SKEW)
            v.push({ invariant: 'introductions', detail: `${k} discarded before its lifetime ended` });
    }
    // the record of surfaced invitations and the register of declined ones
    // only grow, for the life of the holder (RLTP-MT-3130, RLTP-MSG-6310)
    for (const [what, b, a] of [['surfaced', before.joining.surfaced, after.joining.surfaced], ['declined', before.joining.declined, after.joining.declined]]) {
        const gone = superset(a, b);
        if (gone.length)
            v.push({ invariant: 'messages', detail: `joining.${what} lost ${jcs(gone)}` });
    }
    // the completion record (Message Tasks 4.4): an entry never changes its
    // body digest and leaves only by tick (4340); the inbox (4.5): an entry
    // arises only in a unique receive, with its record entry, and leaves only
    // by the application's take-over (4420)
    for (const [label, rec] of Object.entries(before.messages.records)) {
        for (const [mid, e] of Object.entries(rec)) {
            const x = after.messages.records[label]?.[mid];
            if (x === undefined) {
                // only tick, after sentAt + H on the mark it writes, or with its tuple deactivated or gone (4340)
                const t = Object.values(after.relationships).flatMap((r) => r.tuples).find((u) => u.ownPairLabel === label);
                if (op.kind !== 'tick')
                    v.push({ invariant: 'messages', detail: `record ${label} ${mid} deleted by ${op.kind}` });
                else if (!(e.sentAt + MESSAGE_LIFETIME_MS < after.lastWhen) && t !== undefined && !t.deactivated)
                    v.push({ invariant: 'messages', detail: `record ${label} ${mid} deleted before sentAt + H, its tuple live` });
                continue;
            }
            if (x.bodyDigest !== e.bodyDigest || x.sentAt !== e.sentAt)
                v.push({ invariant: 'messages', detail: `record ${label} ${mid} changed` });
        }
    }
    for (const [id, e] of Object.entries(after.messages.inbox)) {
        if (Object.hasOwn(before.messages.inbox, id))
            continue;
        if (op.kind !== 'receive' || op.disposition !== 'unique' || op.digest !== id)
            v.push({ invariant: 'messages', detail: `inbox entry ${id} arose by ${op.kind}` });
        if (after.messages.records[e.tuple]?.[e.mid] === undefined)
            v.push({ invariant: 'messages', detail: `inbox entry ${id} without its record entry` });
    }
    for (const id of Object.keys(before.messages.inbox)) {
        if (!Object.hasOwn(after.messages.inbox, id) && !(op.kind === 'act' && op.command === 'message.take'))
            v.push({ invariant: 'messages', detail: `inbox entry ${id} left by ${op.kind}` });
    }
    // a block changes only by the block act, a merge (6030) or a departure
    // that removes its relationship
    for (const r of before.messages.blocked) {
        if (!after.messages.blocked.includes(r) && Object.hasOwn(after.relationships, r) && !(op.kind === 'act' && op.command === 'message.block'))
            v.push({ invariant: 'messages', detail: `the block of ${r} cleared by ${op.kind}` });
    }
    for (const r of after.messages.blocked) {
        if (before.messages.blocked.includes(r) || (op.kind === 'act' && (op.command === 'message.block' || op.command === 'trust.merge')) || op.kind === 'resume')
            continue;
        // a union: a relationship takes the block of one it took in (6030); a
        // blocked relationship hands its block to every relationship on its
        // way through the unions of the commit, and to no other
        const absorbed = [...takenIn(before, after)].some(([h, way]) => way.includes(r) && before.messages.blocked.includes(h));
        if (!absorbed)
            v.push({ invariant: 'messages', detail: `the block of ${r} set by ${op.kind}` });
    }
    // a held group stays; a member stays on the holder's roster unless the
    // log holds its member.leave (access stage 1: removal is not built), or
    // the holder's own standing ended (left, void) or was a joining display
    for (const [id, g] of Object.entries(before.groups)) {
        const ga = after.groups[id];
        if (!ga) {
            v.push({ invariant: 'groups', detail: `group ${id} left` });
            continue;
        }
        if (g.phase !== 'member' || ga.phase !== 'member')
            continue;
        const left = new Set(Object.values(ga.log?.accepted ?? {}).filter((e) => e.op === 'member.leave').map((e) => e.author));
        for (const m of Object.keys(g.roster))
            if (!Object.hasOwn(ga.roster, m) && !left.has(m))
                v.push({ invariant: 'groups', detail: `${id}: member ${m} left the roster` });
    }
    if (big(after.commitSeq) !== big(before.commitSeq) + 1n)
        v.push({ invariant: 'commitSeq', detail: `commitSeq ${before.commitSeq} → ${after.commitSeq}` });
    if (after.lastWhen < before.lastWhen)
        v.push({ invariant: 'commitSeq', detail: `lastWhen fell ${before.lastWhen} → ${after.lastWhen}` });
    // the register (Identity §2): monotone sets
    const rb = before.register, ra = after.register;
    const lost = (what, xs) => { if (xs.length)
        v.push({ invariant: 'register', detail: `${what} lost ${jcs(xs)}` }); };
    lost('labels', superset(ra.labels, rb.labels));
    lost('pairNonces', Object.keys(rb.pairNonces).filter((k) => ra.pairNonces[k] !== rb.pairNonces[k]));
    for (const [k, list] of Object.entries(rb.carriers))
        lost(`carriers ${k}`, superset((ra.carriers[k] ?? []).map((x) => jcs(x)), list.map((x) => jcs(x))));
    lost('device names', superset(ra.devices.names, rb.devices.names));
    lost('device revocations', superset(ra.devices.revoked, rb.devices.revoked));
    if (rb.community !== null && (ra.community === null || ra.community.genesis !== rb.community.genesis || big(ra.community.head) < big(rb.community.head))) {
        v.push({ invariant: 'register', detail: 'the community lost its genesis or its head fell' });
    }
    if (ra.lineage.length < rb.lineage.length || jcs(ra.lineage.slice(0, rb.lineage.length)) !== jcs(rb.lineage))
        v.push({ invariant: 'register', detail: 'the lineage did not only extend' });
    // a revoked name is never given again (Identity §5.5)
    // a revoked name is never given again (§5.5): no device.added names one
    if (op.kind === 'act') {
        for (const e of op.events ?? [])
            if (e.type === 'device.added' && rb.devices.revoked.includes(e.name))
                v.push({ invariant: 'register', detail: `device name ${e.name} given again after its revocation` });
    }
    // the head moves by one generation at a time, with one lineage element,
    // onto a label persisted in an earlier commit (6360, Identity §5.4)
    if (rb.community !== null && ra.community !== null && ra.community.head !== rb.community.head) {
        const g = big(ra.community.head);
        if (g !== big(rb.community.head) + 1n || ra.lineage.length !== rb.lineage.length + 1)
            v.push({ invariant: 'register', detail: `the head moved ${rb.community.head} → ${ra.community.head} with ${ra.lineage.length - rb.lineage.length} lineage elements` });
        if (!rb.labels.includes(communityLabel(ra.community.genesis, Number(g))))
            v.push({ invariant: 'register', detail: `the head moved to generation ${ra.community.head} whose label was not persisted before (6360)` });
    }
    // the own profile's one counter never falls, and its content changes only with it (6450)
    if (big(after.profile.revision) < big(before.profile.revision))
        v.push({ invariant: 'profile', detail: `the profile revision fell ${before.profile.revision} → ${after.profile.revision}` });
    else if (after.profile.revision === before.profile.revision && jcs(after.profile.body) !== jcs(before.profile.body))
        v.push({ invariant: 'profile', detail: `the profile changed under revision ${after.profile.revision}` });
    // addresses (Delivery §5)
    lost('tombstones', superset(after.addresses.tombstones, before.addresses.tombstones));
    for (const k of Object.keys(before.addresses.keys)) {
        if (!Object.hasOwn(after.addresses.keys, k) && !after.addresses.tombstones.includes(k) && !before.addresses.keys[k].label.startsWith('group/'))
            v.push({ invariant: 'addresses', detail: `${k} left without a tombstone` });
    }
    // salts, baselines and revisions, per tuple label; the acked document
    // of a delivery-ack, and whether the operation may rename (2100, 2140)
    const ack = op.kind === 'receive' ? op.ref : undefined;
    const renames = op.kind === 'receive' || op.kind === 'resume' || (op.kind === 'act' && (op.command === 'trust.merge' || op.command === 'trust.depart'));
    const tb = tuplesByLabel(before);
    for (const [label, a] of tuplesByLabel(after)) {
        const b = tb.get(label);
        if (!b)
            continue;
        seqOutTransition(v, `${label} starOut`, b.starOut, a.starOut, after, ack, renames, before.trustViews.star, after.trustViews.star);
        seqOutTransition(v, `${label} groupStarOut`, b.groupStarOut, a.groupStarOut, after, ack, false, before.trustViews.groupStar, after.trustViews.groupStar);
        probeTransition(v, `${label} probeOut`, b.probeOut, a.probeOut, after, ack);
        seqInTransition(v, `${label} starIn`, b.starIn, a.starIn);
        seqInTransition(v, `${label} groupStarIn`, b.groupStarIn, a.groupStarIn);
        seqInTransition(v, `${label} probeIn`, b.probeIn, a.probeIn);
        // what a tuple keeps for recognition is never taken back: the candidates stay as opened, a kept probe is
        // replaced only by one that completed after it
        if (JSON.stringify(a.candidates ?? null) !== JSON.stringify(b.candidates ?? null))
            v.push({ invariant: 'tuples', detail: `${label}: the candidates as opened changed` });
        if (b.probeIn.kept !== null && a.probeIn.kept !== null && big(a.probeIn.kept.probe) < big(b.probeIn.kept.probe))
            v.push({ invariant: 'salts', detail: `${label}: the kept probe fell` });
        // it leaves with a tick after its time (trust/continuity.ts retainKept), or with the tick that makes the
        // tuple's address key a tombstone and counts the tuple as gone in the register (a holder that keeps one,
        // trust/recognition-wire.ts withReleased), and by nothing else
        const keyFell = Object.hasOwn(before.addresses.keys, b.rkid) && !Object.hasOwn(after.addresses.keys, b.rkid) && after.addresses.tombstones.includes(b.rkid) &&
            storedRecognitionOf(before) !== null && !storedRecognitionOf(before).register.facts.gone.includes(b.ownPairLabel) && storedRecognitionOf(after) !== null && storedRecognitionOf(after).register.facts.gone.includes(b.ownPairLabel);
        if (b.probeIn.kept !== null && a.probeIn.kept === null && !(op.kind === 'tick' && (b.probeIn.kept.at + KEPT_PROBE_MS < after.lastWhen || keyFell)))
            v.push({ invariant: 'salts', detail: `${label}: the kept probe was dropped before its time` });
        // and only a probe that completes in the commit is kept: while the highest completed sequence stands, the
        // kept probe is the one held before, value for value, and one that left does not come back
        if (a.probeIn.kept !== null && a.probeIn.hwm === b.probeIn.hwm) {
            if (b.probeIn.kept === null)
                v.push({ invariant: 'salts', detail: `${label}: a probe is kept that did not complete in this commit` });
            else if (!sameKept(a.probeIn.kept, b.probeIn.kept))
                v.push({ invariant: 'salts', detail: `${label}: the kept probe ${a.probeIn.kept.probe} changed` });
        }
        if (big(a.mappingOut.rev) < big(b.mappingOut.rev))
            v.push({ invariant: 'salts', detail: `${label}: mapping revision fell` });
        if (big(a.continuityOut.rev) < big(b.continuityOut.rev))
            v.push({ invariant: 'salts', detail: `${label}: continuity revision fell` });
        if (big(a.profileOut.rev) < big(b.profileOut.rev))
            v.push({ invariant: 'salts', detail: `${label}: profile revision issued fell` });
        if (big(a.profileOut.rev) > big(after.profile.revision))
            v.push({ invariant: 'salts', detail: `${label}: profile revision ${a.profileOut.rev} issued above the counter ${after.profile.revision} (6450)` });
        if (big(a.profileIn.rev) < big(b.profileIn.rev))
            v.push({ invariant: 'salts', detail: `${label}: the held profile revision fell (6460)` });
    }
    // a new tuple starts with fresh per-tuple state (6250): nothing migrates into it
    for (const r of Object.values(after.relationships)) {
        for (const t of r.tuples) {
            if (tb.has(t.ownPairLabel))
                continue;
            const stale = freshViolations(t);
            if (stale.length)
                v.push({ invariant: 'tuples', detail: `${t.ownPairLabel}: a new tuple carries ${stale.join(', ')} (6250)` });
        }
    }
    // entry positions (2120, 2190) and the creation order of active heads (2180)
    positionViolations(v, before, after);
    headsViolations(v, before, after);
    // bindings and held heads, per relationship (6610, 6150)
    for (const [id, a] of Object.entries(after.relationships)) {
        if (!Object.hasOwn(before.relationships, id) || isHusk(a))
            continue;
        const b = before.relationships[id];
        const chained = a.tuples.length > b.tuples.length;
        if (chained)
            continue;
        for (const [anchor, list] of Object.entries(a.bindings)) {
            if (list.length > 1 && list.length > (b.bindings[anchor]?.length ?? 0))
                v.push({ invariant: 'bindings', detail: `${id}: a second binding for ${anchor} without a chaining` });
        }
        if (b.heldCounterpartHead !== null && a.heldCounterpartHead !== b.heldCounterpartHead &&
            (a.heldCounterpartHead === null || jcs(newestOf([b.heldCounterpartHead, a.heldCounterpartHead], a.links)) !== jcs([a.heldCounterpartHead]))) {
            v.push({ invariant: 'bindings', detail: `${id}: the held head moved ${b.heldCounterpartHead} → ${a.heldCounterpartHead} off its links` });
        }
    }
    // the outbox (Delivery §6.1)
    for (const [digest, it] of Object.entries(after.outbox)) {
        const was = Object.hasOwn(before.outbox, digest) ? before.outbox[digest] : undefined;
        if (!was) {
            if (it.history.length !== 1 || it.history[0].status !== 'submitted')
                v.push({ invariant: 'outbox', detail: `${digest}: a new item starts submitted` });
            // (what another device sent is in the stock, state.own; no item is made of it)
            if (it.adopted === true)
                v.push({ invariant: 'outbox', detail: `${digest}: a new item is adopted` });
            continue;
        }
        // an adopted item stays one, and is never handed out here: no second
        // submission, no retry time, nothing the own transport reports
        if ((it.adopted === true) !== (was.adopted === true))
            v.push({ invariant: 'outbox', detail: `${digest}: adopted changed` });
        if (it.adopted === true && !adoptedStands(it))
            v.push({ invariant: 'outbox', detail: `${digest}: an adopted item was handed out or reported` });
        const n = (x) => x.history.filter((s) => s.status === 'accepted').length;
        if (n(it) > n(was) && op.kind !== 'report')
            v.push({ invariant: 'outbox', detail: `${digest}: accepted without a report (${op.kind})` });
        if (triasOf(was) === 'delivered' && triasOf(it) !== 'delivered')
            v.push({ invariant: 'outbox', detail: `${digest}: stepped back from delivered` });
        // the envelope: gone with the step to delivered of a type that gives it up, otherwise as it was
        const leaves = ENVELOPE_LEAVES.has(it.type) && triasOf(was) !== 'delivered' && triasOf(it) === 'delivered';
        if (leaves ? it.envelope !== undefined : it.envelope !== was.envelope && jcs((it.envelope ?? null)) !== jcs((was.envelope ?? null)))
            v.push({ invariant: 'outbox', detail: `${digest}: ${leaves ? 'delivered, and its envelope stayed' : it.envelope === undefined ? 'its envelope left without its delivery' : 'its envelope changed'}` });
        // an act ends a document of the holder's own in two places: where the recognition register begins, a mapping
        // 0.1 still under way; failed(task-expired), its envelope and what its history said kept, its retry gone
        if (op.kind === 'act' && triasOf(was) !== 'failed' && triasOf(it) === 'failed') {
            const last = it.history[it.history.length - 1];
            const kept = jcs((it.envelope ?? null)) === jcs((was.envelope ?? null)) && it.history.length === was.history.length + 1 && jcs(it.history.slice(0, -1)) === jcs(was.history);
            const start = settles(before, op) && it.type === CONTINUITY_MAPPING_TYPE;
            // or where a relationship departs at a holder with the register: a mapping 0.2 of a pair with an end that left
            const left = op.command === 'trust.depart' && storedRecognitionOf(before) !== null && it.type === CONTINUITY_MAPPING_2_TYPE && departed(storedRecognitionOf(before).register, departedLabels(before, after)).docs.includes(digest);
            if (!((start || left) && last.reason === 'task-expired' && kept && it.nextAttemptAt === undefined))
                v.push({ invariant: 'outbox', detail: `${digest}: failed by the act ${op.command} without a rule` });
        }
    }
    // an item leaves the outbox only when it is terminal
    for (const [digest, was] of Object.entries(before.outbox)) {
        if (Object.hasOwn(after.outbox, digest))
            continue;
        const t = triasOf(was);
        if (t !== 'delivered' && t !== 'failed')
            v.push({ invariant: 'outbox', detail: `${digest}: left the outbox before it was terminal` });
    }
    // the own devices' stock holds facts: a record's bytes and an envelope stay as they came, and
    // none leaves; an acknowledgement stays as it came, and leaves only when it is not alive
    // (own/holder.ts: named by no sent record in time, its waiting over)
    // (what the stock holds unchecked, under raw:, is no record yet. Such a piece leaves only by the
    // own.take that read it and says what it found: no record; or a record, whose original is then
    // in the stock under the id named, unchanged. A piece of a version this library does not read,
    // and one the act says nothing of, stays)
    const reread = op.kind === 'act' && op.command === 'own.take' ? (op.detail?.reread) : undefined;
    const found = new Map();
    if (Array.isArray(reread))
        for (const x of reread)
            if (typeof x?.raw === 'string')
                found.set(x.raw, x);
    for (const [key, was] of Object.entries(before.own.records)) {
        if (Object.hasOwn(after.own.records, key)) {
            if (jcs(after.own.records[key]) !== jcs(was))
                v.push({ invariant: 'own', detail: `${key}: a record of the stock changed` });
            continue;
        }
        const said = key.startsWith('raw:') && OWN_LOG_VERSIONS.includes(uncheckedVersionOf(was.raw) ?? '') ? found.get(key) : undefined;
        const under = typeof said?.key === 'string' && said.key.startsWith('own:') && Object.hasOwn(after.own.records, said.key) ? after.own.records[said.key] : undefined;
        const accounted = said !== undefined && ((said.outcome === 'invalid' && typeof said.why === 'string' && NO_RECORD.includes(said.why)) || ((said.outcome === 'kept' || said.outcome === 'duplicate') && under?.raw === was.raw));
        if (!accounted)
            v.push({ invariant: 'own', detail: `${key}: a record of the stock left it` });
    }
    for (const [key, was] of Object.entries(before.own.envelopes)) {
        if (!Object.hasOwn(after.own.envelopes, key) || jcs(after.own.envelopes[key]) !== jcs(was))
            v.push({ invariant: 'own', detail: `${key}: an envelope of the stock left it or changed` });
    }
    // (a fact changes only in its time, forward, by the receive that judged another acknowledgement on the same)
    const fresh = Object.keys(after.own.acks).filter((k) => !Object.hasOwn(before.own.acks, k));
    for (const [key, was] of Object.entries(before.own.acks)) {
        if (!Object.hasOwn(after.own.acks, key)) {
            if (ackAlive(after.own, was, after.lastWhen))
                v.push({ invariant: 'own', detail: `${key}: an acknowledgement of the stock left it alive` });
            continue;
        }
        const now = after.own.acks[key];
        if (jcs(now) === jcs(was))
            continue;
        if (jcs({ ...now, at: 0 }) !== jcs({ ...was, at: 0 }) || now.at < was.at)
            v.push({ invariant: 'own', detail: `${key}: an acknowledgement of the stock changed` });
        fresh.push(key);
    }
    // an acknowledgement enters the stock, or is of a later time, only by the receive that verified one
    if (fresh.length && !(op.kind === 'receive' && op.disposition === 'unique' && fresh.length === 1 && op.ref !== undefined && after.own.acks[fresh[0]].ref === op.ref))
        v.push({ invariant: 'own', detail: `${jcs(fresh)} entered the acknowledgements by ${op.kind}` });
    for (const [key, f] of Object.entries(after.own.acks))
        if (key !== ackFactKey(f))
            v.push({ invariant: 'own', detail: `${key}: an acknowledgement not under what it was judged on` });
    // the documents adopted before codec 13 stay named, and every adopted item is one of them
    if (jcs(after.own.legacy) !== jcs(before.own.legacy))
        v.push({ invariant: 'own', detail: 'the documents adopted before the stock changed' });
    for (const [d, it] of Object.entries(after.outbox))
        if (it.adopted === true && !after.own.legacy.includes(d))
            v.push({ invariant: 'own', detail: `${d}: an adopted item the stock does not name` });
    // no act names an adopted item among the documents it issued: a repeated
    // act hands its documents out again
    for (const a of Object.values(after.acts)) {
        for (const d of a.outboundDigests)
            if (Object.hasOwn(after.outbox, d) && after.outbox[d].adopted === true)
                v.push({ invariant: 'outbox', detail: `${d}: the act ${a.actId} names an adopted item as its own` });
    }
    // the effect cache (Delivery 4.2)
    const added = Object.keys(after.effects).filter((d) => !Object.hasOwn(before.effects, d));
    if (added.length && !(op.kind === 'receive' && op.disposition === 'unique' && added.length === 1 && (op.digest === undefined || added[0] === op.digest))) {
        v.push({ invariant: 'effects', detail: `${jcs(added)} entered the cache by ${op.kind}${op.kind === 'receive' ? ` (${op.disposition})` : ''}` });
    }
    if (op.kind !== 'tick') {
        const gone = Object.keys(before.effects).filter((d) => !Object.hasOwn(after.effects, d));
        if (gone.length)
            v.push({ invariant: 'effects', detail: `${jcs(gone)} left the cache by ${op.kind}` });
        const acts = Object.keys(before.acts).filter((a) => !Object.hasOwn(after.acts, a));
        if (acts.length)
            v.push({ invariant: 'journal', detail: `${jcs(acts)} left the journal by ${op.kind}` });
    }
    // a probe duty says "once more" (`from`) only from the commit that begins the recognition register, and
    // says the same while it stands
    for (const d of Object.values(after.duties)) {
        const from = d.from;
        if (!isKnownDuty(d) || d.kind !== 'continuity' || from === undefined)
            continue;
        const was = Object.hasOwn(before.duties, d.id) ? before.duties[d.id] : undefined;
        if (was?.from === from)
            continue;
        if (was?.from !== undefined)
            v.push({ invariant: 'duties', detail: `${d.id}: the first sequence of the probe that goes out once more changed` });
        else if (!(begins(before, after)))
            v.push({ invariant: 'duties', detail: `${d.id}: a probe goes out once more without the start of the register` });
    }
    for (const d of Object.values(before.duties)) {
        if (!isKnownDuty(d))
            continue;
        const from = d.from;
        if (d.kind === 'continuity' && from !== undefined && Object.hasOwn(after.duties, d.id) && after.duties[d.id].from === undefined)
            v.push({ invariant: 'duties', detail: `${d.id}: the probe that goes out once more lost its first sequence` });
    }
    // duties
    for (const d of Object.values(before.duties)) {
        if (!Object.hasOwn(after.duties, d.id) && !dutyDrops(before, after, d, op))
            v.push({ invariant: 'duties', detail: `${d.id} (${d.kind}) disappeared by ${op.kind}${op.kind === 'act' ? ' ' + op.command : ''} without a rule` });
    }
    for (const detail of loginsGoOn(before.logins, after.logins))
        v.push({ invariant: 'login-goes-on', detail });
    return v;
}
/** Both: the commit's invariants and those of the state it leaves. */
export const commitViolations = (before, after, op) => [...transitionViolations(before, after, op), ...stateViolations(after)];
