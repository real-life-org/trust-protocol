// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
// json-names — whether a JSON text names a member twice in one object.
// Internal: jws and did-log read foreign JSON text through it; no entry
// point exports it.
/**
 * Whether a JSON text (one JSON.parse took) names a member twice in one
 * object. JSON.parse keeps the last of two equal names silently (RFC 8259
 * 4: "The names within an object SHOULD be unique"); a JWS whose header or
 * payload reads differently in two parsers is refused here. Names are
 * compared after their escapes are decoded (`"a"` and `"\u0061"` are one
 * name). Iterative: the depth of the text does not reach the stack.
 */
export function namesTwice(text) {
    const stack = []; // a Set per open object, null per open array
    let atName = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"') {
            let j = i + 1;
            while (text[j] !== '"')
                j += text[j] === '\\' ? 2 : 1;
            const top = stack[stack.length - 1];
            if (top && atName) {
                const name = JSON.parse(text.slice(i, j + 1));
                if (top.has(name))
                    return true;
                top.add(name);
                atName = false;
            }
            i = j;
        }
        else if (c === '{') {
            stack.push(new Set());
            atName = true;
        }
        else if (c === '[') {
            stack.push(null);
            atName = false;
        }
        else if (c === '}' || c === ']') {
            stack.pop();
            atName = false;
        }
        else if (c === ',')
            atName = stack[stack.length - 1] instanceof Set;
    }
    return false;
}
