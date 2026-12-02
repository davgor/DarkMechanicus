/**
 * DM-1139: the `attachments:openExternal` channel (`window.dm.openAttachment`). A stored document (PDF or Markdown) is
 * copied to the system temp folder (`writeAttachmentTempFile`) and handed to the system viewer (`shell.openPath`).
 * Images and unknown ids are refused: images open in the in-app lightbox, and nothing here takes a path.
 */
import { createHash } from 'node:crypto'
import type { IpcMain } from 'electron'
import { writeAttachmentTempFile } from '../../core/attachments/tempFile'
import { DomainError, toErrorShape } from '../../core/errors'
import { isStableId } from '../../core/ids'
import type { CommandResult } from '../../shared/desktop/api'
import type { AttachmentMime } from '../../shared/domain/views'
import type { AttachmentLookup } from './attachmentProtocol'

const OPENS_EXTERNALLY: Record<AttachmentMime, boolean> = { 'image/png': false, 'image/jpeg': false, 'application/pdf': true, 'text/markdown': true }
const FOLDER_KEY_PATTERN = /^[0-9a-f]{32}$/

interface AttachmentOpenDeps {
  /** The stored bytes and mime for a folder key and id (`createAttachmentLookup`), or null. */
  lookup: AttachmentLookup
  /** Electron's `shell.openPath`: resolves to an error message, or '' once the default app has the file. */
  openPath(path: string): Promise<string>
  /** Where the temp copies go; the system temp folder's own subfolder when absent. */
  tempDir?: string
}

export interface AttachmentOpenHandlers {
  openExternal(folderKey: unknown, attachmentId: unknown): Promise<CommandResult<null>>
}

async function openDocument(deps: AttachmentOpenDeps, folderKey: unknown, attachmentId: unknown): Promise<void> {
  if (typeof folderKey !== 'string' || !FOLDER_KEY_PATTERN.test(folderKey) || typeof attachmentId !== 'string' || !isStableId(attachmentId, 'attachment')) {
    throw new DomainError('invalid_input', 'Unknown attachment.')
  }
  const stored = await deps.lookup(folderKey, attachmentId)
  if (stored === null) throw new DomainError('not_found', 'The attachment is not stored here.')
  if (!OPENS_EXTERNALLY[stored.mime]) throw new DomainError('invalid_input', 'Only PDF and Markdown attachments open in the system viewer.')
  const sha256 = createHash('sha256').update(stored.bytes).digest('hex')
  const path = writeAttachmentTempFile(sha256, stored.mime, stored.bytes, deps.tempDir)
  const error = await deps.openPath(path)
  if (error) throw new DomainError('invalid_state', error)
}

export function createAttachmentOpenHandlers(deps: AttachmentOpenDeps): AttachmentOpenHandlers {
  return {
    async openExternal(folderKey, attachmentId) {
      try {
        await openDocument(deps, folderKey, attachmentId)
        return { ok: true, data: null }
      } catch (error) {
        return { ok: false, error: toErrorShape(error) }
      }
    }
  }
}

export function registerAttachmentOpenIpc(ipcMain: Pick<IpcMain, 'handle'>, handlers: AttachmentOpenHandlers): void {
  ipcMain.handle('attachments:openExternal', (_event, folderKey: unknown, attachmentId: unknown) => handlers.openExternal(folderKey, attachmentId))
}
