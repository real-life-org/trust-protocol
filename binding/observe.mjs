// observe.mjs — the observation windows of live-http-release-probe.mjs. Pure over an injected clock, so the
// windows are tested without a mediator (test/observe.test.mjs).

/** A setting in milliseconds or a count: finite and not negative, or null (the caller refuses the run). A NaN
 *  deadline would never end a wait, and a NaN or negative margin would end one at once. */
export function setting (value, fallback) {
  const n = Number(value ?? fallback);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Asks until an answer holds everything, within a window of `waitMs` from the first request on.
 *
 *  `ask()` gives one answer with `ok` (the request succeeded); `full(answer)` says whether it holds everything.
 *  An answer counts for the window only if it came back inside it: one that comes back later says nothing of the
 *  window, whatever it holds, and no request is started once the window is over. Four outcomes, kept apart:
 *
 *    seen          an answer inside the window held everything (`ms`: when it came back)
 *    missing       at least one answer inside the window succeeded, and the last of them lacked something
 *    late          no answer inside the window held everything, and one that came back after it did
 *                  (`ms`: when): it is there, but not shown to have been there within the window
 *    undetermined  no answer inside the window succeeded, and none after it held everything
 *
 *  `f`: the answer the outcome rests on (seen, late: the full one; missing: the last success inside the window;
 *  undetermined: the last answer of all). `asked`, `lost`: requests made, and those of them that failed. */
export async function awaitFull ({ ask, full, waitMs, now, sleep, gap = 100 }) {
  const t0 = now(); let inside = null, last = null, asked = 0, lost = 0;
  const end = (state, f, ms) => ({ state, f, ms, asked, lost });
  for (;;) {
    last = await ask(); asked++;
    const at = now() - t0;
    if (!last.ok) lost++;
    if (at > waitMs) {                                       // came back after the window: no evidence about it
      if (last.ok && full(last)) return end("late", last, at);
      return inside ? end("missing", inside, at) : end("undetermined", last, at);
    }
    if (last.ok) { if (full(last)) return end("seen", last, at); inside = last; }
    if (at + gap > waitMs) return inside ? end("missing", inside, at) : end("undetermined", last, at);
    await sleep(gap);
  }
}

/** What a watch of a socket says of one document. A document that was handed was handed, however the watch
 *  ended. "Not handed" needs a session that stood at the end of the watch; otherwise it is not determined. */
export const handed = (got, atEnd) => (got ? "yes" : atEnd ? "no" : "not determined");

/** What was seen after a request that may have been broken off. `request`: `cut` (the probe ended it before a
 *  complete answer was read) and `answered` (an answer was read that says the request was carried out).
 *  `presence`: whether the document's id was in a later fetch that succeeded, "there" or "gone", or
 *  "undetermined" where none succeeded. The outcome names both and claims no more: "not in the later fetch"
 *  is what one fetch gave, by whatever cause. A failed later fetch never reads as either. */
export function afterBreak (request, presence) {
  const asked = request.cut ? "broken off" : request.answered ? "answered as carried out" : "answered as not carried out";
  if (presence === "undetermined") return `${asked}, the later fetch failed: not determined`;
  if (presence !== "there" && presence !== "gone") throw new Error(`afterBreak: presence is "there", "gone" or "undetermined", not ${JSON.stringify(presence)}`);
  return `${asked}, the id ${presence === "there" ? "in" : "not in"} the later fetch`;
}
