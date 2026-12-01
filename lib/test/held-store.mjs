// A store for tests whose committed state can be looked at synchronously, with reads and commits the test can
// hold, fail or contend, and a count of the commits that began.
export function heldStore () {
  let state = null, version = null, n = 0
  const store = {
    /** called before a read or commit proceeds; may return a promise to hold it */
    gate: null,
    /** how the next commits end: 'ok' (default), 'conflict', 'throw-landed', 'throw-lost' */
    plan: [],
    /** commits that landed, and commits that began, whatever came of them */
    commits: 0,
    begun: 0,
    reads: 0,
    peek: () => state,
    version: () => version,
    /** another writer: changes the stored state under a new version */
    outside (edit) { state = edit(structuredClone(state)); version = `x${++n}` },
    /** put a state there, as an earlier opening left it */
    seed (s) { state = structuredClone(s); version = `s${++n}` },
    async read () {
      store.reads++
      if (store.gate) await store.gate('read')
      return { state: structuredClone(state), version }
    },
    async commit (v, next) {
      store.begun++
      if (store.gate) await store.gate('commit')
      const how = store.plan.shift() ?? 'ok'
      if (how === 'conflict' || v !== version) return { ok: false, reason: 'conflict' }
      if (how === 'throw-lost') throw new Error('the store failed before it wrote')
      state = structuredClone(next); version = `m${++n}`; store.commits++
      if (how === 'throw-landed') throw new Error('the store failed after it wrote')
      return { ok: true, version }
    },
  }
  return store
}
