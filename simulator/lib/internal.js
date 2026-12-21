// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
export { emptyState, heldOf, triasOf, toOpaque } from './state.js';
export { CODEC, MIGRATIONS, VALIDATORS, decodeState, encodeState, sameState, isKnownDuty, StateCodecError } from './codec.js';
export { SIGNATURE_CLASS } from './receive.js';
export { contactsView, contactView, groupsView, pendingJoinsView, profileView, promptsView, inboxView, deliveryStatusView } from './views.js';
export { DECIDE } from './prompts.js';
export { freezeDeep } from './util-freeze.js';
export { trustModule, ANCHOR_MAPPING_TYPE, TRUST_COMMANDS, lineageSegment, recommitEntries } from './trust/mapping.js';
export { ADMISSION_BOUND, CLASSES, classOn, classOnToward, trusted, lags, newestHeads, newestOf, entryRelationships, activeTuple, findContact, entryOf, feeding, conflicts, joins, supersededIn, anchorSet, tupleByLabel, liveRel, husksOf, } from './trust/state.js';
export { STAR_TYPE, ASSEMBLY_LIMIT, starView, viewDigest, heldAnchors, discardAssemblies, rematchStars, retainInflight } from './trust/star.js';
export { GROUP_STAR_TYPE, groupStarView, sealedOn } from './trust/group-star.js';
export { CONTINUITY_PROBE_TYPE, CONTINUITY_MAPPING_TYPE, NEW_TUPLE, openTuple, chainTuple, substitutePrior } from './trust/continuity.js';
export { unite, lead } from './trust/unite.js';
// the recognition register in the state (codec 12): read and set, used by nothing yet (trust-protocol#271)
export { phaseOf, recognitionOf, withRecognition } from './trust/recognition-holder.js';
export { ENTRY_COMMANDS, mergeEntries, mergeDutiesAfter, mergeable, mergeSettings, rewriteIdentity, splitOff, depart, chainAliases, settleHead, admitPending, } from './trust/entries.js';
export { DUTY_CLASSES, RECONCILED, classOnId, profileDutyId, classOfDuty, owedOn, onFor, onRelationships, classOnDuty, dropOff, followClasses, moveDuties, afterChain, classOnHandler, } from './trust/duties.js';
export { promptsModule, collectDecisions } from './prompts.js';
export { PROFILE_SET, profileIssueDuty, profileTask, profileParts } from './trust/profile.js';
export { identityModule, IDENTITY_COMMANDS, GENERATION_LAST, withLabel, withPairNonce, deviceKeyOf, rotationDutyId, reissueId } from './identity-state.js';
export { stateViolations, transitionViolations, commitViolations, dutyDrops } from './invariants.js';
export { createEngine } from './engine.js';
export { encounterModule, ENCOUNTER_COMMANDS, resolve as resolveChallenge, idsOf as encounterIdsOf, confirmPromptId, standingRequest } from './encounter/ceremony.js';
export { membershipModule, localAccess, MEMBERSHIP_COMMANDS, PRELUDE_REQUEST_TYPE, PRELUDE_REPLY_TYPE, WELCOME_TYPE } from './membership/holder.js';
export { introductionModule, INTRODUCTION_COMMANDS, OFFER_TYPE, ACK_DELAY } from './introduction/holder.js';
// the root-derived carrier identities (Identity §7a.4, §13), for vectors and tests: a host takes
// them from KeyProvider.carrierContext
export { carrierPrincipal, carrierScopedIdentity, CARRIER_INFO_PREFIX, CONNECTION_INFO_PREFIX } from './carrier-identity.js';
