// The count of `recordTextBytes` (record-store.ts) unit by unit: the plain rule its fast way is held to, for the test
// (record-text-bytes.test.mjs) and the measurement (measure-text-bytes.mjs). A high surrogate counts four bytes and
// takes the next unit with it, whatever that is.
export function plainTextBytes (text) {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++ } else n += 3
  }
  return n
}
