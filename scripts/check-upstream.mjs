#!/usr/bin/env node
// Compares the upstream versions this repository is built against
// (interop/upstream.json) with their sources.
//
//   node scripts/check-upstream.mjs --offline   the register against this repository (npm run validate):
//                                               its form, that `ours` is what the evidence files say, and
//                                               that every registry task type named in lib/src has an entry
//   node scripts/check-upstream.mjs             the register against the sources; prints the report
//   node scripts/check-upstream.mjs --issue     the same, and keeps one issue in GITHUB_REPOSITORY
//
// The issue is open while a difference stands that is neither `known` nor
// `quiet`, or a source could not be read. Its body is rewritten on every
// run; a comment is added only when such a difference appears or changes,
// so that a notification means news.
//
// A difference is a finding, not a failure: exit 0. Exit 1 when the register
// is wrong or a source could not be read (an unread source says nothing about
// its version), 2 on usage errors.
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const REGISTER = 'interop/upstream.json'
const TASK_REPO = 'trustoverip/dtgwg-trust-tasks-tf'
const TITLE = 'Upstream versions: differences to look at'
const MARK = '<!-- upstream-check '
const BOT = 'github-actions[bot]'
// the whole comparison gets six of the job's ten minutes; the rest is for writing the issue
export const SCAN_MS = 6 * 60_000
// and one source at most this much of it, so that a slow one cannot crowd out the rest
export const SOURCE_MS = 30_000
const REQUEST_MS = 30_000
// what an upstream may put into our issue: a short version-like string, no markup and no mention
const SAFE = /^[0-9A-Za-z][0-9A-Za-z .+-]{0,39}$/
const KINDS = {
  text: ['repo', 'path', 'pattern'],
  task: ['slug'],
  release: ['repo'],
  'latest-url': ['url'],
  copy: ['file'],
}

// ── the register against the repository ─────────────────────────────────
/** Whether the text names this version as a whole: 0.1 is not in 0.10, 0.1.2, 10.1 or 0.1-rc.1. */
const names = (text, version) => new RegExp(`(?<![0-9A-Za-z.+-])v?${version.replaceAll('.', '\\.')}(?![0-9A-Za-z]|[.+-][0-9A-Za-z])`).test(text ?? '')
/** read(path) answers the text of a file or null; library: the texts of lib/src. */
export function checkRegister (register, { read, library }) {
  const errors = []
  const ids = new Set()
  for (const e of register.entries) {
    const bad = (msg) => errors.push(`${e.id ?? '(no id)'}: ${msg}`)
    if (!e.id || !e.title || !e.ours) bad('id, title and ours are required')
    if (ids.has(e.id)) bad('the id is used twice')
    ids.add(e.id)
    const s = e.source ?? {}
    if (!Object.hasOwn(KINDS, s.kind)) { bad(`unknown source kind ${s.kind}`); continue }
    for (const k of KINDS[s.kind]) if (!s[k]) bad(`a ${s.kind} source needs ${k}`)
    if (e.known && (!e.known.upstream || !e.known.note)) bad('known needs upstream and note')
    if (s.kind === 'copy') {
      if (!s.url && !(s.repo && s.path)) bad('a copy source needs url, or repo and path')
      if (s.file && read(s.file) === null) bad(`${s.file} does not exist`)
      continue
    }
    if (!e.evidence?.length) bad('evidence is required')
    for (const { file, text } of e.evidence ?? []) {
      const body = read(file)
      // the bare number is what both sides have in common ("Release 1.0", "TSP 1.0")
      // the version token of ours: `Release 1.0` and `TSP 1.0` share `1.0`; `v0.45.0` is `0.45.0`
      if (!names(text, /[0-9][0-9A-Za-z.+-]*$/.exec(e.ours)?.[0] ?? e.ours)) bad(`the evidence text does not name ${e.ours}: ${text}`)
      if (body === null) bad(`${file} does not exist`)
      else if (!body.includes(text)) bad(`${file} no longer contains ${JSON.stringify(text)}; bring ours and the evidence up to date`)
    }
  }
  const slugs = new Set(register.entries.filter((e) => e.source?.kind === 'task').map((e) => e.source.slug))
  for (const body of library) {
    for (const m of body.matchAll(/https:\/\/trusttasks\.org\/spec\/([a-z0-9/-]+?)\/(?:\d+\.\d+)?(?=['"`#\s])/g)) {
      if (!slugs.has(m[1])) { errors.push(`lib/src names the registry task ${m[1]}, which has no entry`); slugs.add(m[1]) }
    }
  }
  return errors
}

// ── the register against the sources ────────────────────────────────────
const newest = (versions) => versions.filter((v) => /^\d+\.\d+$/.test(v))
  .sort((a, b) => { const [x, y] = [a, b].map((v) => v.split('.').map(Number)); return x[0] - y[0] || x[1] - y[1] }).at(-1)

/** The version upstream has now. `net`: github(path, raw) and url(href, accept), each {status, bytes}. */
export async function upstreamOf (entry, { net, readBytes }) {
  const s = entry.source
  const ok = (r, what) => { if (r.status !== 200) throw new Error(`${what} answered ${r.status}`); return r.bytes }
  const file = async (repo, path) => ok(await net.github(`repos/${repo}/contents/${path}`, true), `${repo}/${path}`)
  const json = async (path) => JSON.parse(ok(await net.github(path, false), path).toString('utf8'))
  let found
  if (s.kind === 'text') {
    found = new RegExp(s.pattern).exec((await file(s.repo, s.path)).toString('utf8'))?.[1]?.trim()
    if (!found) throw new Error(`${s.repo}/${s.path} no longer states a version where the pattern looks`)
  } else if (s.kind === 'task') {
    const list = await json(`repos/${TASK_REPO}/contents/specs/${s.slug}`)
    found = newest(list.filter((x) => x.type === 'dir').map((x) => x.name))
    if (!found) throw new Error(`the registry lists no version of ${s.slug}`)
  } else if (s.kind === 'release') {
    found = (await json(`repos/${s.repo}/releases/latest`)).tag_name
  } else if (s.kind === 'latest-url') {
    let n = 0
    for (;;) {
      const r = await net.url(s.url.replace('{n}', n + 1), s.accept)
      if (r.status === 404) break
      ok(r, s.url.replace('{n}', n + 1))
      if (++n > 50) throw new Error(`${s.url} answers every version`)
    }
    if (n === 0) throw new Error(`${s.url} answers no version`)
    found = 'v' + n
  } else if (s.kind === 'copy') {
    // the digest tells one change from the next, for `known` and for the comments
    const theirs = s.url ? ok(await net.url(s.url, s.accept), s.url) : await file(s.repo, s.path)
    found = theirs.equals(readBytes(s.file)) ? 'identical' : `sha256 ${createHash('sha256').update(theirs).digest('hex').slice(0, 16)}`
  }
  if (typeof found !== 'string' || !SAFE.test(found)) throw new Error('the version read is not a plain version string')
  return found
}

/** io.now and io.deadline (milliseconds) bound the whole scan: a request is not started after the
 *  deadline, and an entry not finished by then is unread, so what was read still reaches the issue. */
export async function compare (register, io) {
  const now = io.now ?? Date.now
  const deadline = io.deadline ?? Infinity
  const rows = []
  for (const e of register.entries) {
    // this source's own end: its share, never past the end of the scan
    const end = Math.min(deadline, now() + SOURCE_MS)
    const left = () => {
      const ms = end - now()
      if (ms > 0) return ms
      throw new Error(end === deadline ? 'not reached within the time this run has for reading' : 'took longer than one source may')
    }
    const net = { github: async (p, raw) => io.net.github(p, raw, left()), url: async (u, accept) => io.net.url(u, accept, left()) }
    const row = { id: e.id, title: e.title, ours: e.ours, link: e.link ?? `https://github.com/${TASK_REPO}/tree/main/specs/${e.source.slug}` }
    try {
      row.upstream = await upstreamOf(e, { ...io, net })
      row.state = row.upstream === e.ours ? 'same' : e.known?.upstream === row.upstream ? 'known' : e.quiet ? 'quiet' : 'new'
      if (row.state === 'known') row.note = e.known.note
    } catch (err) { row.state = 'unread'; row.error = String(err.message).replace(/[^\w ./:{}-]/g, ' ').slice(0, 200) }
    rows.push(row)
  }
  return rows
}

// ── the report and the issue ────────────────────────────────────────────
const SECTIONS = [
  ['new', 'To look at'], ['unread', 'Could not be read'],
  ['quiet', 'Behind, for information'], ['known', 'Known, no action now'], ['same', 'Up to date'],
]
export function report (rows) {
  const out = []
  for (const [state, heading] of SECTIONS) {
    const of = rows.filter((r) => r.state === state)
    if (!of.length) continue
    out.push(`## ${heading}`, '')
    for (const r of of) {
      const what = state === 'unread' ? `ours ${r.ours}; ${r.error}` : state === 'same' ? r.ours : `ours ${r.ours}, upstream **${r.upstream}**`
      out.push(`- [${r.title}](${r.link}): ${what}${r.note ? `. ${r.note}` : ''}`)
    }
    out.push('')
  }
  return out.join('\n')
}
/** The differences that open the issue, as `id=upstream`. */
export const newsOf = (rows) => rows.filter((r) => r.state === 'new').map((r) => `${r.id}=${r.upstream}`).sort()

/** What to do with the issue, given the one that exists ({number, state, body} or null). */
export function planIssue (rows, existing) {
  const news = newsOf(rows)
  const unread = rows.filter((r) => r.state === 'unread').map((r) => r.id)
  const open = news.length > 0 || unread.length > 0
  if (!existing && !open) return null
  let before = []
  const mark = existing && new RegExp(`${MARK}(.*?) -->`).exec(existing.body ?? '')
  try { const p = JSON.parse(mark[1]); if (Array.isArray(p)) before = p } catch { /* no mark, or one edited by hand: everything counts as new */ }
  // an entry that could not be read keeps what was reported before, so that its return is no news
  const remembered = [...news, ...before.filter((b) => unread.includes(String(b).split('=')[0]))].sort()
  const added = news.filter((n) => !before.includes(n))
  const body = [
    `Written by \`scripts/check-upstream.mjs\` on every run; edits here are lost. The register is [\`${REGISTER}\`](../blob/main/${REGISTER}).`,
    '',
    'To settle a difference, follow it and change `ours` with the code, or record in `known` that this version needs no action now, and why. The issue closes itself once nothing is left to look at.',
    '', report(rows), `${MARK}${JSON.stringify(remembered)} -->`,
  ].join('\n')
  const comment = existing && added.length
    ? ['New since the last run:', '', ...rows.filter((r) => added.includes(`${r.id}=${r.upstream}`)).map((r) => `- [${r.title}](${r.link}): ours ${r.ours}, upstream **${r.upstream}**`)].join('\n')
    : null
  return { body, state: open ? 'open' : 'closed', comment }
}

/** Our issue among the bot's issues: by the mark its body carries, so that a new title keeps it;
 *  by the title only where no body carries the mark. */
export const ourIssue = (issues) => {
  const own = issues.filter((i) => !i.pull_request)
  return own.find((i) => (i.body ?? '').includes(MARK)) ?? own.find((i) => i.title === TITLE) ?? null
}

// ── command line ────────────────────────────────────────────────────────
async function main (args) {
  if (args.length > 1 || (args[0] && !['--offline', '--issue'].includes(args[0]))) {
    console.error('usage: node scripts/check-upstream.mjs [--offline | --issue]')
    return 2
  }
  const read = (p) => { try { return readFileSync(join(ROOT, p), 'utf8') } catch { return null } }
  const register = JSON.parse(read(REGISTER))
  const library = readdirSync(join(ROOT, 'lib/src'), { recursive: true }).filter((f) => f.endsWith('.ts')).map((f) => read(join('lib/src', f)))
  const errors = checkRegister(register, { read, library })
  for (const e of errors) console.error(`  ERROR ${REGISTER}: ${e}`)
  if (errors.length) return 1
  if (args[0] === '--offline') { console.log(`upstream register: ${register.entries.length} entries, ok`); return 0 }

  const token = process.env.GITHUB_TOKEN
  const headers = { 'user-agent': 'trust-protocol-upstream', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) }
  const deadline = Date.now() + SCAN_MS
  // ms: what the source has left; a request never runs past it
  const get = async (href, h, ms) => {
    const r = await fetch(href, { headers: h, signal: AbortSignal.timeout(Math.max(1, Math.min(REQUEST_MS, ms))) })
    return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) }
  }
  const net = {
    github: (path, raw, ms) => get(`https://api.github.com/${path}`, { ...headers, accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' }, ms),
    // no token here: these are other hosts
    url: (href, accept, ms) => get(href, { 'user-agent': headers['user-agent'], ...(accept ? { accept } : {}) }, ms),
  }
  const rows = await compare(register, { net, deadline, readBytes: (p) => readFileSync(join(ROOT, p)) })
  console.log(report(rows))

  if (args[0] === '--issue') {
    const repo = process.env.GITHUB_REPOSITORY
    if (!repo || !token) { console.error('--issue needs GITHUB_REPOSITORY and GITHUB_TOKEN'); return 2 }
    const api = async (method, path, body) => {
      const r = await fetch(`https://api.github.com/repos/${repo}/${path}`, { method, headers: { ...headers, accept: 'application/vnd.github+json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) })
      if (!r.ok) throw new Error(`${method} ${path.split('?')[0]} answered ${r.status}`)
      return r.json()
    }
    const all = []
    for (let page = 1; ; page++) {
      const list = await api('GET', `issues?creator=${encodeURIComponent(BOT)}&state=all&per_page=100&page=${page}`)
      all.push(...list)
      if (list.length < 100) break
    }
    const existing = ourIssue(all)
    const plan = planIssue(rows, existing)
    if (plan && !existing) console.log(`opened #${(await api('POST', 'issues', { title: TITLE, body: plan.body })).number}`)
    else if (plan) {
      // the comment first: a run that breaks off between the two says it twice rather than never
      if (plan.comment) await api('POST', `issues/${existing.number}/comments`, { body: plan.comment })
      await api('PATCH', `issues/${existing.number}`, { body: plan.body, state: plan.state })
      console.log(`updated #${existing.number}, ${plan.state}`)
    }
  }
  return rows.some((r) => r.state === 'unread') ? 1 : 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exit(await main(process.argv.slice(2)))
