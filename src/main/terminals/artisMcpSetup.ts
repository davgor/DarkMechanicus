import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { z } from 'zod'
import { writePrivateFile } from './privateFile'
import { writeOmpMcpServers, type ArtisMcpSecretStore, type ArtisMcpServerSpec, type OmpMcpFile } from './ompMcpServers'

const secretRefSchema = z.object({ secretRef: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).strict()
const envSchema = z.record(z.string(), z.union([z.string(), secretRefSchema])).superRefine((values, context) => {
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === 'string' && /token|secret|password|credential|authorization|api[_-]?key/i.test(key)) {
      context.addIssue({ code: 'custom', path: [key], message: 'Secret environment values must use Artis secret references.' })
    }
  }
})
const serverSchema = z.discriminatedUnion('transport', [
  z.object({
    transport: z.literal('stdio'),
    command: z.string().min(1).refine(value => !value.includes('\0') && (process.platform !== 'win32' || win32.isAbsolute(value))),
    args: z.array(z.string().refine(value => !value.includes('\0') && !/^--?(?:api[-_]?key|token|password|secret|authorization)(?:=|$)/i.test(value))),
    env: envSchema.optional()
  }).strict(),
  z.object({
    transport: z.literal('http'),
    url: z.string().url().refine(value => {
      const parsed = new URL(value)
      return !parsed.username && !parsed.password && ![...parsed.searchParams.keys()].some(key => /token|secret|password|credential|api[_-]?key/i.test(key))
    }),
    headers: z.record(z.string(), secretRefSchema).optional()
  }).strict()
])
const setupSchema = z.object({ version: z.literal(1), folderIdentity: z.string().length(64), servers: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), serverSchema) }).strict()

interface ArtisMcpSetupPath { file: string; folderIdentity: string }
function setupPath(userData: string, folder: string): ArtisMcpSetupPath {
  const canonicalFolder = realpathSync(folder)
  const identityPath = process.platform === 'win32' ? canonicalFolder.toLocaleLowerCase('en-US') : canonicalFolder
  const folderIdentity = createHash('sha256').update(identityPath).digest('hex')
  return { file: join(userData, 'artis', 'mcp-setups', `${folderIdentity}.json`), folderIdentity }
}

/** Reads app-owned setup only for a main-authorized artist chat tied to the canonical tracked folder. */
export function readArtisMcpSetup(userData: string, folder: string, role: string): Readonly<Record<string, ArtisMcpServerSpec>> {
  if (role !== 'artist') return {}
  let target: ArtisMcpSetupPath
  try { target = setupPath(userData, folder) } catch { return {} }
  let value: unknown
  try { value = JSON.parse(readFileSync(target.file, 'utf8')) } catch { return {} }
  const parsed = setupSchema.safeParse(value)
  if (!parsed.success || parsed.data.folderIdentity !== target.folderIdentity) return {}
  return parsed.data.servers as Readonly<Record<string, ArtisMcpServerSpec>>
}

/** Main-process provisioning seam for the installer; it never writes into a workspace or renderer-selected path. */
export async function writeArtisMcpSetup(userData: string, folder: string, servers: Readonly<Record<string, ArtisMcpServerSpec>>): Promise<void> {
  const target = setupPath(userData, folder)
  const setup = setupSchema.parse({ version: 1, folderIdentity: target.folderIdentity, servers })
  await writePrivateFile(target.file, JSON.stringify(setup), 0o600)
}

/** Reads the app-owned enabled setup for a trusted artist folder and materializes its per-chat private OMP package. */
export async function writeArtisMcpOverlay(input: {
  userData: string
  chatId: string
  folder: string
  role: string
  secrets: ArtisMcpSecretStore
  platform: NodeJS.Platform
}): Promise<OmpMcpFile | null> {
  const servers = readArtisMcpSetup(input.userData, input.folder, input.role)
  return writeOmpMcpServers({ ...input, servers })
}
