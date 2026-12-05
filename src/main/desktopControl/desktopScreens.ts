/**
 * The desktop-control screenshots (dc-screens, D §5.7). OMP writes each silent screenshot of a computer-use session as
 * `omp-computer-*.png` into its launch `TEMP`, which a desktop-control launch points at the chat's own `computer`
 * folder (`<userData>/agents/omp/<chat id>/computer`); dc-live-facts proved that route, so nothing is read from the real
 * `%TEMP%`. While a chat owns control, main watches that folder and hands each new screenshot to the chat's running
 * `eval` item as a tool image (`AgentChatSessions.addComputerScreen`). The folder is deleted when control ends, and every
 * start sweeps all of them before any chat launches, so a crash never leaves screenshots of the person's screen behind.
 */
import { lstatSync, readdirSync, readFileSync, rmSync, unlinkSync, watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'
import { CHAT_IMAGE_MAX_BYTES, chatIdSchema } from '../../shared/agents/chat'
import { ompFilePaths } from '../terminals/ompSession'

/** The names OMP gives its computer-use screenshots. */
const SCREEN_NAME = /^omp-computer-[^\\/]+\.png$/i

/** A screenshot is read once its file has seen no change for this long, so a file still being written is not read half done. */
const SCREEN_SETTLE_MS = 150

const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** The chat's `computer` folder: a desktop-control launch's `TEMP`. */
export function computerFolder(userData: string, chatId: string): string {
  return join(dirname(ompFilePaths(userData, chatId).config), 'computer')
}

export interface ScreenWatch {
  /** Stops watching; a screenshot not yet read is dropped. */
  close(): void
}

/**
 * Watches `dir` and calls `onScreen` once with the bytes of each `omp-computer-*.png` in it, existing or new, once it has
 * settled (`SCREEN_SETTLE_MS`). Anything else, and any entry that is not a regular file, is ignored. A folder that cannot
 * be watched or read is logged, never thrown.
 */
export function watchComputerFolder(dir: string, onScreen: (bytes: Buffer) => void, log?: (line: string) => void): ScreenWatch {
  const seen = new Set<string>()
  const timers = new Map<string, NodeJS.Timeout>()
  let watcher: FSWatcher | null = null
  let closed = false
  const close = (): void => {
    closed = true
    watcher?.close()
    watcher = null
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }
  const take = (name: string): void => {
    timers.delete(name)
    if (closed || seen.has(name)) return
    seen.add(name)
    const path = join(dir, name)
    let bytes: Buffer
    try {
      const stat = lstatSync(path)
      if (!stat.isFile()) return
      if (stat.size > CHAT_IMAGE_MAX_BYTES) {
        log?.(`Desktop control skipped the screenshot ${path}: ${stat.size} bytes is over the ${CHAT_IMAGE_MAX_BYTES}-byte image limit.`)
        return
      }
      bytes = readFileSync(path)
    } catch (error: unknown) {
      log?.(`Desktop control could not read the screenshot ${path}: ${message(error)}`)
      return
    }
    onScreen(bytes)
  }
  const settle = (name: string | null): void => {
    if (closed || name === null || !SCREEN_NAME.test(name) || seen.has(name)) return
    clearTimeout(timers.get(name))
    timers.set(name, setTimeout(() => { take(name) }, SCREEN_SETTLE_MS))
  }
  try {
    watcher = watch(dir, (_event, name) => { settle(name) })
    watcher.on('error', (error: unknown) => {
      log?.(`Desktop control stopped watching ${dir}: ${message(error)}`)
      close()
    })
    for (const name of readdirSync(dir)) settle(name)
  } catch (error: unknown) {
    log?.(`Desktop control cannot watch ${dir} for screenshots: ${message(error)}`)
    close()
  }
  return { close }
}

/**
 * Deletes the chat's `computer` folder without ever following a link: when the chat folder is not a real directory
 * nothing is touched, and when `computer` itself is a link (junction or symlink) only the link is removed, never its
 * target's contents. A folder that cannot be removed is logged.
 */
export function removeComputerFolder(userData: string, chatId: string, log?: (line: string) => void): void {
  const dir = computerFolder(userData, chatId)
  try {
    const chat = lstatSync(dirname(dir), { throwIfNoEntry: false })
    if (chat === undefined || !chat.isDirectory()) return
    const computer = lstatSync(dir, { throwIfNoEntry: false })
    if (computer === undefined) return
    if (computer.isSymbolicLink()) unlinkSync(dir)
    else if (computer.isDirectory()) rmSync(dir, { recursive: true, force: true })
  } catch (error: unknown) {
    log?.(`Desktop control could not remove the screenshots in ${dir}: ${message(error)}`)
  }
}

/**
 * Startup (D §5.7 step 4): deletes every chat's `computer` folder of this profile (`<userData>/agents/omp/*\/computer`),
 * leaving the chats' other files. Only entries named like a chat id are touched and links are never followed
 * (`removeComputerFolder`). Runs before any chat launches.
 */
export function sweepComputerFolders(userData: string, log?: (line: string) => void): void {
  let chats: string[]
  try {
    chats = readdirSync(join(userData, 'agents', 'omp'))
  } catch {
    return
  }
  for (const chat of chats) {
    if (chatIdSchema.safeParse(chat).success) removeComputerFolder(userData, chat, log)
  }
}
