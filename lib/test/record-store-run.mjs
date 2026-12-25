// The record store contract run by hand: for each case whether it failed, with the error, and whether it was
// reported as not checked. A case that does not end within a minute fails as hanging.
import assert from 'node:assert/strict'
import { recordStoreContract } from '../dist/testing.js'

/** the contract's cases an adapter fails, by case, with the message; and those it reports as not checked. `only`: the id
 *  of the cases to run, every case without it */
export const runContract = async (open, only) => {
  const failed = new Map(), skipped = []
  const cases = []
  recordStoreContract(open, { test: (name, fn) => { cases.push([name, fn]) }, assert })
  for (const [name, fn] of cases) {
    const id = name.match(/^record store contract (\w+):/)[1]
    if (only !== undefined && id !== only) continue
    let skip = null
    let timer
    const hang = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`case ${id} hangs`)), 60000) })
    try { await Promise.race([fn({ skip: (m) => { skip = m } }), hang]) } catch (e) { failed.set(id, e) } finally { clearTimeout(timer) }
    if (skip !== null) skipped.push(id)
  }
  return { failed, skipped }
}

