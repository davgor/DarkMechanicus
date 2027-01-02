import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { patchXtermSortedList } from './xtermSortedListPatch.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const XTERM_LIB = join(ROOT, 'node_modules', '@xterm', 'xterm', 'lib')

/** `SortedList.delete` as 6.0.0 ships it in each build, between its neighbors. */
const SHIPPED = {
  'xterm.js':
    'clear(){}delete(e){if(this._flushCleanupInserted(),0===this._array.length)return!1;const t=this._getKey(e);if(void 0===t)return!1;if(r=this._search(t),-1===r)return!1;if(this._getKey(this._array[r])!==t)return!1;do{if(this._array[r]===e)return 0===this._deletedIndices.length&&this._flushDeletedTask.enqueue((()=>this._flushDeleted())),this._deletedIndices.push(r),!0}while(++r<this._array.length&&this._getKey(this._array[r])===t);return!1}_flushDeleted(){}',
  'xterm.mjs':
    'clear(){}delete(t){if(this._flushCleanupInserted(),this._array.length===0)return!1;let e=this._getKey(t);if(e===void 0||(ee=this._search(e),ee===-1)||this._getKey(this._array[ee])!==e)return!1;do if(this._array[ee]===t)return this._deletedIndices.length===0&&this._flushDeletedTask.enqueue(()=>this._flushDeleted()),this._deletedIndices.push(ee),!0;while(++ee<this._array.length&&this._getKey(this._array[ee])===e);return!1}_flushDeleted(){}'
}

const scratch = []

/** A node_modules folder holding xterm's two builds with the given contents. */
function fakeInstall(builds, version = '6.0.0') {
  const root = mkdtempSync(join(tmpdir(), 'xterm-sorted-list-'))
  scratch.push(root)
  const xterm = join(root, 'node_modules', '@xterm', 'xterm')
  const lib = join(xterm, 'lib')
  mkdirSync(lib, { recursive: true })
  writeFileSync(join(xterm, 'package.json'), JSON.stringify({ name: '@xterm/xterm', version }))
  for (const [file, source] of Object.entries(builds)) writeFileSync(join(lib, file), source)
  return { root, lib }
}

const read = (lib, name) => readFileSync(join(lib, name), 'utf8')

afterEach(() => {
  for (const root of scratch.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('patchXtermSortedList', () => {
  it('has both builds delete by identity after the lookup by key, keeps the shipped lookup whole, and reports them', () => {
    const { root, lib } = fakeInstall(SHIPPED)
    expect(patchXtermSortedList({ root })).toEqual([join(lib, 'xterm.js'), join(lib, 'xterm.mjs')])
    for (const [file, shipped] of Object.entries(SHIPPED)) {
      const patched = read(lib, file)
      expect(patched).toContain('clear(){}delete(v){return this._deleteByKey(v)||this._deleteByIdentity(v)}_deleteByIdentity(v){')
      expect(patched).toContain(`_deleteByKey${shipped.slice('clear(){}delete'.length)}`)
    }
  })

  it('leaves patched builds as they are, so it can run on every install', () => {
    const { root, lib } = fakeInstall(SHIPPED)
    patchXtermSortedList({ root })
    const patched = Object.keys(SHIPPED).map((file) => read(lib, file))
    expect(patchXtermSortedList({ root })).toEqual([])
    expect(Object.keys(SHIPPED).map((file) => read(lib, file))).toEqual(patched)
  })

  it('patches the build that is not patched yet', () => {
    const { root, lib } = fakeInstall(SHIPPED)
    patchXtermSortedList({ root })
    writeFileSync(join(lib, 'xterm.mjs'), SHIPPED['xterm.mjs'])
    expect(patchXtermSortedList({ root })).toEqual([join(lib, 'xterm.mjs')])
  })

  it('stops with the file and the version when a build holds another delete, and changes nothing in it', () => {
    const other = 'delete(e){return this._tree.remove(e)}'
    const { root, lib } = fakeInstall({ 'xterm.js': other, 'xterm.mjs': SHIPPED['xterm.mjs'] }, '6.1.0')
    expect(() => patchXtermSortedList({ root })).toThrow(`${join(lib, 'xterm.js')} (@xterm/xterm 6.1.0) does not hold SortedList.delete as 6.0.0 ships it`)
    expect(read(lib, 'xterm.js')).toBe(other)
  })

  it('stops when a build is missing from an installed xterm', () => {
    const { root, lib } = fakeInstall({ 'xterm.js': SHIPPED['xterm.js'] })
    expect(() => patchXtermSortedList({ root })).toThrow(join(lib, 'xterm.mjs'))
  })

  it('does nothing when xterm is not installed', () => {
    const root = mkdtempSync(join(tmpdir(), 'xterm-sorted-list-'))
    scratch.push(root)
    expect(patchXtermSortedList({ root })).toEqual([])
  })
})

/**
 * Loads one build of the installed xterm in a fresh Node, decorates five rows of the alternate screen, has xterm
 * delete the second row (which disposes its marker), and prints how many decorations xterm holds, how many of them are
 * disposed, and how many it finds on each row.
 */
const DISPOSE_A_MARKER = `
const loaded = await import(process.argv[1])
const Terminal = loaded.Terminal ?? loaded.default.Terminal
const terminal = new Terminal({ cols: 20, rows: 5, allowProposedApi: true })
const write = (data) => new Promise((done) => terminal.write(data, done))
await write('\\x1b[?1049h\\x1b[5;1H')
for (let row = 0; row < 5; row++) terminal.registerDecoration({ marker: terminal.registerMarker(row - 4), x: 0, width: 4, layer: 'top' })
await write('\\x1b[2;1H\\x1b[M')
const service = terminal._core._decorationService
const held = [...service.decorations]
const found = [0, 1, 2, 3, 4].map((row) => [...service.getDecorationsAtCell(0, row, 'top')].length)
process.stdout.write(JSON.stringify({ held: held.length, dead: held.filter((decoration) => decoration.isDisposed).length, found }))
terminal.dispose()
`

describe("this checkout's @xterm/xterm (patched by postinstall)", () => {
  // The renderer's bundle and the tests load the ES module; the CommonJS build is what `require` would get.
  it.each(['xterm.js', 'xterm.mjs'])('%s forgets the decoration of a marker it disposed, and still finds the others', (file) => {
    const printed = execFileSync(process.execPath, ['--input-type=module', '-e', DISPOSE_A_MARKER, pathToFileURL(join(XTERM_LIB, file)).href], { encoding: 'utf8' })
    expect(JSON.parse(printed)).toEqual({ held: 4, dead: 0, found: [1, 1, 1, 1, 0] })
  })
})
