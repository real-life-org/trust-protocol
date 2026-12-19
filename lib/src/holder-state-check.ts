// holder-state-check — the generated HolderStateV11 (holder-state-v11.ts,
// from lib/schemas/holder-state-v11.schema.json, the current codec) and the hand-written
// HolderState (state.ts) held against each other at compile time: every
// schema-shaped state is a HolderState, and every HolderState is
// schema-shaped, but for `codec`, which state.ts keeps a number (the codec
// chain reads states of every version) and the schema pins to 11. A drift
// between the schema and state.ts fails the build. Type-only.
import type { HolderState } from './state.js'
import type { HolderStateV11 } from './holder-state-v11.js'

type Assignable<A, B> = A extends B ? true : false
type Both<A, B> = [Assignable<A, B>, Assignable<B, A>]
export type HolderStateMatchesSchema = Both<Omit<HolderState, 'codec'>, Omit<HolderStateV11, 'codec'>> extends [true, true]
  ? Assignable<HolderStateV11['codec'], HolderState['codec']> extends true ? true : never
  : never
const holds: HolderStateMatchesSchema = true
void holds

// An optional member one of the two lacks does not break assignability, so
// the members of an encounter record are also held against each other by
// name: a member the schema drops, or state.ts adds alone, fails the build.
type RecordOf<S> = S extends { encounter: { records: Record<string, infer R> } } ? R : never
type SameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never
export type EncounterRecordMembersMatch = SameKeys<RecordOf<HolderState>, RecordOf<HolderStateV11>>
const members: EncounterRecordMembersMatch = true
void members

// The same for an outbox item, whose `adopted` (codec 10) is optional.
type OutboxItemOf<S> = S extends { outbox: Record<string, infer I> } ? I : never
export type OutboxItemMembersMatch = SameKeys<OutboxItemOf<HolderState>, OutboxItemOf<HolderStateV11>>
const items: OutboxItemMembersMatch = true
void items

// The same for a contact, whose `petname` (codec 11) is optional.
type ContactOf<S> = S extends { contacts: Record<string, infer C> } ? C : never
export type ContactMembersMatch = SameKeys<ContactOf<HolderState>, ContactOf<HolderStateV11>>
const contacts: ContactMembersMatch = true
void contacts
