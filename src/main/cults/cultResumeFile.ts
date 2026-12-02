/**
 * A targeted resume as main reads it from the run's work dir (DM-1131): `path` (relative to the work dir, or absolute)
 * resolved through every symlink to a regular `.md` file inside the work dir's own real path, as `resolveShrine` does;
 * at most 256 KiB of valid UTF-8. Anything else is `resume_refused`. The bytes returned are the ones main stores and
 * hashes, so a later edit of the work-dir file never changes a recorded revision.
 */
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { fail } from '../../core/errors'
import { isInside } from './cultShrine'

/** A targeted resume is at most 256 KiB. */
const MAX_RESUME_BYTES = 256 * 1024

const refuse = (message: string): never => fail('resume_refused', message)

/** The bytes of the work dir's resume file at `path`, checked; `resume_refused` when it may not be recorded. */
export async function readResumeFile(workDir: string, path: string): Promise<Uint8Array> {
  const root = await realpath(workDir)
  const real = await realpath(resolve(root, path)).catch(() => refuse('The resume file does not exist.'))
  if (!isInside(root, real)) refuse('The resume file is outside the run\'s work dir.')
  if (extname(real).toLowerCase() !== '.md') refuse('A resume is a .md file.')
  // Opening the real path without following a link closes the gap between the check and the read on POSIX.
  const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => refuse('The resume file cannot be read.'))
  try {
    const info = await handle.stat()
    if (!info.isFile()) refuse('The resume is not a regular file.')
    if (info.size > MAX_RESUME_BYTES) refuse('The resume file is over 256 KiB.')
    const bytes = new Uint8Array(info.size)
    const { bytesRead } = await handle.read(bytes, 0, info.size, 0)
    const read = bytes.subarray(0, bytesRead)
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(read)
    } catch {
      refuse('The resume file is not valid UTF-8.')
    }
    return read
  } finally {
    await handle.close()
  }
}
