// Where a did:webvh log lives: the one reading of did:webvh 1.0, "The DID to
// HTTPS Transformation". `./login` and `./did-resolve` both use it.
import { webvhSyntax } from './profiles.js'

/** Where a did:webvh log lives. `rest` is the method-specific id after the
 *  SCID (host and path as written in the DID); `scidText` is text of the DID,
 *  never a verified value: verification gives the SCID. */
export type Location = { origin: string, logUrl: string, rest: string, scidText: string }

/**
 * did:webvh 1.0, The DID to HTTPS Transformation: the HTTPS URL of the log and
 * the origin it lives on. IDNA is not done (such a domain is refused, as in
 * the did:webvh profile of did-log). No URL parser is asked: the origin is
 * built as text (`https://`, the host in lower case, the port the DID names
 * unless it is 443). Never throws: whatever the syntax check refuses is an error
 * value.
 */
export function locate (did: unknown): Location | { error: string } {
  if (typeof did !== 'string') return { error: 'not a DID' }
  if (did.includes('/') || did.includes('?') || did.includes('#')) return { error: 'not a bare DID' }
  try {
    const problem = webvhSyntax(did)
    if (problem) return { error: `not a did:webvh this code resolves: ${problem.reason}` }
    const [scidText, domain, ...segments] = did.slice('did:webvh:'.length).split(':') as [string, string, ...string[]]
    const m = /^(.*?)(?:%3[Aa]([0-9]{1,5}))?$/.exec(domain)
    if (!m) return { error: 'not a did:webvh this code resolves: the domain is not a host name' }
    const host = decodeURIComponent(m[1] as string).toLowerCase()
    // the port of https is not written: an origin has one writing
    const port = m[2] !== undefined && Number(m[2]) !== 443 ? `:${Number(m[2])}` : ''
    // every character but the unreserved ones stays percent-encoded: `%21` in the DID is `%21` in the URL, not `!`
    const path = segments.map((s) => encodeURIComponent(decodeURIComponent(s)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/')
    // The origin is this text and nothing a URL parser makes of it: the host as the DID names it, in lower
    // case, and the port the DID names in decimal (443, the port of https, is left out). What the syntax check took is an ASCII host name; a
    // label that begins with `xn--` is a label like any other here, and whether it is Punycode a resolver
    // takes is not judged. So the same DID has the same origin on every engine.
    const origin = `https://${host}${port}`
    const logUrl = path ? `${origin}/${path}/did.jsonl` : `${origin}/.well-known/did.jsonl`
    return { origin, logUrl, rest: did.slice('did:webvh:'.length + scidText.length + 1), scidText }
  } catch {
    return { error: 'not a did:webvh this code resolves: its host or a path segment cannot be read' }
  }
}
