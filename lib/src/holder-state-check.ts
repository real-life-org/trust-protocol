// holder-state-check — the generated HolderStateV12 (holder-state-v12.ts,
// from lib/schemas/holder-state-v12.schema.json, the current codec) and the hand-written
// HolderState (state.ts) held against each other at compile time: every
// schema-shaped state is a HolderState, and every HolderState is
// schema-shaped, but for `codec`, which state.ts keeps a number (the codec
// chain reads states of every version) and the schema pins to 12. A drift
// between the schema and state.ts fails the build. Type-only.
import type { HolderState } from './state.js'
import type { HolderStateV12 } from './holder-state-v12.js'

type Assignable<A, B> = A extends B ? true : false
type Both<A, B> = [Assignable<A, B>, Assignable<B, A>]
export type HolderStateMatchesSchema = Both<Omit<HolderState, 'codec'>, Omit<HolderStateV12, 'codec'>> extends [true, true]
  ? Assignable<HolderStateV12['codec'], HolderState['codec']> extends true ? true : never
  : never
const holds: HolderStateMatchesSchema = true
void holds

// An optional member one of the two lacks does not break assignability, so
// the members of an encounter record are also held against each other by
// name: a member the schema drops, or state.ts adds alone, fails the build.
type RecordOf<S> = S extends { encounter: { records: Record<string, infer R> } } ? R : never
type SameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never
export type EncounterRecordMembersMatch = SameKeys<RecordOf<HolderState>, RecordOf<HolderStateV12>>
const members: EncounterRecordMembersMatch = true
void members

// The same for an outbox item, whose `adopted` (codec 10) is optional.
type OutboxItemOf<S> = S extends { outbox: Record<string, infer I> } ? I : never
export type OutboxItemMembersMatch = SameKeys<OutboxItemOf<HolderState>, OutboxItemOf<HolderStateV12>>
const items: OutboxItemMembersMatch = true
void items

// The same for a contact, whose `petname` (codec 11) is optional.
type ContactOf<S> = S extends { contacts: Record<string, infer C> } ? C : never
export type ContactMembersMatch = SameKeys<ContactOf<HolderState>, ContactOf<HolderStateV12>>
const contacts: ContactMembersMatch = true
void contacts

// The same for a stored record of the own devices' stock (codec 12), whose `filed` is optional.
type OwnStoredOf<S> = S extends { own: { records: Record<string, infer R> } } ? R : never
export type OwnStoredMembersMatch = SameKeys<OwnStoredOf<HolderState>, OwnStoredOf<HolderStateV12>>
const stored: OwnStoredMembersMatch = true
void stored
