import { join } from 'node:path'
import type { RenameRetryNote } from '../../core/repo/forgeManifest'
import { ensureManagedFile } from './forgeDirections'

export const FORGE_ATTRIBUTES = '.gitattributes'

/**
 * Paths whose names or records carry a hash of their bytes: attachment files named by their SHA-256 (run, card and
 * epic `attachments/` folders) and the archive's `recovered-attachments/`. Git must hand them over byte for byte.
 */
export const CONTENT_ADDRESSED_PATHS = ['**/attachments/**', '**/recovered-attachments/**'] as const

const start = '# darkmechanicus:forge-attributes:v1:start'
const end = '# darkmechanicus:forge-attributes:end'
const managed = /# darkmechanicus:forge-attributes:v\d+:start\n[\s\S]*?# darkmechanicus:forge-attributes:end/

/**
 * `-text` turns off line-ending conversion for these paths whatever `core.autocrlf` or `core.eol` a machine sets, so a
 * clone, checkout or merge writes the committed bytes and a commit stores the bytes on disk. Every other record keeps
 * the machine's settings: its readers tolerate either line ending, and changing its attributes would show thousands of
 * checked-out records as changed.
 */
const block = [
  start,
  '# Maintained by Dark Mechanicus. Content-addressed files keep their exact bytes on every machine.',
  ...CONTENT_ADDRESSED_PATHS.map(path => path + ' -text'),
  end
].join('\n')

/** The file with the current managed section; an equal file checked out with CRLF endings is left as it is. */
function currentAttributes(existing: string): string {
  const normalized = existing.replace(/\r\n/g, '\n')
  if (normalized.includes(block)) return existing
  if (managed.test(normalized)) return normalized.replace(managed, block)
  if (normalized === '') return block + '\n'
  return normalized + (normalized.endsWith('\n') ? '' : '\n') + block + '\n'
}

/**
 * Keeps the Forge World's `.gitattributes` marking content-addressed paths `-text`: only the marked app-owned section
 * changes, other rules are kept. `onRetry` is told of each busy rename that is asked again (the main process logs it).
 */
export function ensureForgeAttributes(root: string, onRetry?: RenameRetryNote): void {
  ensureManagedFile(join(root, FORGE_ATTRIBUTES), currentAttributes, {
    notOrdinary: 'The Forge World .gitattributes must be an ordinary file.',
    changed: 'The Forge World .gitattributes changed during its update. Sync again to check it.'
  }, onRetry)
}
