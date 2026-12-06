import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createArtisMcpSecretStore, writeArtisMcpSecret } from './artisMcpSecretStore'
import type { ArtisMcpSecretRef } from './ompMcpServers'

let root: string
let file: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'artis-secrets-')); file = join(root, 'secrets.json') })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('Artis MCP secret store', () => {
  it('decrypts only a matching Artis reference from safeStorage-backed data', () => {
    const secret = 'fixture-only-secret'
    writeFileSync(file, JSON.stringify({ version: 1, secrets: { api: Buffer.from('encrypted').toString('base64') } }))
    const store = createArtisMcpSecretStore(file, { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(`enc:${value}`), decryptString: value => value.toString().startsWith('encrypted') ? secret : '' })
    expect(store.resolve('api' as ArtisMcpSecretRef)).toBe(secret)
    expect(store.resolve('missing' as ArtisMcpSecretRef)).toBeNull()
    expect(store.resolve('../api' as ArtisMcpSecretRef)).toBeNull()
  })

  it('fails closed when OS encryption is unavailable or storage is absent/corrupt', () => {
    const unavailable = createArtisMcpSecretStore(file, { isEncryptionAvailable: () => false, encryptString: value => Buffer.from(value), decryptString: () => 'unexpected' })
    expect(unavailable.resolve('api' as ArtisMcpSecretRef)).toBeNull()
    writeFileSync(file, '{broken')
    const corrupt = createArtisMcpSecretStore(file, { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: () => 'unexpected' })
    expect(corrupt.resolve('api' as ArtisMcpSecretRef)).toBeNull()
  })

  it('persists only encrypted bytes and resolves the provisioned Artis reference', async () => {
    const secret = 'fixture-only-secret'
    const crypto = { isEncryptionAvailable: () => true, encryptString: (value: string) => Buffer.from(`encrypted:${value}`), decryptString: (value: Buffer) => value.toString().replace(/^encrypted:/, '') }
    await writeArtisMcpSecret(file, 'api' as ArtisMcpSecretRef, secret, crypto)
    expect(readFileSync(file, 'utf8')).not.toContain(secret)
    expect(createArtisMcpSecretStore(file, crypto).resolve('api' as ArtisMcpSecretRef)).toBe(secret)
  })
})
