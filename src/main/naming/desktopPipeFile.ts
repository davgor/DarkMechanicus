/**
 * Where the desktop records its live control pipe address: `userData/agents/desktop-pipe/address`, rewritten each
 * time the pipe listens. A chat's `dm` launcher reads it at call time when its process has no `DM_DESKTOP_PIPE`, as a
 * tool subprocess with a scrubbed environment does (an OMP eval kernel, DM-1151), so the address is never frozen
 * into a launcher and a desktop restart never leaves one stale. The file holds the address only, never a grant: the
 * pipe still authorizes every request by its token.
 */
import { join } from 'node:path'
import { writePrivateFile } from '../terminals/privateFile'

/** The address file under `userData`. */
export function desktopPipeFile(userData: string): string {
  return join(userData, 'agents', 'desktop-pipe', 'address')
}

/** Records the listening pipe's address (0600, in its own 0700 folder), replacing the last one. */
export async function recordDesktopPipe(userData: string, address: string): Promise<void> {
  await writePrivateFile(desktopPipeFile(userData), address, 0o600)
}
