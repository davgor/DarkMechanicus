import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { scratchDir } from '../../test/gitScratch'
import { ensureForgeAttributes, FORGE_ATTRIBUTES } from './forgeAttributes'

const cleanups: Array<() => void> = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

function world(): { root: string; file: string } {
  const scratch = scratchDir('forge-attributes-')
  cleanups.push(scratch.cleanup)
  return { root: scratch.path, file: join(scratch.path, FORGE_ATTRIBUTES) }
}

const MANAGED = [
  '# darkmechanicus:forge-attributes:v1:start',
  '# Maintained by Dark Mechanicus. Content-addressed files keep their exact bytes on every machine.',
  '**/attachments/** -text',
  '**/recovered-attachments/** -text',
  '# darkmechanicus:forge-attributes:end'
].join('\n')

it('writes the content-addressed rules into a world without .gitattributes', () => {
  const { root, file } = world()
  ensureForgeAttributes(root)
  expect(readFileSync(file, 'utf8')).toBe(MANAGED + '\n')
})

it.each([
  ['without', '*.png binary\r\n*.sh text eol=lf'],
  ['with', '*.png binary\r\n*.sh text eol=lf\r\n']
])("keeps the world's own rules, ending %s a newline, and adds the managed section after them", (_ending, existing) => {
  const { root, file } = world()
  writeFileSync(file, existing)
  ensureForgeAttributes(root)
  expect(readFileSync(file, 'utf8')).toBe('*.png binary\n*.sh text eol=lf\n' + MANAGED + '\n')
})

it('leaves a current file checked out with CRLF line endings untouched', () => {
  const { root, file } = world()
  const checkedOut = ('*.png binary\n' + MANAGED + '\n').replace(/\n/g, '\r\n')
  writeFileSync(file, checkedOut)
  const before = statSync(file).mtimeMs
  ensureForgeAttributes(root)
  expect(readFileSync(file, 'utf8')).toBe(checkedOut)
  expect(statSync(file).mtimeMs).toBe(before)
})

it('replaces an earlier managed section in place', () => {
  const { root, file } = world()
  writeFileSync(file, 'docs/** text\n# darkmechanicus:forge-attributes:v0:start\nattachments/** binary\n# darkmechanicus:forge-attributes:end\n*.md text\n')
  ensureForgeAttributes(root)
  expect(readFileSync(file, 'utf8')).toBe('docs/** text\n' + MANAGED + '\n*.md text\n')
})

it('refuses a .gitattributes that is not an ordinary file', () => {
  const { root, file } = world()
  mkdirSync(file)
  expect(() => ensureForgeAttributes(root)).toThrow('The Forge World .gitattributes must be an ordinary file.')
})
