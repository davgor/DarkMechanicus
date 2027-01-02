/**
 * Whose details private-details mode hides: the home folder, the account name and the person's full name, as the
 * system knows them. Node has no full name, so the system's own tool is asked for it, once per launch.
 */
import { execFile } from 'node:child_process'
import { userInfo } from 'node:os'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import type { PrivacyContext } from '../../shared/privacy/privateDetails'

const execFileAsync = promisify(execFile)

/** Runs a program and answers what it printed; rejects when it fails. */
type Run = (file: string, args: readonly string[]) => Promise<string>

interface PrivacyContextDeps {
  homeDir: string
  logger: { warn(message: string, ...details: unknown[]): void }
  userName?: () => string
  platform?: NodeJS.Platform
  run?: Run
}

const WINDOWS_FULL_NAME =
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ([adsi]"WinNT://$env:USERDOMAIN/$env:USERNAME,user").FullName'

async function readFullName(platform: NodeJS.Platform, userName: string, run: Run): Promise<string> {
  if (platform === 'darwin') return (await run('/usr/bin/id', ['-F'])).trim()
  if (platform === 'win32') {
    // By its full path, so a program in the working folder can never stand in for it.
    const powershell = win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    return (await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_FULL_NAME])).trim()
  }
  // The account's comment field: the full name, then a comma and the office and phone numbers.
  const comment = (await run('getent', ['passwd', userName])).split(':')[4] ?? ''
  return comment.split(',')[0]!.trim()
}

/** Reads the context. A full name the system does not tell is logged and left empty, and asked for again next time. */
export function createPrivacyContext(deps: PrivacyContextDeps): () => Promise<PrivacyContext> {
  const {
    homeDir,
    logger,
    userName: readUserName = () => userInfo().username,
    platform = process.platform,
    run = async (file, args) => (await execFileAsync(file, args, { windowsHide: true, timeout: 5_000 })).stdout
  } = deps
  let known: string | undefined
  return async () => {
    const userName = readUserName()
    try {
      known ??= await readFullName(platform, userName, run)
    } catch (error) {
      logger.warn('The full name to hide could not be read:', error)
    }
    return { homeDir, userName, fullName: known ?? '' }
  }
}

/** The context for those who can wait for it, and for those who cannot. */
export interface KnownPrivacyContext {
  read(): Promise<PrivacyContext>
  /** The last context read, null before the first; asks for a fresh one each time, for the next call. */
  known(): PrivacyContext | null
}

export function keepPrivacyContext(read: () => Promise<PrivacyContext>, logger: PrivacyContextDeps['logger']): KnownPrivacyContext {
  let last: PrivacyContext | null = null
  const readAndKeep = async (): Promise<PrivacyContext> => {
    last = await read()
    return last
  }
  return {
    read: readAndKeep,
    known: () => {
      readAndKeep().catch((error: unknown) => logger.warn('The details to hide could not be read:', error))
      return last
    }
  }
}
