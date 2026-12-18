// Probes for scripts/changelog-section.mjs.
//   usage: node --test scripts/changelog-section.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changelogSection } from './changelog-section.mjs'

const LOG = '# Changelog\n\n## Unreleased\n\n- next\n\n## 0.44.0\n\nCodec 10.\n\n- a\n- b\n\n## 0.43.0\n\n- c\n'

test('the section of a version, between its heading and the next', () => {
  assert.equal(changelogSection(LOG, '0.44.0'), 'Codec 10.\n\n- a\n- b\n')
})

test('the last section runs to the end of the file', () => {
  assert.equal(changelogSection(LOG, '0.43.0'), '- c\n')
})

test('a version without a section, or a prefix of one, gives null', () => {
  assert.equal(changelogSection(LOG, '0.42.0'), null)
  assert.equal(changelogSection(LOG, '0.44'), null)
})

test('an empty section gives null', () => {
  assert.equal(changelogSection('## 1.0.0\n\n## 0.9.0\n- x\n', '1.0.0'), null)
})
