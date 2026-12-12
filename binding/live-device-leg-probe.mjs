#!/usr/bin/env node
// live-device-leg-probe.mjs — what the leg between two devices of one person
// keeps, against a LIVE VTI mediator.
//
// live-device-addresses-probe.mjs showed that such a leg carries a document
// each way while both devices are there. A log of the person's own devices
// needs more of it: the sister device is off for a while, and what was
// deposited for it has to be there when it comes back. The probe measures:
//
//   1. the receiver is off and the sender deposits COUNT documents, one
//      after the other: which deposit is the first the mediator refuses, and
//      with what; what the receiver is handed when it comes back, and in
//      which order; whether the sender can deposit again afterwards.
//   2. the receiver collects a document and its process ends before it
//      concludes: is the document handed to it again when it runs again?
//      And after it concluded: is it handed again?
//   3. a document at the size bound of a sealed envelope (90 112 bytes), and
//      one byte above it.
//
//   4. both ends are gone in between (PHASE, below): the sender deposits an
//      entry and, apart from it, the bytes it refers to, sees them accepted
//      and ends; the mediator may be restarted by hand; the receiver opens
//      later, is handed both, ends before it concludes, opens again, is
//      handed both again, concludes, opens a third time.
//
// How long the mediator keeps a document nobody collects is a setting of
// the instance (`LIMIT_MESSAGE_EXPIRY_SECONDS`), not something a probe of a
// few seconds sees.
//
// A measurement: every step prints what happened. Only a broken setup exits
// non-zero. The identities are fresh and thrown away; no secrets are printed.
//
// Network-gated: set RLTP_LIVE_MEDIATOR=1 to run.
//   MEDIATOR_DID=...            the instance, required (TSP 1.0, >= 0.45).
//   MEDIATOR_ALLOW_INSECURE=1   for a local test mediator over plain HTTP.
//   COUNT=...                   how many documents step 1 deposits (default 60).
//   PHASE=leave|return          step 4 in two runs of this script, with STATE=<file> between them: `leave`
//                               deposits and writes the throwaway identities of the leg to the file (mode
//                               600); `return` reads it, writes into it what each opening was handed
//                               and concluded, and deletes it after the third opening. A return that
//                               breaks off keeps the file and is run again; where it broke off inside an
//                               opening that concludes, the run is incomplete and gives no result.
//                               Without PHASE: steps 1 to 3.
//   QUIET_MS=...                how long nothing has to arrive before a device stops waiting (default 4000).

import { MediatorCarrierAdapter } from "../lib/dist/adapters/vti-mediator.js";
import { createVtiWire } from "./vti-wire.mjs";
import { seedKeys } from "../lib/dist/keys-seed.js";
import { jcs } from "../lib/dist/core.js";

if (process.env.RLTP_LIVE_MEDIATOR !== "1") {
  console.log("live-device-leg-probe: skipped (set RLTP_LIVE_MEDIATOR=1 to run against a live mediator)");
  process.exit(0);
}
const MEDIATOR_DID = process.env.MEDIATOR_DID;
if (!MEDIATOR_DID) {
  console.error("live-device-leg-probe: set MEDIATOR_DID to a TSP 1.0 mediator (>= 0.45)");
  process.exit(2);
}
const COUNT = Number(process.env.COUNT ?? 60);
const QUIET_MS = Number(process.env.QUIET_MS ?? 4000);
/** the size bound of a `sealed-envelope/0.1` document (Delivery 4.6) */
const BOUND = 90112;

const ctxOf = (root, nonce) => seedKeys(root, { exportConnectionSeed: true }).carrierContext(nonce, MEDIATOR_DID);
/** (the platform fills at most 65 536 bytes at a time) */
const rand = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i += 65536) crypto.getRandomValues(b.subarray(i, Math.min(n, i + 65536))); return b; };
const now = () => Date.now();
const say = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64u = (b) => Buffer.from(b).toString("base64url");
const RKID = "z6LStLK2kxribiLHz6U4vpGfzMtmgc4q5WjR4mvhS6KG1W16";
/** a stand-in for a sealed envelope with `n` bytes of ciphertext */
const stand = (n) => new TextEncoder().encode(jcs({ rkid: RKID, epk: b64u(rand(32)), nonce: b64u(rand(12)), ciphertext: b64u(rand(n)) }));
/** the stand-in of at most `bytes` bytes that comes closest (base64url of whole bytes does not meet every length) */
function standUpTo (bytes) {
  const empty = stand(0).length;
  let n = Math.floor((bytes - empty) * 3 / 4) + 2;
  while (empty + Math.ceil(n * 4 / 3) > bytes) n--;
  return stand(n);
}
/** the smallest stand-in of more than `bytes` bytes */
function standAbove (bytes) {
  let n = Math.floor((bytes - stand(0).length) * 3 / 4);
  for (;;) { const doc = stand(n++); if (doc.length > bytes) return doc; }
}
const key = (bytes) => Buffer.from(bytes).toString("base64");
const findings = [];
const note = (step, text) => { findings.push([step, text]); say(`  → ${text}`); };

say("── live probe: what the leg between two devices keeps ──");
say(`  mediator (C): ${MEDIATOR_DID.slice(0, 60)}${MEDIATOR_DID.length > 60 ? "…" : ""}`);

const didOf = async (root, nonce) => (await ctxOf(root, nonce)).connection.did;
/** One end of the leg: its own wire and adapter, with nothing kept from an earlier opening. */
async function end (name, root, nonce, peerDid) {
  const lines = [];
  const wire = await createVtiWire({ connection: (await ctxOf(root, nonce)).connection, peerDid, log: (l) => lines.push(String(l)) });
  const adapter = await MediatorCarrierAdapter.open(await ctxOf(root, nonce), wire);
  adapter.register([], now());
  await adapter.settle();
  return { name, wire, adapter, lines, open: true };
}
const close = (d) => { if (d?.open) { d.adapter.close(); d.wire.close(); d.open = false; } };
/** Deposits one document and says how it ended: null when the mediator accepted it. */
async function deposit (from, doc, ids = []) {
  let id;
  try { id = from.adapter.submit(doc, now()); } catch (e) { ids.push(null); return `refused by the adapter (${e?.code ?? e?.message ?? e})`; }
  ids.push(id);
  await from.adapter.settle();
  return outcomeOf(from, id);
}
function outcomeOf (from, id) {
  const st = from.adapter.status(id);
  if (st?.state === "accepted") return null;
  return `${st?.state ?? "no status"}${st?.reason ? ` (${st.reason})` : ""}${st?.report ? ` [${st.report}]` : ""}`;
}
/** The mediator was not reached: nothing was handed and nothing concluded. */
class NotReached extends Error {}
/** Collects until nothing new came for QUIET_MS. `conclude`: whether each collection is concluded.
 *  Returns the documents in the order they were handed, and the collections. "Nothing came" is said only of a
 *  session that stood: where no document came and the wire never said that its session is open with nothing
 *  pending, the mediator was not reached, and that is no measurement. */
async function drain (d, conclude) {
  const got = [], collections = [], ids = [];
  let last = now(), stood = false;
  while (now() - last < QUIET_MS) {
    const c = d.adapter.collect(now());
    if (c.items.length) {
      for (const i of c.items) got.push(key(i.bytes));
      collections.push(c);
      if (conclude) { ids.push(...c.items.map((i) => i.queueId)); d.adapter.conclude(c, now()); await d.adapter.settle(); }
      last = now();
    }
    stood ||= d.wire.queueEmpty();
    await sleep(200);
  }
  if (!got.length && !stood) throw new NotReached(`${d.name}: the session did not stand while the probe waited: the mediator was not reached`);
  // A conclusion is local: its acknowledgement goes to the mediator afterwards, and one that fails stays
  // pending without `conclude` or `settle` saying so. How many did not go out is read from the ack state.
  await d.adapter.settle();
  const unacked = d.adapter.ackState().pending.filter((id) => ids.includes(id)).length;
  return { got, collections, unacked };
}
/** what a later "not handed again" rests on */
const acks = (g) => (g.unacked ? `${g.unacked} acknowledgement(s) did not go out, so the mediator may still hold what they are for` : "every acknowledgement went out");
/** what the mediator told this end, by code */
const told = (d) => [...new Set(d.lines.flatMap((l) => l.match(/\b[ew]\.[a-z0-9_.-]+/g) ?? []))];

const ends = [];
let root, n1, n2, d1, d2, S, R;
if (process.env.PHASE !== undefined) {
  const { existsSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
  const PHASE = process.env.PHASE, STATE = process.env.STATE;
  // everything that can be wrong about the call is said before anything is opened, written or deleted
  if (PHASE !== "leave" && PHASE !== "return") { console.error(`live-device-leg-probe: PHASE is "leave" or "return", not "${PHASE}"`); process.exit(2); }
  if (!STATE) { console.error("live-device-leg-probe: PHASE needs STATE=<file>"); process.exit(2); }
  if (PHASE === "leave" && existsSync(STATE)) { console.error(`live-device-leg-probe: ${STATE} exists: an earlier run left it. Run PHASE=return, or remove it.`); process.exit(2); }
  if (PHASE === "return" && !existsSync(STATE)) { console.error(`live-device-leg-probe: no ${STATE}: run PHASE=leave first`); process.exit(2); }
  const save = (st) => writeFileSync(STATE, JSON.stringify(st), { mode: 0o600 });
  try {
    if (PHASE === "leave") {
      [root, n1, n2] = [rand(32), rand(32), rand(32)];
      [d1, d2] = await Promise.all([didOf(root, n1), didOf(root, n2)]);
      S = await end("sender", root, n1, d2); ends.push(S);
      // the receiver has never opened a session: the mediator does not know its address yet
      const early = stand(100);
      const first = await deposit(S, early);
      await sleep(2000); await S.adapter.settle();
      say(`  → to a receiver that never opened a session: ${first ?? "held as accepted by the sender's adapter"}; the mediator told the sender's session: ${told(S).join(", ") || "nothing"}`);
      // the receiver opens once, is handed whatever is there, and goes
      R = await end("receiver", root, n2, d1); ends.push(R);
      const seen = await drain(R, true);
      close(R);
      say(`  → at its first opening the receiver was handed the early document ${seen.got.filter((k) => k === key(early)).length} time(s)`);
      S.lines.length = 0;
      const bytes = stand(20000), entry = stand(300);
      const outcome = [await deposit(S, entry), await deposit(S, bytes)];
      await sleep(2000); await S.adapter.settle();
      say(`  → to a receiver that opened once and is off: by the sender's adapter the entry is ${outcome[0] ?? "held as accepted"}, the bytes ${outcome[1] ?? "held as accepted"}; the mediator told the sender's session: ${told(S).join(", ") || "nothing"}`);
      close(S);
      save({ root: key(root), n1: key(n1), n2: key(n2), entry: key(entry), bytes: key(bytes), at: now(), openings: [] });
      say("  the sender is gone. Restart the mediator now if that is to be measured, then run PHASE=return.");
    } else {
      // the file stays until all three openings are through: a return that breaks off (the mediator not yet
      // there) is run again, and what its openings were handed and concluded is in the file by then
      const st = JSON.parse(readFileSync(STATE, "utf8"));
      const un = (k) => new Uint8Array(Buffer.from(k, "base64"));
      [root, n1, n2] = [un(st.root), un(st.n1), un(st.n2)];
      [d1, d2] = await Promise.all([didOf(root, n1), didOf(root, n2)]);
      const line = (o) => `${!o.concluded ? "not concluded" : o.unacked ? `concluded locally, ${o.unacked} acknowledgement(s) did not go out` : "concluded, acknowledged"}: entry ${o.entry}, bytes ${o.bytes}`;
      if (st.openings.length) say(`  an earlier return broke off after ${st.openings.length} opening(s): ${st.openings.map(line).join(" | ")}`);
      say(`  the receiver opens ${Math.round((now() - st.at) / 1000)} s after the deposit`);
      // An opening that began and whose end is not in the file: the process ended in it. One that does not
      // conclude is simply run again. One that concludes may have concluded: what the next opening is handed
      // would then say nothing, so the run is given up as incomplete and nothing is reported of it.
      if (st.began !== undefined && st.began.concluded) {
        rmSync(STATE);
        console.error(`✗ incomplete: opening ${st.began.index + 1} of an earlier return began, and whether it concluded is not known. No result. ${STATE} is removed: run PHASE=leave again.`);
        for (const d of ends) close(d);
        process.exit(1);
      }
      // three openings in all, the first without concluding; an earlier return's openings count
      while (st.openings.length < 3) {
        const conclude = st.openings.length > 0;
        // written before the session opens: from here on a conclusion may happen
        st.began = { index: st.openings.length, concluded: conclude };
        save(st);
        R = await end("receiver", root, n2, d1); ends.push(R);
        let g;
        try { g = await drain(R, conclude); } catch (e) {
          // not reached: nothing was handed, nothing concluded, the opening did not happen
          if (e instanceof NotReached) { delete st.began; save(st); }
          throw e;
        }
        close(R);
        st.openings.push({ concluded: conclude, unacked: g.unacked, entry: g.got.filter((k) => k === st.entry).length, bytes: g.got.filter((k) => k === st.bytes).length });
        delete st.began;
        save(st);
      }
      say(`  → handed at three openings in a row (times each was handed): ${st.openings.map(line).join(" | ")}`);
      rmSync(STATE);
    }
  } catch (e) {
    console.error(`✗ setup broke: ${String(e?.stack ?? e).split("\n").slice(0, 4).join(" | ")}`);
    if (PHASE === "return") console.error(`  ${STATE} is kept: run PHASE=return again`);
    for (const d of ends) close(d);
    process.exit(1);
  }
  for (const d of ends) close(d);
  say("\nLIVE-DEVICE-LEG-PROBE DONE — a measurement, not a verdict");
  process.exit(0);
}
/** A leg of its own for every step, so that nothing one step left at the mediator reaches the next. */
async function leg () {
  for (const d of ends) close(d);
  [root, n1, n2] = [rand(32), rand(32), rand(32)];
  [d1, d2] = await Promise.all([didOf(root, n1), didOf(root, n2)]);
  if (d1 === d2) throw new Error("the two ends derived the same connection DID");
  S = await end("sender", root, n1, d2);
  R = await end("receiver", root, n2, d1);
  ends.push(S, R);
}
try {
  await leg();
  say("  ✓ two sessions open, two connection DIDs: the leg between the devices");

  say(`\n1. the receiver is off; the sender deposits ${COUNT} documents, one after the other`);
  close(R);
  const docs = Array.from({ length: COUNT }, (_, i) => stand(64 + i));
  const ids = [];
  const first = [];
  for (const doc of docs) first.push(await deposit(S, doc, ids));
  // a refusal can reach the sender after the deposit returned: the outcome is read once more at the end
  await sleep(2000); await S.adapter.settle();
  const outcome = ids.map((id, i) => (id === null ? first[i] : outcomeOf(S, id)));
  const turned = outcome.filter((o, i) => o !== first[i]).length;
  if (turned) note(1, `${turned} deposit(s) read as accepted at first and as refused two seconds later`);
  const accepted = outcome.filter((o) => o === null).length;
  const firstRefused = outcome.findIndex((o) => o !== null);
  note(1, `the sender's adapter holds ${accepted} of ${COUNT} as accepted${firstRefused < 0 ? "" : `; the first refused is number ${firstRefused + 1}: ${outcome[firstRefused]}`}`);
  const kinds = [...new Set(outcome.filter(Boolean))];
  if (kinds.length > 1) note(1, `the refusals: ${kinds.join(" | ")}`);
  const said = told(S);
  // (the code is read from the session's log: the probe does not know which deposit it answers)
  if (said.length) note(1, `the mediator told the sender's session: ${said.join(", ")}`);
  // the receiver comes back, takes what it is handed, concludes it and goes; again, until a return brings nothing
  const back = { got: [], collections: [] }, perReturn = [];
  let unackedInAll = 0;
  for (let r = 0; r < 12; r++) {
    R = await end("receiver", root, n2, d1); ends.push(R);
    const b = await drain(R, true);
    close(R);
    perReturn.push(b.got.length);
    unackedInAll += b.unacked;
    back.got.push(...b.got); back.collections.push(...b.collections);
    if (!b.got.length) break;
  }
  note(1, `handed per return of the receiver: ${perReturn.join(", ")}`);
  if (unackedInAll) note(1, `${unackedInAll} acknowledgement(s) of the receiver did not go out: a document handed twice may be one of those`);
  R = await end("receiver", root, n2, d1); ends.push(R);
  const index = new Map(docs.map((doc, i) => [key(doc), i]));
  const handed = back.got.map((k) => index.get(k));
  const distinct = new Set(handed);
  const acceptedIdx = outcome.flatMap((o, i) => (o === null ? [i] : []));
  note(1, `in all the receiver was handed ${handed.length} (${distinct.size} distinct) in ${back.collections.length} collection(s); ${acceptedIdx.every((i) => distinct.has(i)) ? "every accepted document is among them" : `of the accepted, missing: ${acceptedIdx.filter((i) => !distinct.has(i)).map((i) => i + 1).join(", ")}`}`);
  const lost = acceptedIdx.filter((i) => !distinct.has(i));
  if (lost.length) note(1, `what the sender's adapter says of number ${lost[0] + 1}, which never arrived: ${JSON.stringify(S.adapter.status(ids[lost[0]]))}`);
  const refusedHanded = [...distinct].filter((i) => outcome[i] !== null);
  if (refusedHanded.length) note(1, `handed although the sender was told of a refusal: ${refusedHanded.length} (numbers ${refusedHanded.slice(0, 12).map((i) => i + 1).join(", ")}${refusedHanded.length > 12 ? ", …" : ""})`);
  const firsts = handed.filter((v, i) => v !== undefined && handed.indexOf(v) === i);
  note(1, `order of first handing: ${firsts.every((v, i) => i === 0 || v > firsts[i - 1]) ? "the order of deposit" : `not the order of deposit (first at place ${firsts.findIndex((v, i) => i > 0 && v < firsts[i - 1]) + 1}: number ${firsts[firsts.findIndex((v, i) => i > 0 && v < firsts[i - 1])] + 1} after number ${firsts[firsts.findIndex((v, i) => i > 0 && v < firsts[i - 1]) - 1] + 1})`}`);
  // (what the sender's adapter says of a deposit is not what became of it, as this step shows: the receiver is asked)
  const further = stand(40);
  const after = await deposit(S, further);
  const reached = (await drain(R, true)).got.includes(key(further));
  note(1, `a further deposit after the receiver concluded: ${after ?? "held as accepted by the sender's adapter"}, and ${reached ? "handed to the receiver" : "not handed to the receiver"}`);

  say("\n2. the receiver collects one document and ends before it concludes");
  await leg();
  const one = stand(200);
  const dep2 = await deposit(S, one);
  if (dep2) note(2, `the deposit was not accepted: ${dep2}`);
  const before = await drain(R, false);
  close(R);
  R = await end("receiver", root, n2, d1); ends.push(R);
  const second = await drain(R, true);
  note(2, `collected ${before.got.filter((k) => k === key(one)).length} time(s) before the end; after running again, with nothing kept: handed ${second.got.filter((k) => k === key(one)).length} time(s), and concluded (${acks(second)})`);
  close(R);
  R = await end("receiver", root, n2, d1); ends.push(R);
  const third = await drain(R, true);
  note(2, `after the conclusion and one more restart: handed ${third.got.filter((k) => k === key(one)).length} time(s)`);

  say("\n3. a document at the size bound of a sealed envelope, and one byte above");
  await leg();
  const carries = async (doc) => {
    const dep = await deposit(S, doc);
    // the receiver is asked whatever the sender's adapter said
    return { dep, handed: (await drain(R, true)).got.includes(key(doc)) };
  };
  for (const doc of [standUpTo(BOUND), standAbove(BOUND)]) {
    const r = await carries(doc);
    note(3, `${doc.length} bytes: ${r.dep ?? "held as accepted by the sender's adapter"}; ${r.handed ? "handed to the receiver unchanged" : "not handed to the receiver"}`);
    const why = R.lines.filter((l) => l.includes("not delivered")).map((l) => l.replace(/did:\S+/g, "…").replace(/^\[[^\]]*\]\s*/, ""));
    if (!r.handed && why.length) note(3, `the receiver's adapter said: ${why[why.length - 1]}`);
  }
  // the largest stand-in that is handed over: both ends of the search are sent first; only between one that was
  // handed over and one that was not is anything halved, until they are 3 bytes of ciphertext apart
  let lo = 30000, hi = Math.floor(BOUND * 3 / 4);
  const [atLo, atHi] = [(await carries(stand(lo))).handed, (await carries(stand(hi))).handed];
  if (!atLo) note(3, `the smallest stand-in tried, ${stand(lo).length} bytes, is not handed over: no bound found`);
  else if (atHi) note(3, `the largest stand-in tried, ${stand(hi).length} bytes, is handed over: the bound lies above what the probe sends`);
  else {
    while (hi - lo > 3) { const mid = (lo + hi) >> 1; if ((await carries(stand(mid))).handed) lo = mid; else hi = mid; }
    note(3, `the largest stand-in handed over: ${stand(lo).length} bytes (the next tried, ${stand(hi).length} bytes, was not)`);
  }
} catch (e) {
  console.error(`✗ setup broke: ${String(e?.stack ?? e).split("\n").slice(0, 4).join(" | ")}`);
  for (const d of ends) close(d);
  process.exit(1);
}
for (const d of ends) close(d);
say("\n── findings ──");
for (const [step, text] of findings) say(`  ${step}. ${text}`);
say("\nLIVE-DEVICE-LEG-PROBE DONE — a measurement, not a verdict");
process.exit(0);
