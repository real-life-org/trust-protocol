// holder-state-check — the generated HolderStateV10 (holder-state-v10.ts,
// from lib/schemas/holder-state-v10.schema.json, the current codec) and the hand-written
// HolderState (state.ts) held against each other at compile time: every
// schema-shaped state is a HolderState, and every HolderState is
// schema-shaped, but for `codec`, which state.ts keeps a number (the codec
// chain reads states of every version) and the schema pins to 10. A drift
// between the schema and state.ts fails the build. Type-only.
import type { HolderState } from './state.js'
import type { HolderStateV10 } from './holder-state-v10.js'

type Assignable<A, B> = A extends B ? true : false
type Both<A, B> = [Assignable<A, B>, Assignable<B, A>]
export type HolderStateMatchesSchema = Both<Omit<HolderState, 'codec'>, Omit<HolderStateV10, 'codec'>> extends [true, true]
  ? Assignable<HolderStateV10['codec'], HolderState['codec']> extends true ? true : never
  : never
const holds: HolderStateMatchesSchema = true
void holds

// An optional member one of the two lacks does not break assignability, so
// the members of an encounter record are also held against each other by
// name: a member the schema drops, or state.ts adds alone, fails the build.
type RecordOf<S> = S extends { encounter: { records: Record<string, infer R> } } ? R : never
type SameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never
export type EncounterRecordMembersMatch = SameKeys<RecordOf<HolderState>, RecordOf<HolderStateV10>>
const members: EncounterRecordMembersMatch = true
void members

// The same for an outbox item, whose `adopted` (codec 10) is optional.
type OutboxItemOf<S> = S extends { outbox: Record<string, infer I> } ? I : never
export type OutboxItemMembersMatch = SameKeys<OutboxItemOf<HolderState>, OutboxItemOf<HolderStateV10>>
const items: OutboxItemMembersMatch = true
void items
