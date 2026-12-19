// What a run of pages says (paging.mjs), on synthetic pages for the deposits A, B, C.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tally } from "../paging.mjs";

const rankOf = (e) => ["A", "B", "C"].indexOf(e.id);
const run = (...pages) => { const t = tally(pages.map((p) => p.map((id) => ({ id }))), rankOf); return { ...t, distinct: t.distinct.map((e) => e.id) }; };

test("the control: every deposit once, in order", () => {
  assert.deepEqual(run(["A", "B"], ["C"], []), { distinct: ["A", "B", "C"], raw: 3, withinPage: 0, acrossPages: 0, foreign: 0, inOrder: true });
});
test("a repeat within a page is one message, counted as a repeat, and breaks the order", () => {
  assert.deepEqual(run(["A", "A", "B"], ["C"], []), { distinct: ["A", "B", "C"], raw: 4, withinPage: 1, acrossPages: 0, foreign: 0, inOrder: false });
});
test("a repeat on a later page is counted and breaks the order", () => {
  assert.deepEqual(run(["A", "B"], ["A", "C"], []), { distinct: ["A", "B", "C"], raw: 4, withinPage: 0, acrossPages: 1, foreign: 0, inOrder: false });
});
test("a repeat on the third page is counted", () => {
  const t = run(["A"], ["B"], ["A"]);
  assert.equal(t.acrossPages, 1); assert.equal(t.inOrder, false); assert.deepEqual(t.distinct, ["A", "B"]);
});
test("an id that came within a page and on an earlier one counts within the page once, across once", () => {
  const t = run(["A"], ["A", "A", "B"]);
  assert.deepEqual([t.withinPage, t.acrossPages, t.raw], [1, 1, 4]); assert.deepEqual(t.distinct, ["A", "B"]);
});
test("the wrong order without any repeat", () => {
  const t = run(["B", "A"], ["C"]);
  assert.equal(t.inOrder, false); assert.deepEqual([t.withinPage, t.acrossPages], [0, 0]);
});
test("an entry that is no deposit is foreign and breaks the order", () => {
  const t = run(["A", "X"], ["B"]);
  assert.equal(t.foreign, 1); assert.equal(t.inOrder, false); assert.deepEqual(t.distinct, ["A", "X", "B"]);
});
test("nothing read is not in order", () => {
  assert.equal(run([]).inOrder, false); assert.equal(run().inOrder, false);
});
test("one id under two different deposits repeats and is never in order, whatever the ranks say", () => {
  const ranks = [0, 1, 2]; let i = 0;
  const t = tally([[{ id: "A" }, { id: "A" }, { id: "B" }]], () => ranks[i++]);
  assert.deepEqual([t.withinPage, t.inOrder], [1, false]);
  let j = 0;
  const u = tally([[{ id: "A" }], [{ id: "A" }, { id: "B" }]], () => ranks[j++]);
  assert.deepEqual([u.acrossPages, u.inOrder], [1, false]);
});
