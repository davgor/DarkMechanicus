import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { ArtisMcpSecretRef, ArtisMcpSecretStore } from './ompMcpServers'
import { writePrivateFile } from './privateFile'

export interface ArtisMcpCrypto {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(data: Buffer): string
}

const storedSecretsSchema = z.object({
  version: z.literal(1),
  secrets: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), z.string().min(1))
}).strict()

/** Resolves only Artis-owned reference ids from the app's encrypted secret file; unavailable or corrupt storage fails closed. */
export function createArtisMcpSecretStore(file: string, crypto: ArtisMcpCrypto): ArtisMcpSecretStore {
  return {
    resolve(ref: ArtisMcpSecretRef): string | null {
      if (!crypto.isEncryptionAvailable() || !/^[A-Za-z0-9_-]{1,64}$/.test(ref)) return null
      let stored: unknown
      try { stored = JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
      const parsed = storedSecretsSchema.safeParse(stored)
      if (!parsed.success) return null
      const encrypted = parsed.data.secrets[ref]
      if (!encrypted) return null
      try { return crypto.decryptString(Buffer.from(encrypted, 'base64')) || null } catch { return null }
    }
  }
}

/** Stores a secret only as OS-encrypted bytes under an Artis-owned reference id. */
export async function writeArtisMcpSecret(file: string, ref: ArtisMcpSecretRef, value: string, crypto: ArtisMcpCrypto): Promise<void> {
  if (!crypto.isEncryptionAvailable()) throw new Error('OS-backed Artis secret storage is unavailable.')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(ref) || value.length === 0) throw new Error('Invalid Artis secret reference or value.')
  let secrets: Record<string, string> = {}
  try {
    const existing: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const parsed = storedSecretsSchema.parse(existing)
    secrets = parsed.secrets
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('The Artis secret store is unavailable or corrupt.')
  }
  secrets[ref] = crypto.encryptString(value).toString('base64')
  await writePrivateFile(file, JSON.stringify({ version: 1, secrets }), 0o600)
}
