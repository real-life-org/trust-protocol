// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// util-turn — work over a whole stock in pieces, with the event loop turning in between. Private: in no entry point.
//
// A piece of work is written once, as a generator that yields between its pieces how much it has done since (characters,
// about). Who may not wait drains it (`drained`); who may lets the loop turn (`inTurns`). There is no second form of it.
/** One turn of the event loop: a task of its own, so that a display can draw and an input be heard. By a message channel
 *  where the host has one: a browser holds timers back, by a second and more in a page that is not seen. */
export const turn = () => new Promise((resolve) => {
    if (typeof MessageChannel !== 'function') {
        setTimeout(resolve, 0);
        return;
    }
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); }; // an open port would keep a process alive
    port2.postMessage(0);
});
/** How much is done between two turns. */
export const TURN_WORK = 1 << 20;
/** The result of the work, without a pause. */
export function drained(work) {
    for (;;) {
        const step = work.next();
        if (step.done === true)
            return step.value;
    }
}
/** The result of the work, with a turn each time TURN_WORK was done. */
export async function inTurns(work) {
    let done = 0;
    for (;;) {
        const step = work.next();
        if (step.done === true)
            return step.value;
        done += step.value;
        if (done >= TURN_WORK) {
            done = 0;
            await turn();
        }
    }
}
