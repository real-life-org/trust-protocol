// Prints the section of lib/CHANGELOG.md for one version: the lines under
// `## <version>` up to the next `## ` heading, without the heading itself.
// The release workflow uses it as the notes of the GitHub Release.
//   usage: node scripts/changelog-section.mjs <version> [changelog]
// Exits 1 when the changelog has no section, or an empty one, for the version.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function changelogSection(text, version) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l.trim() === `## ${version}`)
  if (start < 0) return null
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '))
  if (end < 0) end = lines.length
  const body = lines.slice(start + 1, end).join('\n').trim()
  return body === '' ? null : body + '\n'
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version, file = new URL('../lib/CHANGELOG.md', import.meta.url)] = process.argv.slice(2)
  if (!version) {
    console.error('usage: node scripts/changelog-section.mjs <version> [changelog]')
    process.exit(2)
  }
  const section = changelogSection(readFileSync(file, 'utf8'), version)
  if (section === null) {
    console.error(`lib/CHANGELOG.md has no section "## ${version}" with content`)
    process.exit(1)
  }
  process.stdout.write(section)
}
