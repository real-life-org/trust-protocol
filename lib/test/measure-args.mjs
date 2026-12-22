// The arguments of the measuring scripts (measure-*.mjs), read once and strictly by one function: a switch at
// most once, an option at most once and only with its operand, every number a positive safe integer in plain
// digits, nothing unknown; the sizes each once, ascending, and where there is a base each a multiple of it and at
// least it. Anything else is null, and the script ends with 2 before it builds a stock.

/** A positive safe integer written in plain digits, or null. */
export const count = (t) => (typeof t === 'string' && /^[1-9][0-9]*$/.test(t) && Number.isSafeInteger(Number(t)) ? Number(t) : null)

/**
 * @param argv the arguments after the script
 * @param spec `switches`: names without dashes; `options`: name → default (a positive safe integer)
 * @returns the switches as booleans, the options as numbers, `sizes`; or null
 */
export function measureArgs (argv, spec = {}) {
  const switches = spec.switches ?? [], defaults = spec.options ?? {}
  const got = { sizes: [] }
  for (const s of switches) got[s] = false
  const seen = new Set()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const name = typeof a === 'string' && a.startsWith('--') ? a.slice(2) : null
    if (name !== null && switches.includes(name)) {
      if (got[name]) return null
      got[name] = true
    } else if (name !== null && Object.hasOwn(defaults, name)) {
      const n = count(argv[++i])
      if (seen.has(name) || n === null) return null
      seen.add(name)
      got[name] = n
    } else {
      const n = count(a)
      if (n === null) return null
      got.sizes.push(n)
    }
  }
  for (const [name, d] of Object.entries(defaults)) if (!seen.has(name)) got[name] = d
  got.sizes = [...new Set(got.sizes)].sort((x, y) => x - y)
  if (!got.sizes.length) return null
  if (Object.hasOwn(defaults, 'base') && got.sizes.some((n) => n < got.base || n % got.base !== 0)) return null
  return got
}

/** The arguments of this process, or the usage line and exit 2. */
export function measureArgsOrExit (usage, spec) {
  const parsed = measureArgs(process.argv.slice(2), spec)
  if (parsed === null) { console.error(usage); process.exit(2) }
  return parsed
}
