// The observation windows of the HTTP probe (observe.mjs), over a simulated clock.
import { test } from "node:test";
import assert from "node:assert/strict";
import { afterBreak, awaitFull, handed, setting } from "../observe.mjs";

/** answers: [{ takes, ok, full }] — each request takes `takes` ms of the simulated clock */
function world (answers) {
  let t = 0, i = 0;
  return {
    now: () => t, sleep: async (ms) => { t += ms; },
    ask: async () => { const a = answers[Math.min(i++, answers.length - 1)]; t += a.takes; return { ok: a.ok, isFull: a.full === true, n: i }; },
    full: (a) => a.isFull, asked: () => i,
  };
}
const run = (answers, waitMs) => { const w = world(answers); return awaitFull({ ...w, waitMs }).then((r) => ({ state: r.state, ms: r.ms, asked: r.asked, lost: r.lost, n: r.f.n })); };

test("seen: a full answer inside the window", async () => {
  assert.deepEqual(await run([{ takes: 20, ok: true, full: true }], 100), { state: "seen", ms: 20, asked: 1, lost: 0, n: 1 });
});
test("seen on a later request, failures on the way counted", async () => {
  assert.deepEqual(await run([{ takes: 10, ok: false }, { takes: 10, ok: true }, { takes: 10, ok: true, full: true }], 1000), { state: "seen", ms: 230, asked: 3, lost: 1, n: 3 });
});
test("a full answer that comes back after the window is late, not seen (the review's case: 250 ms, window 100)", async () => {
  assert.deepEqual(await run([{ takes: 250, ok: true, full: true }], 100), { state: "late", ms: 250, asked: 1, lost: 0, n: 1 });
});
test("a late answer that lacks something is no evidence: undetermined without a sample inside the window", async () => {
  const r = await run([{ takes: 250, ok: true }], 100);
  assert.equal(r.state, "undetermined");
});
test("a late lacking answer does not replace the sample inside the window", async () => {
  const r = await run([{ takes: 30, ok: true }, { takes: 400, ok: true }], 150);
  assert.deepEqual([r.state, r.n], ["missing", 1]);
});
test("missing: successes inside the window, none full; a request is started only inside the window, and one that comes back after it does not count", async () => {
  const starts = []; let t = 0, i = 0;
  const r = await awaitFull({ now: () => t, sleep: async (ms) => { t += ms; }, ask: async () => { starts.push(t); t += 40; return { ok: true, n: ++i }; }, full: () => false, waitMs: 300 });
  assert.deepEqual(starts, [0, 140, 280]);                   // each inside the window; the third comes back at 320
  assert.deepEqual([r.state, r.f.n, r.asked], ["missing", 2, 3]);
});
test("undetermined: every request failed", async () => {
  const r = await run([{ takes: 10, ok: false }], 300);
  assert.deepEqual([r.state, r.lost === r.asked], ["undetermined", true]);
});
test("a failure after a success inside the window leaves the success as the sample", async () => {
  const r = await run([{ takes: 10, ok: true }, { takes: 10, ok: false }], 200);
  assert.deepEqual([r.state, r.n, r.lost], ["missing", 1, 1]);
});
test("a window of zero asks once and ends", async () => {
  assert.equal((await run([{ takes: 0, ok: true, full: true }], 0)).state, "seen");
  assert.equal((await run([{ takes: 1, ok: true, full: true }], 0)).state, "late");
});
test("settings: finite and not negative, or refused", () => {
  assert.equal(setting(undefined, 8000), 8000);
  assert.equal(setting("250", 8000), 250);
  assert.equal(setting("0", 8000), 0);
  for (const bad of ["abc", "-1", "Infinity", "NaN", ""]) assert.equal(setting(bad === "" ? " x" : bad, 8000), null, bad);
});
test("a watch: handed is handed however it ended; not handed needs a session that stood at the end", () => {
  assert.deepEqual([handed(true, true), handed(true, false), handed(false, true), handed(false, false)], ["yes", "yes", "no", "not determined"]);
});
test("after a break: the request and what a later fetch gave are named apart; a failed later fetch is neither", () => {
  assert.equal(afterBreak({ cut: true, answered: false }, "there"), "broken off, the id in the later fetch");
  assert.equal(afterBreak({ cut: true, answered: false }, "gone"), "broken off, the id not in the later fetch");
  assert.equal(afterBreak({ cut: false, answered: true }, "gone"), "answered as carried out, the id not in the later fetch");
  assert.equal(afterBreak({ cut: false, answered: false }, "there"), "answered as not carried out, the id in the later fetch");
  assert.equal(afterBreak({ cut: true, answered: false }, "undetermined"), "broken off, the later fetch failed: not determined");
  assert.throws(() => afterBreak({ cut: true, answered: false }, "maybe"));
});
