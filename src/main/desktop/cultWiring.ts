/**
 * The cult, attachment-open and job-export wiring of the desktop bridge (`bootstrap.ts`), kept free of Electron so each
 * seam is unit tested: Electron's own objects (`shell.openPath`, the dialog, the windows) arrive as parameters.
 */
import type { Db } from '../../core/db/database'
import type { ChatStore } from '../agents/chatStore'
import { createCultHandlers, type CultHandlerDeps, type CultHandlers } from '../cults/cultHandlers'
import { createJobExporter } from '../cults/cultJobExport'
import { createCultPipeline, type CultPipeline } from '../cults/cultPipeline'
import type { CultStore } from '../cults/cultStore'
import type { CultSupervisor } from '../cults/cultSupervisor'
import { logger } from '../logger'
import { createAttachmentOpenHandlers, type AttachmentOpenHandlers } from './attachmentOpenIpc'
import { createAttachmentLookup, type AttachmentLookup } from './attachmentProtocol'
import type { FolderRegistry } from './folderRegistry'
import type { WorkspacePool } from './workspacePool'
import type { ProjectWorkspace } from './workspaceClient'

/** One tracked folder's desktop workspace, or a throw for a folder that is not tracked. */
type WorkspaceFor = (folder: string) => ProjectWorkspace

/** The `dm-attachment:` lookup through each folder's own workspace, and the `attachments:openExternal` handlers over it. */
export function attachmentWiring(
  registry: Pick<FolderRegistry, 'pathForKey'>, pool: Pick<WorkspacePool, 'get'>, openPath: (path: string) => Promise<string>
): { lookup: AttachmentLookup; open: AttachmentOpenHandlers } {
  const lookup = createAttachmentLookup({
    pathForKey: (key) => registry.pathForKey(key),
    read: (path, id) => pool.get(path).call('attachment', id)
  })
  return { lookup, open: createAttachmentOpenHandlers({ lookup, openPath }) }
}

/** What the `cults:*` handlers need beyond the cult services: the folders, the database and the workspaces. */
interface CultHandlerWiring {
  appDb: Db
  registry: Pick<FolderRegistry, 'resolve'>
  /** The sanctum-aware workspace (`epicIn` may name a sanctum's epic). */
  gateWorkspace: WorkspaceFor
  /** The tracked folder's own workspace: the person's job export never targets a sanctum. */
  folderWorkspace: WorkspaceFor
  renderPdf: (markdown: string) => Promise<Buffer>
}

/** The `cults:*` handlers over the cult services, with the job exporter writing through the tracked folder only. */
export function cultHandlers(
  wiring: CultHandlerWiring,
  services: Pick<CultHandlerDeps, 'cults' | 'supervisor' | 'launcher' | 'models' | 'pipeline' | 'documents'>
): CultHandlers {
  return createCultHandlers({
    ...services,
    folders: wiring.registry,
    epicIn: (folder, epicId) => wiring.gateWorkspace(folder).getEpic({ epicId }),
    jobExports: createJobExporter({
      db: wiring.appDb, cults: services.cults, folders: wiring.registry, renderPdf: wiring.renderPdf,
      workspaceFor: wiring.folderWorkspace
    }),
    onUnexpectedError: (error) => logger.error('Cult request failed:', error)
  })
}

/** The run pipeline: member inboxes read through the human read path in the run's work folder, merged with its events. */
export function cultPipeline(appDb: Db, cults: CultStore, store: Pick<ChatStore, 'getChat'>, gateWorkspace: WorkspaceFor): CultPipeline {
  return createCultPipeline({
    db: appDb, cults,
    // Only main's own record of a member chat of this run names its mailbox.
    endpointOf: (run, chatId) => {
      const chat = store.getChat({ folder: run.workDir, id: chatId })
      return chat?.cultRunId === run.id ? (chat.endpointId ?? null) : null
    },
    readInbox: (run, endpointId, window) => gateWorkspace(run.workDir).call('cultMailRead', endpointId, window),
    onError: (error) => logger.error('Cult pipeline read failed:', error)
  })
}

/** Opens the native dialog over the focused window when there is one, unparented otherwise. */
export function overFocused<W, O, R>(focused: () => W | null, show: { parented: (parent: W, options: O) => R; alone: (options: O) => R }): (options: O) => R {
  return (options) => {
    const parent = focused()
    return parent ? show.parented(parent, options) : show.alone(options)
  }
}

interface QuitHold { busy: () => boolean; dispose: () => Promise<void> }

/** The quit also ends every cult run first: it is recorded interrupted and its upgrades revoked before the chats end. */
export function endingCults(chats: QuitHold, cults: Pick<CultSupervisor, 'busy' | 'dispose'>): QuitHold {
  return {
    busy: () => chats.busy() || cults.busy(),
    dispose: async () => {
      await cults.dispose()
      await chats.dispose()
    }
  }
}
