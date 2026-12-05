/**
 * Where a cult member's private files live (`cult-rules.md`, `cult-control.json`, `cult-wake.json`, `cult-status.json`):
 * the member chat's own agent folder, so deleting the chat removes them. A Skitarii (OMP) member's is its OMP folder
 * (`ompFilePaths`), an Antigravity member's `agents/antigravity/<chat id>` (`antigravityChatFolder`), beside the
 * launch's client descriptors in both. Throws for a malformed chat id.
 */
import { dirname } from 'node:path'
import type { CultAgent } from '../../shared/cults/cult'
import { ompFilePaths } from '../terminals/ompSession'
import { antigravityChatFolder } from '../terminals/terminalFiles'

export function cultMemberFolder(userData: string, chatId: string, agent: CultAgent = 'omp'): string {
  return agent === 'antigravity' ? antigravityChatFolder(userData, chatId) : dirname(ompFilePaths(userData, chatId).config)
}
