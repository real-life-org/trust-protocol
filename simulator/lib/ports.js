// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
export const RECEIVER_REFUSAL_CODES = [
    'malformedRequest', 'unsupportedType', 'unsupportedVersion', 'unsupportedExtension',
    'proofRequired', 'proofInvalid', 'permissionDenied',
    'wrongRecipient', 'identityMismatch', 'cancelled', 'taskFailed',
];
export const DELIVERY_FAILURES = ['unroutable', 'oversize', 'expired-by-adapter-policy', 'rejected-by-receiver'];
export const PRE_TRANSPORT_REASONS = ['offline', 'transport-unreachable', 'carrier-refused-retriable'];
/**
 * What keeps `x`, plain data, from being a `DeliveryReport`; null where it is one. The form alone, whatever document
 * it names and whether the holder knows it: the one place where `report` and `reportBatch` ask it (engine.ts). `late`
 * may be missing: the holder takes lateness from its own history. Members the form does not know are no fault.
 */
export function reportFault(x) {
    if (x === null || typeof x !== 'object' || Array.isArray(x))
        return 'it is no object';
    const r = x;
    const among = (set, v) => typeof v === 'string' && set.includes(v);
    if (typeof r.digest !== 'string')
        return 'its digest is no text';
    if (r.resend !== undefined && !(Number.isSafeInteger(r.resend) && r.resend > 0))
        return 'its resend is no number of an answer';
    switch (r.status) {
        case 'accepted': return r.held === undefined || r.held === true ? null : 'held is true or missing';
        case 'delivered': return r.late === undefined || typeof r.late === 'boolean' ? null : 'late is a boolean';
        case 'awaiting-transport': return among(PRE_TRANSPORT_REASONS, r.reason) ? null : `no reason to wait: ${String(r.reason)}`;
        case 'failed':
            if (!among(DELIVERY_FAILURES, r.reason))
                return `no reason of a failure: ${String(r.reason)}`;
            return r.reason !== 'rejected-by-receiver' || among(RECEIVER_REFUSAL_CODES, r.code) ? null : `no code of a refusal: ${String(r.code)}`;
        default: return `unknown report status ${String(r.status)}`;
    }
}
