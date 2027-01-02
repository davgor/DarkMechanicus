/**
 * Makes `@xterm/xterm` forget a decoration whose marker it disposed itself.
 *
 * 6.0.0 keeps its decorations in a list sorted by `marker.line` (`SortedList`, `DecorationService`). When xterm drops
 * a marker (a cleared or trimmed line, an inserted or deleted one, a resize), `Marker.dispose` sets `line` to -1
 * before it tells the decoration, so `SortedList.delete` looks for the decoration at key -1, does not find it and
 * leaves it in the list. The dead entry sits among the live ones with a key out of order, the list's binary search goes
 * the wrong way at it, and decorations on other lines are no longer found: private-details covers stopped being drawn
 * (DM-1362), and the dead entries were never freed.
 *
 * This runs from the repository's `postinstall` and rewrites `delete` in both builds to remove the value by identity
 * when the lookup by key fails. A build already patched is left alone. A build that holds neither the 6.0.0 method nor
 * the patch stops the install with an error: xterm changed, and this patch has to be checked against it again.
 * `scripts/xtermSortedListPatch.test.mjs` disposes markers in the installed xterm, so an install that skipped this
 * fails the tests.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** `SortedList.delete` as each build of 6.0.0 ships it; the headless build has no decorations and no such list. */
const BUILDS = [
  {
    file: 'xterm.js',
    original:
      'delete(e){if(this._flushCleanupInserted(),0===this._array.length)return!1;const t=this._getKey(e);if(void 0===t)return!1;if(r=this._search(t),-1===r)return!1;if(this._getKey(this._array[r])!==t)return!1;do{if(this._array[r]===e)return 0===this._deletedIndices.length&&this._flushDeletedTask.enqueue((()=>this._flushDeleted())),this._deletedIndices.push(r),!0}while(++r<this._array.length&&this._getKey(this._array[r])===t);return!1}'
  },
  {
    file: 'xterm.mjs',
    original:
      'delete(t){if(this._flushCleanupInserted(),this._array.length===0)return!1;let e=this._getKey(t);if(e===void 0||(ee=this._search(e),ee===-1)||this._getKey(this._array[ee])!==e)return!1;do if(this._array[ee]===t)return this._deletedIndices.length===0&&this._flushDeletedTask.enqueue(()=>this._flushDeleted()),this._deletedIndices.push(ee),!0;while(++ee<this._array.length&&this._getKey(this._array[ee])===e);return!1}'
  }
]

/** The lookup by key first, as before; then the value itself, unless it already waits to be removed. */
const BY_IDENTITY =
  'delete(v){return this._deleteByKey(v)||this._deleteByIdentity(v)}' +
  '_deleteByIdentity(v){const i=this._array.indexOf(v);return i!==-1&&!this._deletedIndices.includes(i)&&(0===this._deletedIndices.length&&this._flushDeletedTask.enqueue(()=>this._flushDeleted()),this._deletedIndices.push(i),!0)}' +
  '_deleteByKey'

/**
 * Rewrites `SortedList.delete` in xterm's builds under `root`. Returns the files it changed: none when xterm is not
 * installed or is already patched. Throws when an installed build holds neither form.
 */
export function patchXtermSortedList({ root = ROOT } = {}) {
  const xterm = join(root, 'node_modules', '@xterm', 'xterm')
  if (!existsSync(xterm)) {
    return []
  }
  const changed = []
  for (const { file, original } of BUILDS) {
    const path = join(xterm, 'lib', file)
    const source = existsSync(path) ? readFileSync(path, 'utf8') : ''
    if (source.includes(BY_IDENTITY)) {
      continue
    }
    if (!source.includes(original)) {
      const { version } = JSON.parse(readFileSync(join(xterm, 'package.json'), 'utf8'))
      throw new Error(
        `scripts/xtermSortedListPatch.mjs: ${path} (@xterm/xterm ${version}) does not hold SortedList.delete as 6.0.0 ships it. ` +
          'Check whether this xterm still leaves a decoration in its list when it disposes the marker, then update or remove the patch.'
      )
    }
    writeFileSync(path, source.replace(original, () => BY_IDENTITY + original.slice('delete'.length)))
    changed.push(path)
  }
  return changed
}

if (typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href) {
  patchXtermSortedList()
}
