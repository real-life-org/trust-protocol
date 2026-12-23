// pickup-cost-log.mjs — the log of live-pickup-cost-probe.mjs, and the one place where a verdict is drawn from it.
// Pure, tested in test/pickup-cost-log.test.mjs.
//
// The functions on the wire (pickup-cost-io.mjs) write an entry when something was sent, received or seen, with its
// time and the account it concerns. Nothing else enters a verdict: not the settings, not the plan. The plan
// (`claimsOf`) says which checks are wanted; whether one was carried out, and what it showed, is read from the
// entries. A check that lacks an entry it needs is "not run", decided once, in `conclude`.
//
// Entries, all with `n` (their order), `at` (ms) and `kind`:
//   signin   acct                              a recipient's first sign-in gave a token
//   sent     acct what [k]                     a deposit, or the control's status-request, was handed to the wire
//   deposit  acct k state [id code httpStatus why]   what the answer to it showed (readDeposit)
//   look     acct step method outcome …        what one look showed (judgeFetch, judgeSocket, judgeStatus), its cost
//   inbox    acct step state ids [why]         a full fetch of an account's inbox (readFetch)
//   frame    acct step id                      a TSP frame came on a socket
//   ack      acct step id                      an acknowledgement of this message was sent
//   kill     step [gaveUp]                     SIGKILL went to the child
//   end      step code signal                  the child ended
//   socket   acct step state [why]             the control's socket: "open", "failed", "closed"
//   change   acct step                         the control's live-delivery-change got its threaded status
//   reply    acct step type threaded           a message came on the control's socket
//   waited   acct step ms                      the control waited this long after its request

const PEER = /^did:peer:2\./;

/** The probe's settings, read once before anything runs: { settings } or { error }. A setting that would leave a
 *  check empty, or a combination that shows nothing, is refused here instead of being answered later. */
export function readSettings (env) {
  const bad = (error) => ({ error });
  const has = (k) => env[k] !== undefined;
  for (const k of ["ABORT_MS", "SOCKET_STATUS"]) if (has(k)) return bad(`${k} is no setting of this probe`);
  const int = (k, d, lo, hi = 1e9) => { const v = env[k] ?? String(d); return /^[0-9]+$/.test(v) && Number(v) >= lo && Number(v) <= hi ? Number(v) : null; };
  const list = (k, d, ok) => { const v = (env[k] ?? d).split(",").map((s) => s.trim()); return v.every(ok) && new Set(v).size === v.length ? v : null; };
  const count = (s) => /^[1-9][0-9]{0,4}$/.test(s);
  const ack = env.ACK ?? null;
  if (ack !== null && !["child", "fetch", "socket"].includes(ack)) return bad(`ACK "${ack}": the counter-run names the one look that acknowledges: child, fetch or socket (a status names no ids to acknowledge)`);
  if (ack !== null) for (const k of ["METHODS", "AUTH", "PARALLEL", "EDGE", "BUDGET_MS"]) if (has(k)) return bad(`${k} has no meaning with ACK: the counter-run is one look and the check after it`);
  if (!PEER.test(env.MEDIATOR_DID ?? "")) return bad("MEDIATOR_DID must be the did:peer:2 of the local test mediator: it carries its endpoints itself, so nothing is asked over the network to read them");
  const s = {
    MEDIATOR_DID: env.MEDIATOR_DID, ACK: ack,
    COUNTS: list("COUNTS", ack ? "10" : "10,300", count)?.map(Number),
    PARALLEL: list("PARALLEL", ack ? "1" : "1,8,32", count)?.map(Number),
    METHODS: ack ? (ack === "child" ? [] : [ack]) : list("METHODS", "fetch,socket,status", (m) => ["fetch", "socket", "status"].includes(m)),
    AUTH: ack ? ["token"] : list("AUTH", "full,token", (m) => ["full", "token"].includes(m)),
    EDGE: ack || env.EDGE === "" ? [] : list("EDGE", "99,100,101", count)?.map(Number),
    MAIL_EVERY: int("MAIL_EVERY", 3, 1), MAIL_PER: int("MAIL_PER", 2, 1, 99), MSG_BYTES: int("MSG_BYTES", 1100, 1, 100000),
    BUDGET_MS: int("BUDGET_MS", 30000, 1), CHECK_MS: int("CHECK_MS", 10000, 1), ABORT_MS: 200, CONTROL_MS: 2000,
  };
  for (const [k, v] of Object.entries(s)) if ((v === null || v === undefined) && k !== "ACK") return bad(`${k} "${env[k]}" is empty, repeated or out of range`);
  return { settings: s };
}

export function openLog (now) {
  const entries = [];
  return { entries, add (kind, fields = {}) { const e = { ...fields, n: entries.length + 1, at: now(), kind }; entries.push(e); return e; } };
}

/** The checks a run is to make, by name. It proves nothing: a check counts only by its entries. */
export function claimsOf (s) {
  const judged = [], apart = [];
  for (const n of s.COUNTS) {
    const group = String(n);
    judged.push({ kind: "presence", name: `presence before looking (${n})`, group, step: "before" });
    if (s.ACK) judged.push({ kind: "counter", name: `counter-run ACK=${s.ACK} (${n})`, group, step: s.ACK === "child" ? "abort" : "matrix" });
    else {
      judged.push({ kind: "presence", name: `presence after the killed child (${n})`, group, step: "abort", abortMs: s.ABORT_MS });
      judged.push({ kind: "presence", name: `presence after the looks (${n})`, group, step: "matrix", methods: s.METHODS });
    }
  }
  if (!s.ACK) {
    for (const c of s.EDGE) apart.push({ kind: "boundary", name: `boundary ${c}`, group: `edge ${c}` });
    for (const live of [false, true]) apart.push({ kind: "control", name: `status-request on a socket ${live ? "with" : "without"} live delivery`, group: `control ${live ? "live" : "plain"}`, live, waitMs: s.CONTROL_MS });
  }
  return { judged, apart };
}

const inGroup = (e, group) => e.acct === group || e.acct?.startsWith(`${group}/`);
const tally = (xs) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())].map(([x, c]) => (c > 1 ? `${c} x ${x}` : x)).slice(0, 3).join("; ");
const plural = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;

/** The deposits of a group: each needs the entry that it was sent and the entry of its answer. A refused one is
 *  known not to be there; an undetermined one leaves open how many messages wait. Gives account → stored ids. */
function deposits (log, group, r) {
  const of = (kind) => log.filter((e) => e.kind === kind && inGroup(e, group) && (kind !== "sent" || e.what === "deposit"));
  const sent = new Map(of("sent").map((e) => [`${e.acct}#${e.k}`, e])), answers = new Map(of("deposit").map((e) => [`${e.acct}#${e.k}`, e]));
  for (const k of new Set([...sent.keys(), ...answers.keys()])) {
    r.need(`deposit ${k} sent`, [sent.get(k)]); r.need(`an answer to deposit ${k}`, [answers.get(k)]);
  }
  const all = [...answers.values()], st = (s) => all.filter((d) => d.state === s);
  r.need("a deposit shown stored", st("stored"));
  const stored = new Map();
  for (const d of st("stored")) stored.set(d.acct, (stored.get(d.acct) ?? new Set()).add(d.id));
  return { all, stored, total: st("stored").length, refused: st("refused"), undetermined: st("undetermined") };
}

const RULES = {
  /** Every deposit of the group was shown stored, and every account signed in. */
  setup (log, c, r) {
    const d = deposits(log, c.group, r);
    const signins = log.filter((e) => e.kind === "signin" && inGroup(e, c.group));
    r.need("an account signed in", signins);
    for (const acct of d.stored.keys()) r.need(`the sign-in of ${acct}`, signins.filter((e) => e.acct === acct));
    if (d.refused.length) r.open(`${plural(d.refused.length, "deposit")} refused (${tally(d.refused.map((x) => x.code))})`, d.refused);
    if (d.undetermined.length) r.open(`${plural(d.undetermined.length, "deposit")} undetermined (${tally(d.undetermined.map((x) => x.why))})`, d.undetermined);
    r.says = `${plural(signins.length, "account")} signed in; of ${plural(d.all.length, "deposit")} ${d.total} stored, ${d.refused.length} refused, ${d.undetermined.length} undetermined`;
    return { ...d, signins };
  },

  /** After what the step names (the killed child, or complete looks), every inbox of the group was read again, and
   *  every stored message is in the inbox of its own account. */
  presence (log, c, r) {
    const d = RULES.setup(log, c, r);
    const step = log.filter((e) => e.step === c.step && (e.acct === undefined || inGroup(e, c.group)) && (e.group ?? c.group) === c.group);
    let after = Math.max(0, ...d.all.map((e) => e.n));
    if (c.abortMs !== undefined) {
      const frame = step.find((e) => e.kind === "frame" && d.stored.get(e.acct)?.has(e.id));
      const kill = step.find((e) => e.kind === "kill" && !e.gaveUp), end = step.find((e) => e.kind === "end"), gaveUp = step.find((e) => e.kind === "kill" && e.gaveUp);
      r.need("a stored test message that reached the child", [frame]); r.need("the kill after it", [kill]); r.need("the child's end", [end]);
      if (gaveUp) r.open("no stored test message reached the child in time; it was given up", [gaveUp]);
      if (frame && kill && !(kill.at - frame.at >= c.abortMs)) r.open(`the kill came ${(kill.at - frame.at).toFixed(1)} ms after the first stored test message, not ${c.abortMs}`, [frame, kill]);
      if (end && !(end.signal === "SIGKILL" && kill && end.n > kill.n)) r.open(`the child ended by ${end.signal ?? `code ${end.code}`}, not by the kill`, [end]);
      if (frame && kill && end) r.also.push(`the child was killed ${Math.floor(kill.at - frame.at)} ms after its first stored test message and ended by ${end.signal ?? `code ${end.code}`}`);
      after = Math.max(after, end?.n ?? 0);
    }
    const looks = step.filter((e) => e.kind === "look");
    for (const m of c.methods ?? []) {
      for (const acct of d.stored.keys()) {
        const of = looks.filter((e) => e.method === m && e.acct === acct);
        const whole = of.filter((e) => ["mail", "mismatch"].includes(e.outcome));
        r.need(`a ${m} look at ${acct}`, of.length ? (whole.length ? whole : of) : []);
        if (of.length && !whole.length) r.open(`no ${m} look at ${acct} had a whole answer`, of);
      }
      r.also.push(`after ${plural(looks.filter((e) => e.method === m).length, `${m} look`)}`);
    }
    after = Math.max(after, ...looks.map((e) => e.n), ...step.filter((e) => e.kind === "ack").map((e) => e.n));
    let there = 0; const gone = [], accounts = new Set([...d.signins.map((e) => e.acct), ...d.stored.keys()]);
    for (const acct of accounts) {
      const box = step.filter((e) => e.kind === "inbox" && e.acct === acct && e.n > after).at(-1);
      r.need(`the inbox of ${acct} read after it`, [box]);
      if (!box) continue;
      if (box.state === "foreign") { r.against(`${acct}: ${box.why}`, [box]); continue; }
      if (box.state !== "read") { r.open(`the inbox of ${acct} could not be read (${box.why})`, [box]); continue; }
      const lost = [...(d.stored.get(acct) ?? [])].filter((id) => !box.ids.includes(id));
      there += (d.stored.get(acct)?.size ?? 0) - lost.length;
      if (lost.length) { gone.push(...lost.map((id) => ({ acct, id }))); r.against(`${plural(lost.length, "stored message")} not in the inbox of ${acct}`, [box]); }
    }
    r.says = `${there} of ${d.total} stored messages read back from their own accounts`;
    return { ...d, gone, step, after };
  },

  /** A look acknowledged stored messages, and exactly those are gone: the presence check sees a loss. */
  counter (log, c, r) {
    const p = conclude(log, { ...c, kind: "presence" });
    const d = deposits(log, c.group, r);
    const acks = log.filter((e) => e.kind === "ack" && e.step === c.step && d.stored.get(e.acct)?.has(e.id));
    r.need("an acknowledgement sent for a stored test message", acks);
    const last = Math.max(0, ...acks.map((e) => e.n));
    let gone = 0; const ids = new Set(acks.map((e) => e.id));
    for (const acct of new Set(acks.map((e) => e.acct))) {
      const box = log.filter((e) => e.kind === "inbox" && e.step === c.step && e.acct === acct && e.n > last).at(-1);
      r.need(`the inbox of ${acct} read after it`, [box]);
      if (!box) continue;
      if (box.state !== "read") { r.open(`the inbox of ${acct} could not be read (${box.why})`, [box]); continue; }
      const left = acks.filter((e) => e.acct === acct && box.ids.includes(e.id));
      gone += new Set(acks.filter((e) => e.acct === acct && !box.ids.includes(e.id)).map((e) => e.id)).size;
      if (left.length) r.open(`${plural(left.length, "acknowledged message")} of ${acct} still there`, left);
    }
    if (ids.size && p.verdict !== "fail") r.open(`the presence check after it did not fail (${p.verdict})`, acks);
    r.says = `${ids.size} of ${plural(d.total, "stored message")} acknowledged, ${gone} of these gone; the presence check: ${p.verdict.toUpperCase()}, ${p.says}`;
  },

  /** What one sender's deposits to one account came to, and what each look showed of them. */
  boundary (log, c, r) {
    const d = deposits(log, c.group, r);
    const first = d.all.find((e) => e.state !== "stored");
    const parts = [`${d.total} stored, ${d.refused.length} refused, ${d.undetermined.length} undetermined${first ? ` (first ${first.state === "refused" ? "not stored" : "not confirmed"}: #${first.k}, ${first.state}${first.code ? ` ${first.code}, HTTP ${first.httpStatus}` : `: ${first.why}`})` : ""}`];
    if (d.undetermined.length) r.open(`how many wait is open: ${plural(d.undetermined.length, "deposit")} undetermined`, d.undetermined);
    for (const m of ["fetch", "status", "socket"]) {
      const e = log.filter((x) => x.kind === "look" && x.step === "boundary" && x.acct === c.group && x.method === m).at(-1);
      r.need(`a ${m} look`, [e]);
      if (!e) continue;
      const whole = ["mail", "empty", "mismatch"].includes(e.outcome);
      if (!whole) { r.open(`${m}: ${e.outcome} (${e.why})`, [e]); parts.push(`${m}: ${e.outcome} (${e.why})`); continue; }
      if (e.outcome === "mismatch" && !d.undetermined.length) r.against(`${m}: ${e.why}`, [e]);
      if (m === "status") parts.push(`status names ${e.own}${e.own === d.total ? ", as many as shown stored" : `, ${d.total} shown stored`} (a count, no ids)`);
      else parts.push(`${m} shows ${e.own} of the ${d.total} shown stored by id${e.unknown ? ` and ${e.unknown} more` : ", no other"}`);
    }
    r.says = parts.join("; ");
  },

  /** Whether a status-request on a socket is answered: by a status threaded to it, or not, after the whole wait. */
  control (log, c, r) {
    const of = (kind) => log.filter((e) => e.kind === kind && e.acct === c.group && e.step === "control");
    const open = of("socket").find((e) => e.state === "open"), sent = of("sent")[0], failed = of("socket").find((e) => e.state !== "open");
    r.need("the socket open", [open]);
    if (c.live) r.need("a status to the live-delivery-change before the request", [of("change").find((e) => !sent || e.n < sent.n)]);
    r.need("the request sent", [sent]);
    const answer = of("reply").find((e) => e.threaded && sent && e.n > sent.n), waited = of("waited").find((e) => e.ms >= c.waitMs);
    r.need("a threaded status, or the whole wait", [answer ?? waited]);
    if (!answer && failed) r.open(`the socket ${failed.state} (${failed.why ?? "no reason"})`, [failed]);
    const other = of("reply").filter((e) => !e.threaded).map((e) => e.type);
    r.says = `${answer ? "answered by a status threaded to it" : waited && !failed ? `no status threaded to it within ${c.waitMs} ms, the socket open` : "not determined"}${other.length ? `; other messages: ${tally(other)}` : ""}`;
  },
};

/** The one place where a verdict is made. `claim` names a check; its rule gathers which entries it needs, which
 *  speak against it and which leave it open. In this order: "fail" where an entry shows the opposite, "not run"
 *  where a needed entry is missing, "open" where an entry leaves it undetermined, "pass" otherwise. `rests` are the
 *  numbers of the entries it stands on. */
export function conclude (log, claim) {
  const needs = [], against = [], open = [], also = [];
  const r = {
    also, says: "",
    need: (what, entries) => needs.push({ what, entries: entries.filter(Boolean) }),
    against: (why, entries) => against.push({ why, entries }), open: (why, entries) => open.push({ why, entries }),
  };
  RULES[claim.kind](log, claim, r);
  const absent = needs.filter((x) => !x.entries.length);
  const verdict = against.length ? "fail" : absent.length ? "not run" : open.length ? "open" : "pass";
  const why = (against.length ? against.map((x) => x.why) : [...absent.map((x) => `no entry for: ${x.what}`), ...open.map((x) => x.why)]);
  const rests = [...new Set([...needs, ...against, ...open].flatMap((x) => x.entries.map((e) => e.n)))].sort((a, b) => a - b);
  return { name: claim.name, kind: claim.kind, verdict, says: [r.says, ...also].filter(Boolean).join("; "), why: [...new Set(why)], rests };
}

/** A conclusion as a line: the verdict, what was seen, why it is not a pass, and which entries it stands on. */
export function lineOf (log, c) {
  const word = c.kind === "presence" || c.verdict === "fail" ? c.verdict.toUpperCase() : c.verdict === "pass" ? "SHOWN" : c.verdict.toUpperCase();
  const on = new Set(c.rests), kinds = new Map(); for (const e of log) if (on.has(e.n)) kinds.set(e.kind, (kinds.get(e.kind) ?? 0) + 1);
  const why = c.why.length ? ` — ${c.why.slice(0, 3).join("; ")}${c.why.length > 3 ? `; and ${c.why.length - 3} more` : ""}` : "";
  return `${word} ${c.name}: ${c.says}${why} [${c.rests.length ? `log ${c.rests[0]}–${c.rests.at(-1)}: ${[...kinds].map(([k, v]) => `${v} ${k}`).join(", ")}` : "no entries"}]`;
}

/** The end of a run from its judged conclusions: { exit, text }. It names the checks it covers and claims nothing
 *  beyond them. A normal run: 0 every check passed, 1 one failed, 3 one is open or was not run (or there was none).
 *  A counter-run never passes: 1 where the loss it provokes was shown, as the presence check must then fail; 3
 *  where it was not. */
export function finish (conclusions) {
  const names = (v) => conclusions.filter((c) => v.includes(c.verdict)).map((c) => c.name).join(", ");
  const undone = names(["open", "not run"]), failed = names(["fail"]);
  const counter = conclusions.filter((c) => c.kind === "counter");
  if (counter.length) {
    if (!undone && !failed) return { exit: 1, text: `PICKUP-COST COUNTER-RUN SHOWN — acknowledged messages are gone and the presence check fails: ${counter.map((c) => c.name).join(", ")}` };
    return { exit: 3, text: `PICKUP-COST COUNTER-RUN NOT SHOWN — ${[undone, failed].filter(Boolean).join(", ")}` };
  }
  if (failed) return { exit: 1, text: `PICKUP-COST FAIL — ${failed}` };
  if (undone || !conclusions.length) return { exit: 3, text: `PICKUP-COST OPEN — ${undone || "no check was made"}` };
  return { exit: 0, text: `PICKUP-COST PASS — every test message shown stored was read back from its own account at these checks: ${names(["pass"])}. The single looks, the boundary and the controls are reported apart and are no part of this` };
}
