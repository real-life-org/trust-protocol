#!/usr/bin/env node
// live-http-release-probe.mjs — the whole round of a device that holds no
// socket: collect over HTTP, open, release at the mediator. Against a LOCAL
// test mediator.
//
// live-shared-address-probe.mjs showed that a session without a socket can
// fetch (`/fetch`) and deposit (`/inbound`); it drops every acknowledgement.
// This probe measures the rest of the round, on the mediator's own routes
// (`POST /fetch`, `DELETE /delete`), below this binding, whose wire collects
// and acknowledges on its socket only:
//
//   1. a device that authenticates and never opens a socket: is a document
//      deposited for it kept, does `/fetch` hand it the bytes the peer
//      deposited, is it handed them again until it releases them, does
//      `/delete` release them, and is a released document handed to a socket
//      the device opens later?
//   2. the acknowledgement this binding sends on its socket
//      (`messages-received`), posted to `/inbound` instead: does it release?
//   3. the three delete policies of `/fetch`: what is left after each?
//   4. beside a device of the same connection DID that holds the socket:
//      what does a release over HTTP do to a document the socket device
//      collected and has not concluded, and the other way round?
//   5. a device that returns to COUNT waiting documents: how many does one
//      `/fetch` give, in which order, how does it page, how many does one
//      `/delete` take?
//   6. the round from both ends: the device deposits over HTTP, the peer
//      answers, the device fetches and releases the answer.
//   7. a new authentication between a fetch and its release: does the new
//      session release what the old one fetched, and does the old token
//      still work beside the new?
//   8. (PHASE, below) the device is gone between a fetch and its release,
//      and the mediator may be restarted in between.
//   9. (TOKEN=1) the access token ends between a fetch and its release.
//  10. (BREAK=1) a request is broken off while it is under way: what holds
//      afterwards, and what a repeated release says.
//
// A measurement: every step prints what happened. Only a broken setup exits
// non-zero. "Not handed" holds for the time the probe watched, which each
// statement names. Identities are fresh and thrown away; no secrets are
// printed. Run it against the local test mediator (README, "A local test
// mediator"), not against a shared instance.
//
//   RLTP_LIVE_MEDIATOR=1 MEDIATOR_ALLOW_INSECURE=1 MEDIATOR_DID=... node live-http-release-probe.mjs
//   COUNT=...     how many documents the peer deposits in step 5 (default 30; above the mediator's limit per
//                 sender and recipient the step shows how many it kept).
//   WATCH_MS=...  how long a socket is watched for a document that should not come (default 3000).
//   WAIT_MS=...   how long a document that should come is asked for over HTTP (default 8000).
//   HTTP_MS=...   the deadline of each HTTP request of the probe, body included (default 8000).
//   PHASE=leave|return  step 8 alone, in two runs with STATE=<file> between them: `leave` deposits two
//                 documents, fetches them, releases nothing and ends; `return` authenticates anew, fetches,
//                 releases the first and fetches again. Restart the mediator between the two runs if that is
//                 to be measured. The state file holds the throwaway identities of the run; `return` removes it.
//   BREAK=1       step 10 alone: a release, an optimistic fetch and a plain fetch, each broken off by the probe
//                 after each of CUTS milliseconds (default 0,1,1,1,2,2,2,2,3,3,3,4,5,8), and what holds afterwards.
//   TOKEN=1       step 9 alone: waits until the access token ended (15 minutes in the stack's settings) and
//                 PAST_MS more (default 120000).

import { WebSocket } from "ws";
import { authenticateToMediator, buildMessagesReceived, pack as didcommPack, jwk } from "@openvtc/vti-didcomm-js";
import { unpack as tspUnpack } from "@openvtc/vti-tsp-js";
import { MediatorCarrierAdapter, readBindingEnvelope } from "../lib/dist/adapters/vti-mediator.js";
import { createVtiWire, deriveWireIdentities, peerKeys } from "./vti-wire.mjs";
import { tally } from "./paging.mjs";
import { afterBreak, awaitFull, handed, setting } from "./observe.mjs";
import { seedKeys } from "../lib/dist/keys-seed.js";
import { jcs } from "../lib/dist/core.js";
import { sha } from "../lib/dist/crypto.js";

if (process.env.RLTP_LIVE_MEDIATOR !== "1") {
  console.log("live-http-release-probe: skipped (set RLTP_LIVE_MEDIATOR=1 to run against a local test mediator)");
  process.exit(0);
}
const MEDIATOR_DID = process.env.MEDIATOR_DID;
if (!MEDIATOR_DID) {
  console.error("live-http-release-probe: set MEDIATOR_DID to the local test mediator");
  process.exit(2);
}
const settings = { COUNT: 30, WATCH_MS: 3000, HTTP_MS: 8000, WAIT_MS: 8000, PAST_MS: 120000 };
for (const [name, fallback] of Object.entries(settings)) {
  settings[name] = setting(process.env[name], fallback);
  if (settings[name] === null) { console.error(`live-http-release-probe: ${name} is a number that is finite and not negative, not "${process.env[name]}"`); process.exit(2); }
}
const { COUNT, WATCH_MS, HTTP_MS, WAIT_MS, PAST_MS } = settings;
const netPolicy = process.env.MEDIATOR_ALLOW_INSECURE ? { allowInsecure: true, allowPrivate: true } : undefined;

const te = new TextEncoder();
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const now = () => Date.now();
const say = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64u = (b) => Buffer.from(b).toString("base64url");
const hex = (b) => Buffer.from(b).toString("hex");
/** a stand-in for a sealed envelope: the binding envelope's shape, random content */
const stand = (n) => te.encode(jcs({ rkid: "z6LStLK2kxribiLHz6U4vpGfzMtmgc4q5WjR4mvhS6KG1W16", epk: b64u(rand(32)), nonce: b64u(rand(12)), ciphertext: b64u(rand(n)) }));
const key = (bytes) => hex(bytes).slice(0, 16) + ":" + bytes.length;
const same = (x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)) === 0;
const findings = [];
const note = (step, text) => { findings.push([step, text]); say(`  → ${text}`); };
/** the carrier context of one relationship at the mediator, as a host opens it (the wire over OpenVTC needs its key released) */
const ctxOf = (root, nonce) => seedKeys(root, { exportConnectionSeed: true }).carrierContext(nonce, MEDIATOR_DID);

/** An HTTP request with a deadline that also covers reading the body: a mediator that keeps a
 *  response open ends as an observation (status 0), not as a probe that hangs. */
/** `cutMs`: the probe ends the request itself after that time, body included (step 10). `cut` is true only
 *  where the request ended by that signal of the probe; any other failure of a request with a break set is a
 *  failure of its own and says so. The time is what was set, not a measured length of the request. */
const CUT = Symbol("cut by the probe");
async function http (method, url, init, cutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(CUT), cutMs ?? HTTP_MS);
  try {
    const r = await fetch(url, { ...init, method, signal: ctl.signal });
    return { status: r.status, text: await r.text() };
  } catch (e) {
    const ours = ctl.signal.aborted && ctl.signal.reason === CUT;
    if (ours && cutMs !== undefined) return { status: 0, cut: true, text: `broken off by the probe at the ${cutMs} ms set` };
    return { status: 0, cut: false, text: ours ? `no complete answer within ${HTTP_MS} ms` : String(e) };
  } finally { clearTimeout(timer); }
}
/** what an answer that is no success says, short: the mediator's code where it names one */
const why = (r) => {
  try { const j = JSON.parse(r.text); const m = typeof j.message === "string" && j.message.startsWith("{") ? JSON.parse(j.message) : null; return m?.code ? `${m.code}${m.args?.length ? ` [${m.args.join(", ")}]` : ""}` : String(j.message ?? r.text).slice(0, 140); } catch { return r.text.slice(0, 140); }
};

/** One relationship: fresh roots for both sides, their connection DIDs and raw wire keys. */
async function pair () {
  const a = { root: rand(32), nonce: rand(32) }, b = { root: rand(32), nonce: rand(32) };
  a.id = (await deriveWireIdentities(a.root, MEDIATOR_DID, a.nonce)).conn;
  b.id = (await deriveWireIdentities(b.root, MEDIATOR_DID, b.nonce)).conn;
  return { a, b };
}

/** A device over this binding: the wire with its socket and the adapter above it. */
async function socketDevice (name, me, peerDid, WebSocketImpl) {
  const lines = [];
  const wire = await createVtiWire({ connection: (await ctxOf(me.root, me.nonce)).connection, peerDid, log: (l) => lines.push(String(l)), ...(WebSocketImpl ? { transport: { WebSocketImpl } } : {}) });
  const adapter = await MediatorCarrierAdapter.open(await ctxOf(me.root, me.nonce), wire);
  adapter.register([], now());
  await adapter.settle();
  return { name, wire, adapter, lines, open: true };
}
const close = (d) => { if (d?.open) { d.adapter.close(); d.wire.close(); d.open = false; } };
/** what the mediator told this end, by code, in the log lines from line `from` on (every line counts:
 *  a code reported before and reported again is there again) */
const told = (d, from = 0) => d.lines.slice(from).flatMap((l) => l.match(/\b[ew]\.[a-z0-9_.-]+/g) ?? []);
const toldText = (d, from = 0) => { const t = told(d, from); return t.length ? [...new Set(t)].map((c) => `${c} (${t.filter((x) => x === c).length}×)`).join(", ") : "nothing"; };
async function deposit (from, doc) {
  const id = from.adapter.submit(doc, now());
  await from.adapter.settle();
  const st = from.adapter.status(id);
  return st?.state === "accepted" ? null : `${st?.state}${st?.reason ? ` (${st.reason})` : ""}`;
}
/** Waits until the socket device holds `doc` in a collection; null after `ms`. */
async function waitsFor (d, doc, ms = 8000) {
  const t0 = now();
  for (;;) {
    const c = d.adapter.collect(now());
    if (c.items.some((i) => same(i.bytes, doc))) return { c, ms: now() - t0 };
    if (c.items.length) d.adapter.conclude(c, now());   // another document: out of the way
    if (now() - t0 > ms) return null;
    await sleep(100);
  }
}
/** Watches a socket device for WATCH_MS and returns the documents it was handed, none concluded.
 *  `stood`: the wire said once that its session is open with nothing pending; without it and
 *  without a document the mediator was not reached, and "nothing came" would be no measurement. */
async function watch (d) {
  const got = []; let stood = 0, samples = 0;
  const t0 = now();
  while (now() - t0 < WATCH_MS) {
    const c = d.adapter.collect(now());
    for (const i of c.items) got.push(i.bytes);
    samples++; if (d.wire.queueEmpty()) stood++;
    await sleep(100);
  }
  return { got, stood, samples, atEnd: d.wire.queueEmpty() };
}
/** A document that was handed was handed, however the watch ended; "no" is said only of a watch whose session
 *  stood at its end, and is "not determined" otherwise (observe.mjs). How many of the samples found the session
 *  standing is printed with it (the first second after an open never counts: the wire waits that long for
 *  pushed frames). */
const watched = (w, docs) => `was handed ${docs.map((d, i) => `${i + 1}: ${handed(w.got.some((g) => same(g, d)), w.atEnd)}`).join(", ")} within ${WATCH_MS} ms (its session stood in ${w.stood} of ${w.samples} samples${w.atEnd ? ", and at the end" : ", and not at the end"})`;
/** Concludes a collection and says whether its acknowledgements went out: a conclusion is local,
 *  and one whose acknowledgement fails stays pending without `conclude` or `settle` saying so. */
async function conclude (d, c) {
  const ids = c.items.map((i) => i.queueId);
  d.adapter.conclude(c, now());
  await d.adapter.settle();
  await sleep(300);
  await d.adapter.settle();
  const unacked = d.adapter.ackState().pending.filter((id) => ids.includes(id)).length;
  return { out: unacked === 0, text: unacked ? `${unacked} acknowledgement(s) did not go out` : "its acknowledgement went out" };
}

/** A device without a socket: authenticated at the mediator, then HTTP alone. It never opens the
 *  websocket route. `sender`: the peer whose documents it accepts. */
async function httpDevice (name, me, sender) {
  const auth = await authenticateToMediator({ mediatorDid: MEDIATOR_DID, clientDid: me.id.did, clientX25519Private: me.id.xSecret, clientX25519Public: me.id.xPublic, netPolicy });
  const base = auth.mediator.restEndpoint.replace(/\/+$/, "");
  const headers = { authorization: `Bearer ${auth.accessToken}`, "content-type": "application/json" };
  const from = peerKeys(sender.id.did);
  const dev = {
    name,
    /** when the mediator says this session's access token ends (ms), 0 if it did not say */
    tokenEndsAt: (auth.accessExpiresAt ?? 0) * 1000,
    /** `/fetch`: the answer's status, and for each message its id at the mediator, its place in the
     *  inbox (`receive_id`) and, where it opens as a TSP `direct` message of the peer for this
     *  device and reads as a carried document (RLTP-VTI-7160), the document's bytes. `idIsDigest`: the id is the SHA-256 of the message text, which is
     *  how this binding names a frame in an acknowledgement. */
    async fetch (limit, policy = "DoNotDelete", startId, cutMs) {
      const r = await http("POST", `${base}/fetch`, { headers, body: JSON.stringify({ limit, delete_policy: policy, ...(startId ? { start_id: startId } : {}) }) }, cutMs);
      if (r.status !== 200) return { ok: false, cut: r.cut === true, status: r.status, why: why(r), items: [] };
      let list; try { list = JSON.parse(r.text)?.data?.success; } catch { /* not JSON */ }
      if (!Array.isArray(list)) return { ok: false, status: 200, why: `an answer without a list of messages: ${r.text.slice(0, 80)}`, items: [] };
      const items = [];
      for (const m of list) {
        const item = { id: m.msg_id, at: m.receive_id, idIsDigest: m.msg_id === hex(await sha(te.encode(String(m.msg)))), payload: null, opens: null };
        try {
          const got = await tspUnpack(new Uint8Array(Buffer.from(String(m.msg), "base64url")), { receiverDecryptionKey: me.id.xSecret, senderSigningKey: from.signPub });
          if (got.sender !== sender.id.did || got.receiver !== me.id.did || got.messageType !== "direct") item.opens = `a ${got.messageType} message of another relationship`;
          else {
            // the payload is the binding envelope; the document in it is what the peer's adapter was given
            const read = await readBindingEnvelope(new Uint8Array(got.payload), { sender: got.sender, self: me.id.did });
            if (read.kind === "sealed") item.payload = te.encode(jcs(read.seal)); else item.opens = `reads as ${read.kind}${read.why ? ` (${read.why})` : ""}`;
          }
        } catch (e) { item.opens = `does not open (${String(e?.message ?? e).slice(0, 80)})`; }
        items.push(item);
      }
      return { ok: true, status: 200, items };
    },
    /** how many messages a `/fetch` of up to 100 gives, none opened, nothing released */
    async count () {
      const r = await http("POST", `${base}/fetch`, { headers, body: JSON.stringify({ limit: 100, delete_policy: "DoNotDelete" }) });
      let list; try { list = r.status === 200 ? JSON.parse(r.text)?.data?.success : undefined; } catch { /* not JSON */ }
      return Array.isArray(list) ? list.length : null;
    },
    /** `/delete`: the status, and which ids the mediator names as released and as failed. */
    async release (ids, cutMs) {
      const r = await http("DELETE", `${base}/delete`, { headers, body: JSON.stringify({ message_ids: ids }) }, cutMs);
      if (r.status !== 200) return { ok: false, cut: r.cut === true, status: r.status, why: why(r), released: [], failed: [] };
      let d; try { d = JSON.parse(r.text)?.data; } catch { /* not JSON */ }
      if (!Array.isArray(d?.success) || !Array.isArray(d?.errors)) return { ok: false, status: 200, why: `an answer without the two lists: ${r.text.slice(0, 80)}`, released: [], failed: [] };
      return { ok: true, status: 200, released: d.success, failed: d.errors.map(([id, err]) => ({ id, err: (String(err).match(/\b[ew]\.[a-z0-9_.-]+/) ?? [String(err).slice(0, 100)])[0] })) };
    },
    /** The acknowledgement of Message Pickup 3.0 as this binding sends it on its socket, posted to `/inbound`. */
    async acknowledge (ids) {
      const packed = await didcommPack({
        message: buildMessagesReceived({ from: me.id.did, mediatorDid: auth.mediator.did, messageIds: ids }),
        sender: { kid: me.id.kid, privateJwk: jwk.privateJwk("X25519", me.id.xSecret, me.id.xPublic) },
        recipient: { kid: auth.mediator.kid, publicJwk: jwk.publicJwk("X25519", auth.mediator.x25519Pub) },
      });
      const r = await http("POST", `${base}/inbound`, { headers, body: packed });
      return { status: r.status, why: r.status === 200 ? "" : why(r) };
    },
  };
  return dev;
}
/** A fetch that failed is no measurement, and says so wherever its result would be read. */
const failed = (f) => `no measurement: the request failed (status ${f.status}: ${f.why})`;
/** Which of `docs` a fetch holds, as "1: yes, 2: no". A message that does not open as a carried document of the
 *  peer is none of them and is named apart, so a "no" is not a message the probe could not read. */
const holds = (f, docs) => {
  if (!f.ok) return failed(f);
  const unread = f.items.filter((x) => !x.payload);
  return docs.map((d, i) => `${i + 1}: ${f.items.some((x) => x.payload && same(x.payload, d)) ? "yes" : "no"}`).join(", ")
    + (unread.length ? ` (and ${unread.length} message(s) the probe could not read: ${unread[0].opens})` : "");
};
const has = (f, doc) => f.ok && f.items.some((x) => x.payload && same(x.payload, doc));
const one = (f, doc) => holds(f, [doc]).replace("1: ", "");
const size = (f) => (f.ok ? `${f.items.length} message(s)` : failed(f));
const idOf = (f, doc) => f.items.find((x) => x.payload && same(x.payload, doc))?.id;
const answer = (r) => (!r.ok ? `no measurement: the request failed (status ${r.status}: ${r.why})` : `status 200, released ${r.released.length}${r.failed.length ? `, failed ${r.failed.length} (${[...new Set(r.failed.map((x) => x.err))].join(", ")})` : ""}`);
/** A release counts as confirmed only where the probe read an answer in which the mediator names the id as
 *  released. What depends on a release is measured only then. Without that answer the probe does not know
 *  whether the mediator released (the answer may be lost), and says "not confirmed", never "not released". */
const did = (r, id) => r.ok && r.released.includes(id);
/** what an answer to a release says of one id: named as released, named as failed (with the code), or neither */
const forId = (r, id) => (!r.ok ? `no answer read (status ${r.status}: ${r.why})` : r.released.includes(id) ? "named as released" : r.failed.some((x) => x.id === id) ? `named as failed (${r.failed.find((x) => x.id === id).err})` : "named in neither list: not confirmed");
const undone = (what, r) => `no measurement of ${what}: the release it rests on was not confirmed (${answer(r)})`;
/** Asks over HTTP, nothing released, until a fetch holds every one of `docs`, within a window of WAIT_MS from
 *  the first request on (observe.mjs: seen, missing, late, undetermined; an answer that comes back after the
 *  window says nothing of it). `all`: seen inside the window. `f`: the fetch the outcome rests on. */
async function awaits (dev, docs) {
  const r = await awaitFull({ ask: () => dev.fetch(100), full: (f) => docs.every((d) => has(f, d)), waitMs: WAIT_MS, now, sleep });
  return { ...r, all: r.state === "seen" };
}
const arrived = (w, docs) => {
  const lost = w.lost ? `; ${w.lost} of ${w.asked} requests failed` : "";
  if (w.state === "seen") return `there after ${w.ms} ms${lost}`;
  if (w.state === "late") return `not shown to be there within ${WAIT_MS} ms: the first fetch that held them came back after ${w.ms} ms${lost}`;
  if (w.state === "missing") return `not all there within ${WAIT_MS} ms: the last fetch that succeeded inside that time gave ${holds(w.f, docs)}${lost}`;
  return `not determined: none of ${w.asked} request(s) succeeded within ${WAIT_MS} ms (the last: ${w.f.ok ? "an answer after that time" : `status ${w.f.status}: ${w.f.why}`})`;
};

/** A stand-in for the socket of a session that has none: it "opens" at once, never receives, and
 *  hands every TSP frame to the mediator's HTTP route `/inbound` under the session's bearer token.
 *  DIDComm text frames (live delivery, acknowledgements) have no socket to go to and are dropped. */
function httpOnlySocket (record) {
  return class HttpOnly {
    static OPEN = 1;
    constructor (url, protocols) {
      this.readyState = 1;
      const base = url.replace(/^ws/, "http").replace(/\/ws$/, "");
      const jwt = String(protocols?.[0] ?? "").replace(/^bearer\./, "");
      this.send = (data) => {
        if (typeof data === "string") { record.textDropped++; return; }
        record.posts.push(http("POST", `${base}/inbound`, { headers: { authorization: `Bearer ${jwt}`, "content-type": "application/octet-stream" }, body: data }).then((r) => r.status));
      };
      setTimeout(() => this.onopen?.({}), 0);
    }
    close () { this.readyState = 3; setTimeout(() => this.onclose?.({ code: 1000 }), 0); }
  };
}


/** the two long steps run alone */
if (process.env.PHASE !== undefined || process.env.TOKEN === "1" || process.env.BREAK === "1") {
  const { existsSync, readFileSync, writeFileSync, rmSync } = await import("node:fs");
  const PHASE = process.env.PHASE, STATE = process.env.STATE;
  const hexTo = (h) => new Uint8Array(Buffer.from(h, "hex"));
  const ends = [];
  try {
    if (PHASE !== undefined) {
      if (PHASE !== "leave" && PHASE !== "return") { console.error(`live-http-release-probe: PHASE is "leave" or "return", not "${PHASE}"`); process.exit(2); }
      if (!STATE) { console.error("live-http-release-probe: PHASE needs STATE=<file>"); process.exit(2); }
      if (PHASE === "leave" && existsSync(STATE)) { console.error(`live-http-release-probe: ${STATE} exists: an earlier run left it. Run PHASE=return, or remove it.`); process.exit(2); }
      if (PHASE === "return" && !existsSync(STATE)) { console.error(`live-http-release-probe: no ${STATE}: run PHASE=leave first`); process.exit(2); }
      say(`── live probe: gone between a fetch and its release (${PHASE}) ──`);
      if (PHASE === "leave") {
        const { a, b } = await pair();
        const A = await httpDevice("A (HTTP only)", a, b);
        const B = await socketDevice("B", b, a.id.did);
        ends.push(B);
        const docs = [stand(64), stand(70)];
        for (const d of docs) await deposit(B, d);
        const w = await awaits(A, docs);
        note(8, `leave: the peer deposited two documents; asked over /fetch they were ${arrived(w, docs)}; nothing is released`);
        close(B);
        if (!w.all) { console.error("✗ no state written: there is nothing to return to"); process.exit(1); }
        writeFileSync(STATE, JSON.stringify({ a: { root: hex(a.root), nonce: hex(a.nonce) }, b: { root: hex(b.root), nonce: hex(b.nonce) }, docs: docs.map(hex), ids: docs.map((d) => idOf(w.f, d)), at: now() }), { mode: 0o600, flag: "wx" });   // never over a state another run wrote
        say("  the device is gone. Restart the mediator now if that is to be measured, then run PHASE=return.");
      } else {
        const st = JSON.parse(readFileSync(STATE, "utf8"));
        const side = async (x) => { const me = { root: hexTo(x.root), nonce: hexTo(x.nonce) }; me.id = (await deriveWireIdentities(me.root, MEDIATOR_DID, me.nonce)).conn; return me; };
        const [a, b] = [await side(st.a), await side(st.b)];
        const docs = st.docs.map(hexTo);
        const A = await httpDevice("A (HTTP only, back)", a, b);
        const f1 = await A.fetch(10);
        note(8, `return, ${Math.round((now() - st.at) / 1000)} s later, under a new authentication: a fetch gives ${size(f1)}, the two documents ${holds(f1, docs)}; their ids are the ones of the fetch before the device left: ${!f1.ok ? failed(f1) : !docs.some((d) => has(f1, d)) ? "nothing to compare" : docs.every((d, i) => !has(f1, d) || idOf(f1, d) === st.ids[i]) ? "yes, of those that are there" : "no"}`);
        const r = await A.release([st.ids[0]]);
        if (!did(r, st.ids[0])) {
          note(8, undone("the fetch after the release", r));
          say(`  ${STATE} is kept: the release is not confirmed. Run PHASE=return again, or remove the file.`);
        } else {
          note(8, `return: /delete of the first, by the id fetched before the device left: ${answer(r)}; the next fetch: ${holds(await A.fetch(10), docs)}`);
          rmSync(STATE);
        }
      }
    } else if (process.env.BREAK === "1") {
      say("── live probe: a request broken off while it is under way ──");
      // The probe ends its own request after a set time, at any point of it, and then asks what holds: a
      // release or an optimistic fetch that was broken off may have been carried out or not, and the device
      // cannot tell from the request. Each trial has a document of its own.
      const cuts = (process.env.CUTS ?? "0,1,1,1,2,2,2,2,3,3,3,4,5,8").split(",").map((x) => setting(x, null));
      if (cuts.some((c) => c === null)) { console.error(`live-http-release-probe: CUTS is a list of times in ms, not "${process.env.CUTS}"`); process.exit(2); }
      const kinds = [
        ["a /delete", (A, id, cut) => A.release([id], cut), (r, id) => did(r, id)],
        ["a /fetch under Optimistic", (A, _id, cut) => A.fetch(100, "Optimistic", undefined, cut), (r) => r.ok],
        ["a /fetch under DoNotDelete", (A, _id, cut) => A.fetch(100, "DoNotDelete", undefined, cut), (r) => r.ok],
      ];
      for (const [name, ask, answered] of kinds) {
        const tally = {}; let broken = 0, answeredBefore = 0, noTrial = 0; const lines = [];
        for (const cut of cuts) {
          // A fresh relationship per trial, so a fresh inbox: no trial leaves anything for the next, whatever
          // its outcome. The trial begins only where a fetch holds exactly the one document, with its id.
          const { a, b } = await pair();
          const A = await httpDevice("A (HTTP only)", a, b);
          const B = await socketDevice("B", b, a.id.did);
          ends.push(B);
          const doc = stand(64);
          await deposit(B, doc);
          const w = await awaits(A, [doc]);
          close(B);
          const id = w.all ? idOf(w.f, doc) : undefined;
          if (!w.all || w.f.items.length !== 1 || !id) { noTrial++; lines.push(`set ${cut} ms: no trial (before it the document was ${arrived(w, [doc])}${w.all ? `, in a fetch of ${w.f.items.length} message(s)` : ""})`); continue; }
          const r = await ask(A, id, cut);
          if (!r.cut && !r.ok) { noTrial++; lines.push(`set ${cut} ms: no trial (the request failed by itself: status ${r.status}, ${r.why})`); continue; }
          await sleep(300);
          const later = await A.fetch(100);
          // by the id alone: whether the probe can read the message is another matter and is not asked here
          const presence = !later.ok ? "undetermined" : later.items.some((x) => x.id === id) ? "there" : "gone";
          const out = afterBreak({ cut: r.cut === true, answered: answered(r, id) }, presence);
          if (r.cut) { broken++; tally[out] = (tally[out] ?? 0) + 1; } else answeredBefore++;
          let line = `set ${cut} ms: ${out}`;
          if (name === "a /delete" && r.cut) line += `; the /delete repeated, this id: ${forId(await A.release([id]), id)}`;
          lines.push(line);
        }
        note(10, `${name} with a break set after ${cuts.join(", ")} ms, each in an inbox of its own with the one document; where a trial ran, its inbox was fetched again 300 ms later: ${broken} request(s) were broken off (${Object.entries(tally).map(([k, n]) => `${n}× ${k.replace("broken off, ", "")}`).join("; ") || "none"}); ${answeredBefore} were answered before the break and are not counted; ${noTrial} gave no trial`);
        for (const l of lines) say(`    ${l}`);
      }
    } else {
      say("── live probe: the access token ends between a fetch and its release ──");
      const { a, b } = await pair();
      const A = await httpDevice("A (HTTP only)", a, b);
      const B = await socketDevice("B", b, a.id.did);
      ends.push(B);
      const docs = [stand(64), stand(70)];
      for (const d of docs) await deposit(B, d);
      const w = await awaits(A, docs);
      close(B);
      if (!w.all || !A.tokenEndsAt) { note(9, `no measurement: the documents were ${arrived(w, docs)}; the mediator named the token's end: ${A.tokenEndsAt ? "yes" : "no"}`); }
      else {
        const wait = A.tokenEndsAt - now() + PAST_MS;
        say(`  the token ends in ${Math.round((A.tokenEndsAt - now()) / 1000)} s; waiting ${Math.round(wait / 1000)} s`);
        await sleep(wait);
        const [id1, id2] = [idOf(w.f, docs[0]), idOf(w.f, docs[1])];
        const past = () => `${Math.round((now() - A.tokenEndsAt) / 1000)} s`;
        const at1 = past(); const late = await A.fetch(10);
        const at2 = past(); const lateRelease = await A.release([id2]);
        note(9, `under the old token, counted from the end the mediator named for it: a fetch sent ${at1} after: ${late.ok ? `status 200, ${holds(late, docs)}` : `status ${late.status} (${late.why})`}; a /delete of the second sent ${at2} after: ${lateRelease.ok ? answer(lateRelease) : `status ${lateRelease.status} (${lateRelease.why})`}`);
        const A2 = await httpDevice("A (HTTP only, authenticated anew)", a, b);
        const f1 = await A2.fetch(10);
        note(9, `authenticated anew: a fetch gives ${holds(f1, docs)}`);
        const r = await A2.release([id1]);
        if (!did(r, id1)) note(9, undone("the fetch after the release", r));
        else note(9, `/delete of the first, by the id fetched under the old token: ${answer(r)}; the next fetch: ${holds(await A2.fetch(10), docs)}`);
      }
    }
  } catch (e) {
    console.error(`✗ setup broke: ${String(e?.stack ?? e).split("\n").slice(0, 5).join(" | ")}`);
    for (const d of ends) close(d);
    process.exit(1);
  }
  say("\n── findings ──");
  for (const [step, text] of findings) say(`  ${step}. ${text}`);
  say("\nLIVE-HTTP-RELEASE-PROBE DONE — a measurement, not a verdict");
  process.exit(0);
}

say("── live probe: the round of a device without a socket ──");
const ends = [];
try {
  // ── 1. alone over HTTP
  say("\n1. a device that authenticates and never opens a socket");
  {
    const { a, b } = await pair();
    const A = await httpDevice("A (HTTP only)", a, b);
    const B = await socketDevice("B", b, a.id.did);
    ends.push(B);
    const docs = [stand(64), stand(70)];
    const refused = [];
    for (const d of docs) refused.push(await deposit(B, d));
    const w1 = await awaits(A, docs);
    const f1 = w1.f;
    note(1, `the peer deposited two documents (${refused.every((r) => r === null) ? "its adapter holds both as accepted" : `its adapter says ${refused.join(", ")}`}; the mediator told it: ${toldText(B)}); asked over /fetch they are ${arrived(w1, docs)}; that fetch gives ${size(f1)}, the deposited bytes ${holds(f1, docs)}; the id of each of its messages is the SHA-256 of the message text: ${f1.ok && f1.items.length ? (f1.items.every((x) => x.idIsDigest) ? "yes" : "no") : "nothing to compare"}`);
    const again = [await A.fetch(10), await A.fetch(10), await A.fetch(10)];
    note(1, `three more fetches without a release in between: ${again.map((f) => holds(f, docs)).join(" | ")}`);
    const id1 = idOf(f1, docs[0]);
    if (!id1) note(1, `no measurement of /delete: ${f1.ok ? "the first document was not in the first fetch, the one the id is taken from" : "the first round of fetches, the one the id is taken from, did not succeed"}`);
    else {
      const r = await A.release([id1]);
      note(1, `/delete of an id the mediator never held: ${answer(await A.release([hex(rand(32))]))}`);
      if (!did(r, id1)) note(1, undone("what follows a /delete", r));
      else {
        const f3 = await A.fetch(10);
        note(1, `/delete of the first: ${answer(r)}; the next fetch: ${holds(f3, docs)}`);
        note(1, `/delete of the same id once more: ${answer(await A.release([id1]))}`);
        // the same device opens a socket later, with this binding
        const A2 = await socketDevice("A (socket, later)", a, b.id.did);
        ends.push(A2);
        note(1, `the device then opens a socket with this binding and ${watched(await watch(A2), docs)}`);
        close(A2);
      }
    }
    close(B);
  }

  // ── 2. the socket's acknowledgement over HTTP
  say("\n2. the acknowledgement of Message Pickup (messages-received), posted to /inbound");
  {
    const { a, b } = await pair();
    const A = await httpDevice("A (HTTP only)", a, b);
    const B = await socketDevice("B", b, a.id.did);
    ends.push(B);
    const docs = [stand(64), stand(70)];
    for (const d of docs) await deposit(B, d);
    const w1 = await awaits(A, docs);
    const id1 = idOf(w1.f, docs[0]);
    if (!w1.all || !id1) note(2, `no measurement: the two documents were ${arrived(w1, docs)}`);
    else {
      const r = await A.acknowledge([id1]);
      await sleep(500);
      const f2 = await A.fetch(10);
      note(2, `messages-received for the first, over /inbound: status ${r.status}${r.why ? ` (${r.why})` : ""}; a fetch 500 ms later: ${holds(f2, docs)}`);
    }
    close(B);
  }

  // ── 3. the delete policies of /fetch
  say("\n3. what /fetch leaves behind under each delete policy");
  for (const policy of ["DoNotDelete", "OnReceive", "Optimistic"]) {
    const { a, b } = await pair();
    const A = await httpDevice("A (HTTP only)", a, b);
    const B = await socketDevice("B", b, a.id.did);
    ends.push(B);
    const doc = stand(64);
    await deposit(B, doc);
    const w = await awaits(A, [doc]);                      // it is there before the policy is tried
    if (!w.all) note(3, `${policy}: no measurement: the document was ${arrived(w, [doc])}`);
    else {
      const f1 = await A.fetch(10, policy);
      await sleep(500);
      const f2 = await A.fetch(10);
      note(3, `${policy}: the document was there; the fetch under this policy gives it: ${one(f1, doc)}; a fetch 500 ms later gives it: ${one(f2, doc)}`);
    }
    close(B);
  }

  // ── 4. beside the device that holds the socket
  say("\n4. a session without a socket beside the device of the same connection DID that holds it");
  {
    // (a) released over HTTP alone: the socket device collected, never concludes, closes, opens again
    const { a, b } = await pair();
    const A1 = await socketDevice("A1 (socket)", a, b.id.did);
    const B = await socketDevice("B", b, a.id.did);
    ends.push(A1, B);
    const A2 = await httpDevice("A2 (HTTP only)", a, b);
    const d1 = stand(64);
    await deposit(B, d1);
    const g1 = await waitsFor(A1, d1);
    const w1 = await awaits(A2, [d1]);
    const id1 = idOf(w1.f, d1);
    if (!g1 || !id1) note(4, `no measurement of a release beside the socket: the socket device ${g1 ? "collected" : "did not get"} the document; asked by the other session over /fetch it was ${arrived(w1, [d1])}`);
    else {
      const r = await A2.release([id1]);
      close(A1);                                            // closed with the document collected and never concluded
      const back = await socketDevice("A1 (socket, again)", a, b.id.did);
      ends.push(back);
      if (!did(r, id1)) note(4, undone("(a), a release beside the socket", r));
      else note(4, `(a) the socket device collected a document and never concluded it; the other session fetched it and released it over HTTP: ${answer(r)}. The socket device, closed and opened again, ${watched(await watch(back), [d1]).replace("1: ", "the released document: ")}`);
      close(back);
    }
    close(A1); close(B);
  }
  {
    // (a, control) the same in every step but the release: the second session authenticates and fetches the
    // document too, and deletes nothing
    const { a, b } = await pair();
    const A1 = await socketDevice("A1 (socket)", a, b.id.did);
    const B = await socketDevice("B", b, a.id.did);
    ends.push(A1, B);
    const A2 = await httpDevice("A2 (HTTP only)", a, b);
    const d1 = stand(64);
    await deposit(B, d1);
    const g1 = await waitsFor(A1, d1);
    const w1 = await awaits(A2, [d1]);
    if (!g1 || !w1.all) note(4, `no measurement of the control: the socket device ${g1 ? "collected" : "did not get"} the document; asked by the other session over /fetch it was ${arrived(w1, [d1])}`);
    else {
      close(A1);
      const back = await socketDevice("A1 (socket, again)", a, b.id.did);
      ends.push(back);
      note(4, `(a, control) the same, the other session's fetch included, with no release by anyone: the socket device, closed and opened again, ${watched(await watch(back), [d1]).replace("1: ", "the unconcluded document: ")}`);
      close(back);
    }
    close(A1); close(B);
  }
  {
    // (b) an acknowledgement on the socket for what the other session already released
    const { a, b } = await pair();
    const A1 = await socketDevice("A1 (socket)", a, b.id.did);
    const B = await socketDevice("B", b, a.id.did);
    ends.push(A1, B);
    const A2 = await httpDevice("A2 (HTTP only)", a, b);
    const [d1, d2] = [stand(64), stand(70)];
    await deposit(B, d1);
    const g1 = await waitsFor(A1, d1);
    const w1 = await awaits(A2, [d1]);
    const id1 = idOf(w1.f, d1);
    if (!g1 || !id1) note(4, `no measurement of a late acknowledgement: the socket device ${g1 ? "collected" : "did not get"} the document; over /fetch it was ${arrived(w1, [d1])}`);
    else {
      const r = await A2.release([id1]);
      const from = A1.lines.length;
      const ack = await conclude(A1, g1.c);
      await sleep(1000);
      if (!did(r, id1)) note(4, undone("(b), an acknowledgement after a release", r));
      else if (!ack.out) note(4, `no measurement of (b): the other session released the document (${answer(r)}), and the socket device concluded it, but ${ack.text}`);
      else note(4, `(b) the other session released a document over HTTP (${answer(r)}) and the socket device concluded it afterwards: ${ack.text}; in the second after it the mediator told the socket device: ${toldText(A1, from)}`);
    }
    // (c) the other way round: concluded on the socket, then asked for over HTTP
    await deposit(B, d2);
    const g2 = await waitsFor(A1, d2);
    const w2 = await awaits(A2, [d2]);
    if (!g2 || !w2.all) note(4, `no measurement of the other direction: the socket device ${g2 ? "collected" : "did not get"} the second document; over /fetch it was ${arrived(w2, [d2])}`);
    else {
      const ack2 = await conclude(A1, g2.c);
      // what follows is said of an acknowledged document only where the acknowledgement went out
      if (!ack2.out) note(4, `no measurement of (c): the document was in the other session's fetch before the conclusion; the socket device concluded it, but ${ack2.text}, so nothing is said of a fetch or a /delete after an acknowledgement`);
      else {
        const f2 = await A2.fetch(10);
        note(4, `(c) another document, collected on the socket, is in the other session's fetch before the conclusion; one fetch after the socket device concluded it (${ack2.text}) gives it: ${one(f2, d2)}`);
        note(4, `(c) /delete by the other session of what the socket device acknowledged: ${answer(await A2.release([idOf(w2.f, d2)]))}`);
      }
    }
    close(A1); close(B);
  }

  // ── 5. a device that returns to many
  say(`\n5. the peer deposits ${COUNT} documents for a device without a socket`);
  {
    const { a, b } = await pair();
    const A = await httpDevice("A (HTTP only)", a, b);
    const B = await socketDevice("B", b, a.id.did);
    ends.push(B);
    const docs = [];
    let accepted = 0;
    for (let i = 0; i < COUNT; i++) { const d = stand(64 + (i % 7)); docs.push(d); if (await deposit(B, d) === null) accepted++; }
    // A deposit the adapter holds as accepted was handed to the socket; the mediator takes it in afterwards.
    // The probe counts (a fetch of up to 100, nothing opened) every 100 ms until ten counts in a row were
    // the same, or 30 s passed; a count that failed is no count and starts the row anew.
    let waiting = null, since = 0, steady = 0, lost = 0, first = null; const t1 = now();
    while (steady < 10 && now() - t1 < 30000) {
      const n = await A.count();
      if (n !== null) first ??= { n, at: now() - t1 };
      if (n === null) { lost++; steady = 0; waiting = null; }          // a count that failed ends the row: the next one begins it anew
      else if (n === waiting) steady++; else { steady = 0; waiting = n; since = now() - t1; }
      await sleep(100);
    }
    const settled = steady >= 10
      ? `eleven counts in a row, none failed, gave ${waiting}, the first of them ${since} ms after the last deposit was handed to the adapter (the first count of all, at ${first.at} ms, gave ${first.n})`
      : `no steady count within 30 s (last count ${waiting ?? "failed"}, ${lost} count(s) failed)`;
    const over = await A.fetch(100000);
    note(5, `the peer's adapter holds ${accepted} of ${COUNT} deposits as accepted; the mediator told it: ${toldText(B)}; ${settled}${lost && steady >= 10 ? ` (${lost} count(s) failed before that row)` : ""}. A fetch that asks for 100000: ${over.ok ? `status 200, ${over.items.length} message(s)` : `status ${over.status} (${over.why})`}`);
    // page through with start_id, ten at a time, releasing nothing; the pages are kept as they came
    const raw = []; const known = new Set(); let start, stopped = null, ended = false;
    for (;;) {
      const f = await A.fetch(10, "DoNotDelete", start);
      if (!f.ok) { stopped = `a request failed: status ${f.status} (${f.why})`; break; }
      raw.push(f.items);
      if (!f.items.length) { ended = true; break; }        // an empty page ends the inbox
      const fresh = f.items.some((x) => !known.has(x.id));
      for (const x of f.items) known.add(x.id);
      if (!fresh) { stopped = "a page that held only messages seen before, which is not the end of the inbox"; break; }
      start = f.items[f.items.length - 1].at;
      if (raw.length > COUNT + 2) { stopped = "more pages than documents"; break; }
    }
    // what was read is said of the pages that were read; a paging that broke off reached no end
    const t = tally(raw, (x) => (x.payload ? docs.findIndex((d) => same(d, x.payload)) : -1));
    const order = t.distinct;
    const read = `${raw.length} page(s) read${ended ? ", the last one empty" : `, then stopped (${stopped}): the end of the inbox was not reached`}`;
    if (!order.length) note(5, `paging with start_id, ten at a time: ${read}; no message was read, so there is nothing to say of order, repeats or release`);
    else {
      note(5, `paging with start_id (the receive_id of the last message of the page before), ten at a time, nothing released: ${read}; on them ${t.raw} entries, ${order.length} different message(s), ${order.length - t.foreign} of them deposited documents; entries whose message came earlier on the same page: ${t.withinPage}, on an earlier page: ${t.acrossPages}; the entries as they came, nothing removed, are deposited documents in the order of deposit, each once: ${t.inOrder ? "yes" : "no"}`);
      const plain = await A.fetch(10);
      const firsts = Math.min(10, order.length);
      note(5, `a fetch of ten without start_id afterwards: ${!plain.ok ? failed(plain) : `${plain.items.length} message(s); they are the first ${firsts} of the order above: ${plain.items.length === firsts && plain.items.every((x, i) => x.id === order[i].id) ? "yes" : "no"}`}`);
      // release all that was read, in lists of at most 100
      let released = 0, notReleased = 0, lists = 0, broke = null; const t0 = now();
      for (let i = 0; i < order.length; i += 100) {
        const r = await A.release(order.slice(i, i + 100).map((x) => x.id));
        if (!r.ok) { broke = answer(r); break; }
        lists++; released += r.released.length; notReleased += r.failed.length;
      }
      const took = now() - t0;
      if (broke) note(5, `release in lists of at most 100: after ${lists} list(s) (${released} released, ${notReleased} failed) ${broke}; what is left was not counted`);
      else {
        await sleep(1000);
        const left = await A.count();
        note(5, `released in ${lists} list(s) of at most 100: ${released} released, ${notReleased} failed, in ${took} ms; a count a second later: ${left === null ? "no measurement: the request failed" : `${left} message(s)`}`);
      }
    }
    const tooMany = await A.release(Array.from({ length: 1000 }, () => hex(rand(32))));
    note(5, `a /delete that names 1000 ids: ${tooMany.ok ? answer(tooMany) : `status ${tooMany.status} (${tooMany.why})`}`);
    close(B);
  }

  // ── 6. the round from both ends
  say("\n6. the device deposits over HTTP, the peer answers, the device fetches and releases the answer");
  {
    const { a, b } = await pair();
    const record = { posts: [], textDropped: 0 };
    const A = await socketDevice("A (HTTP only, this binding's wire over /inbound)", a, b.id.did, httpOnlySocket(record));
    const B = await socketDevice("B", b, a.id.did);
    ends.push(A, B);
    const Ahttp = await httpDevice("A (HTTP only)", a, b);
    const [x, y] = [stand(56), stand(60)];
    const t0 = now();
    const refused = await deposit(A, x);
    const posted = await Promise.all(record.posts);
    const gx = await waitsFor(B, x);
    let line = `deposit over /inbound: ${posted.length ? posted.map((s) => `status ${s}`).join(", ") : "nothing posted"}${refused ? `; the adapter says ${refused}` : ""}; the peer, asked every 100 ms from the answer to the post on, ${gx ? `held it at ${gx.ms} ms` : "did not get it within 8 s"}`;
    if (gx) {
      line += ` and concluded it (${(await conclude(B, gx.c)).text})`;
      const answered = await deposit(B, y);
      const w = await awaits(Ahttp, [y]);
      line += `; the peer's answer (${answered === null ? "its adapter holds it as accepted" : `its adapter says ${answered}`}), asked for over /fetch, was ${arrived(w, [y])}`;
      const id = idOf(w.f, y);
      if (id) {
        const r = await Ahttp.release([id]);
        if (!did(r, id)) line += `; ${undone("the end of the round", r)}`;
        else { const n = await Ahttp.count(); line += `; /delete: ${answer(r)}; a count afterwards: ${n === null ? "no measurement: the request failed" : `${n} message(s)`}; the whole round took ${now() - t0} ms`; }
      }
    }
    note(6, line);
    note(6, `frames this binding's wire had for a socket and no HTTP route took (live delivery, acknowledgements): ${record.textDropped}`);
    close(A); close(B);
  }
  // ── 7. a new authentication between a fetch and its release
  say("\n7. the device authenticates anew between a fetch and its release");
  {
    const { a, b } = await pair();
    const A = await httpDevice("A (HTTP only)", a, b);
    const B = await socketDevice("B", b, a.id.did);
    ends.push(B);
    const docs = [stand(64), stand(70)];
    for (const d of docs) await deposit(B, d);
    const w = await awaits(A, docs);
    if (!w.all) note(7, `no measurement: the two documents were ${arrived(w, docs)}`);
    else {
      const A2 = await httpDevice("A (HTTP only, authenticated anew)", a, b);
      const [id1, id2] = [idOf(w.f, docs[0]), idOf(w.f, docs[1])];
      const r = await A2.release([id1]);
      if (!did(r, id1)) note(7, undone("a release by the new session", r));
      else {
        const old = await A.fetch(10);
        note(7, `the new session releases the first by the id the old one fetched: ${answer(r)}; a fetch under the old token afterwards: ${old.ok ? `status 200, ${holds(old, docs)}` : `status ${old.status} (${old.why})`}`);
      }
      const r2 = await A.release([id2]);
      if (!did(r2, id2)) note(7, `a /delete of the second under the old token: ${r2.ok ? answer(r2) : `status ${r2.status} (${r2.why})`}; nothing follows from it`);
      else note(7, `a /delete of the second under the old token: ${answer(r2)}; a fetch by the new session afterwards: ${holds(await A2.fetch(10), docs)}`);
    }
    close(B);
  }
} catch (e) {
  console.error(`✗ setup broke: ${String(e?.stack ?? e).split("\n").slice(0, 5).join(" | ")}`);
  for (const d of ends) close(d);
  process.exit(1);
}
say("\n── findings ──");
for (const [step, text] of findings) say(`  ${step}. ${text}`);
say("\nLIVE-HTTP-RELEASE-PROBE DONE — a measurement, not a verdict");
process.exit(0);
