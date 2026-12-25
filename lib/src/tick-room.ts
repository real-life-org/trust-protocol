// tick-room — how a tick is cut where one commit carries only so much (engine.ts, #tickDef). Private: in no entry
// point. The room, its two bounds, and what becomes of a piece that fits no commit are resume-room.ts'; here is what
// a piece of a tick is.
//
// A piece is what must leave in one commit, and nothing more:
//   act        an act of the journal with the documents it alone names. An act kept answers a repeat from its
//              documents, so no document goes before its act; and none is left behind that an acknowledgement could
//              still give another retention than its act had
//   item       a terminal document that no act names
//   effect, prompt, message, challenge, enactment, invite, prelude, ownAck
//              one entry, a row of its own. An entry of a message record, not the whole record
//   ready      the list of the tuples that are ready, one value
//   inflight   the deliveries of one relationship that no document is left of
//   star       the star data over the bound (star.ts, starsWithinBound) that the tuples of one relationship hold
//   probe      the probe kept on one tuple, with its names in the recognition register
//   group, introduction
//              what is over in one of them: one row
//   offer      an introduction offered whose prompt went before this tick
//   retain     what the hook of a module changed without asking (HolderModule.retain), whole; its id the module's name.
//              Where it does not fit beside what the hook asked for, that waits; where it may not go at all nothing of
//              that hook stands
//   key        an address key with its tombstone, and what the modules hold of its tuple (`released`)
//   view       a view of the star or the group star that no sender side names (star.ts, namedViews), last of all
//   discard    as `retain`, of a module's HolderModule.discard
// What only follows from a piece is not asked for: a pair of the recognition register whose document left ends with
// it, and an offer goes with its prompt. The hook that writes it says so to the room (`count`). What a hook finds to do
// whatever else goes does not follow, though it is found beside a piece: an offer that lost its prompt before, a duty
// of recognition that is missing. Counted, it would be blamed on the last piece of the round, which would be set aside
// for it, or the tick would fail where there is none; so it is asked for, or left unnamed (`retain`).
//
// The pieces are asked for in the order of an undivided tick, and once one is left for the next round no further one
// is begun. So a later step sees all of an earlier one gone before it lets anything go: an address key stands as long
// as anything over still claims it.
//
// A tick that is due has something to do, and does something: with nothing taken yet the room is never full, so the
// first piece that does not stand set aside is taken, or it fits no commit and is set aside; where the store refuses
// it alone, it is set aside too (engine.ts, #within). Taken it is gone, and set aside it is nothing to do for a day or
// until a row of it is another one. That holds of every kind alike, since each asks the same room; so what is over
// cannot make the tick due again and again without getting less. What a hook does beside that is its module's to keep:
// one that returns another object with the same rows did nothing (engine.ts, #tickOwed), one that throws makes the
// host come once a day (#tickAt), and one that changes something at every call, whatever it did before, makes every
// tick due.
//
// A piece set aside stays past its time, and what it is stays in force: a retired address key is still accepted, a
// probe still kept. Both rewrite the row of their relationship, so a relationship that grew too large for one commit
// keeps its own; the pieces of every other one go.
import type { WorkPiece } from './events.js'
import type { Room, RowChange } from './resume-room.js'

export type Expiring = 'act' | 'item' | 'effect' | 'prompt' | 'message' | 'ready' | 'challenge' | 'enactment' | 'invite' | 'prelude' | 'ownAck' | 'inflight' | 'star' | 'probe' | 'group' | 'introduction' | 'retain' | 'offer' | 'key' | 'view' | 'discard'

/** A piece of a tick: what lets something go, by its id; `contactId` where it stands in the row of a relationship. */
export const expiry = (what: Expiring, id: string, contactId?: string): WorkPiece =>
  ({ work: 'expiry', ref: `${what}:${id}`, ...(contactId !== undefined ? { contactId } : {}) })

/** Whether a piece may go: it is begun and taken, or there is no room to ask (a hook called without one). */
export const goes = (room: Room | undefined, piece: WorkPiece, rows: readonly RowChange[]): boolean =>
  room === undefined || (room.begin(piece) && room.take(piece, rows))

/** The map at `path` without the entries that are `over` and that may go, each a piece of its own; the same object
 *  where none goes. `beside`: the other rows of the piece of an entry, and what is noted once it went. */
export function leaving<T> (map: Record<string, T>, path: readonly string[], what: Expiring, over: (x: T, key: string) => boolean, room: Room | undefined, beside?: (x: T) => { rows: readonly RowChange[], gone: () => void }): Record<string, T> {
  const gone = new Set<string>()
  for (const [k, x] of Object.entries(map)) {
    if (!over(x, k)) continue
    const more = beside?.(x)
    if (!goes(room, expiry(what, k), [[[...path, k], x, undefined], ...(more?.rows ?? [])])) continue
    gone.add(k)
    more?.gone()
  }
  return without(map, gone)
}

/** (`fromEntries` defines, it does not assign: a key such as `__proto__`, an app's actId, stays an own member) */
export const without = <T>(map: Record<string, T>, gone: ReadonlySet<string>): Record<string, T> =>
  (gone.size === 0 ? map : Object.fromEntries(Object.entries(map).filter(([k]) => !gone.has(k))))
