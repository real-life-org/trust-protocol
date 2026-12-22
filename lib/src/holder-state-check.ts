// holder-state-check — the generated HolderStateV16 (holder-state-v16.ts,
// from lib/schemas/holder-state-v16.schema.json, the current codec) and the hand-written
// HolderState (state.ts) held against each other at compile time: every
// schema-shaped state is a HolderState, and every HolderState is
// schema-shaped, but for `codec`, which state.ts keeps a number (the codec
// chain reads states of every version) and the schema pins to 16. A drift
// between the schema and state.ts fails the build. Type-only.
import type { HolderState } from './state.js'
import type { HolderStateV16 } from './holder-state-v16.js'

type Assignable<A, B> = A extends B ? true : false
type Both<A, B> = [Assignable<A, B>, Assignable<B, A>]
export type HolderStateMatchesSchema = Both<Omit<HolderState, 'codec' | 'recognition'>, Omit<HolderStateV16, 'codec' | 'recognition'>> extends [true, true]
  ? Assignable<HolderStateV16['codec'], HolderState['codec']> extends true ? true : never
  : never
const holds: HolderStateMatchesSchema = true
void holds

// An optional member one of the two lacks does not break assignability, so
// the members of an encounter record are also held against each other by
// name: a member the schema drops, or state.ts adds alone, fails the build.
type RecordOf<S> = S extends { encounter: { records: Record<string, infer R> } } ? R : never
type SameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never
export type EncounterRecordMembersMatch = SameKeys<RecordOf<HolderState>, RecordOf<HolderStateV16>>
const members: EncounterRecordMembersMatch = true
void members

// The same for an outbox item, whose `adopted` (codec 10) is optional.
type OutboxItemOf<S> = S extends { outbox: Record<string, infer I> } ? I : never
export type OutboxItemMembersMatch = SameKeys<OutboxItemOf<HolderState>, OutboxItemOf<HolderStateV16>>
const items: OutboxItemMembersMatch = true
void items

// The same for a contact, whose `petname` (codec 11) is optional.
type ContactOf<S> = S extends { contacts: Record<string, infer C> } ? C : never
export type ContactMembersMatch = SameKeys<ContactOf<HolderState>, ContactOf<HolderStateV16>>
const contacts: ContactMembersMatch = true
void contacts

// The same for a stored record of the own devices' stock (codec 13).
type OwnStoredOf<S> = S extends { own: { records: Record<string, infer R> } } ? R : never
export type OwnStoredMembersMatch = SameKeys<OwnStoredOf<HolderState>, OwnStoredOf<HolderStateV16>>
const stored: OwnStoredMembersMatch = true
void stored

// The members of the state itself, whose `recognition` is required from codec 16 on.
export type HolderStateMembersMatch = SameKeys<HolderState, HolderStateV16>
const top: HolderStateMembersMatch = true
void top

// The field `recognition` (codec 16: its phase, and the register where it is
// active) against the schema's: the register's lists are readonly in
// pair-register.ts and recognition.ts and plain in the generated type, so it
// is held without the readonly marks; that is the one difference allowed. The
// phases are held one by one, and the members of the active form and of a
// pair's record also by name.
type Writable<T> = T extends readonly (infer E)[] ? Array<Writable<E>> : T extends object ? { -readonly [K in keyof T]: Writable<T[K]> } : T
type RecognitionOf<S> = S extends { recognition: infer R } ? R : never
type PhaseOf<S, P> = Extract<RecognitionOf<S>, { phase: P }>
export type RecognitionPhasesMatch = [RecognitionOf<HolderState>['phase'], RecognitionOf<HolderStateV16>['phase']] extends [infer A, infer B] ? Both<A, B> extends [true, true] ? true : never : never
const phases: RecognitionPhasesMatch = true
void phases
export type RecognitionMatchesSchema = [
  Both<Writable<PhaseOf<HolderState, 'off'>>, PhaseOf<HolderStateV16, 'off'>>,
  Both<Writable<PhaseOf<HolderState, 'pending'>>, PhaseOf<HolderStateV16, 'pending'>>,
  Both<Writable<PhaseOf<HolderState, 'active'>>, PhaseOf<HolderStateV16, 'active'>>,
] extends [[true, true], [true, true], [true, true]] ? true : never
const recognition: RecognitionMatchesSchema = true
void recognition
export type RecognitionMembersMatch = [SameKeys<PhaseOf<HolderState, 'off'>, PhaseOf<HolderStateV16, 'off'>>, SameKeys<PhaseOf<HolderState, 'pending'>, PhaseOf<HolderStateV16, 'pending'>>, SameKeys<PhaseOf<HolderState, 'active'>, PhaseOf<HolderStateV16, 'active'>>] extends [true, true, true] ? true : never
const recognitionMembers: RecognitionMembersMatch = true
void recognitionMembers
type PairRecordOf<S> = PhaseOf<S, 'active'> extends { register: { pairs: Readonly<Record<string, infer P>> } } ? P : never
export type PairRecordMembersMatch = SameKeys<PairRecordOf<HolderState>, PairRecordOf<HolderStateV16>>
const pairRecords: PairRecordMembersMatch = true
void pairRecords
