/**
 * The fake agent's `[browser-native]` turn (`__fixtures__/nativeBrowser.mjs`): it may call `browser_status` through the
 * extension's client only over a descriptor that exists and names its own chat and launch generation, and it reports a
 * client its runtime cannot load with the exact error rather than a reply.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeScratch } from '../../test/removeScratch'
import { descriptorFacts, nativeBrowserStatus, typeScriptSiblings } from './__fixtures__/nativeBrowser.mjs'

const CHAT = 'chat_native', GENERATION = '3f3d87e5-854a-4a89-989b-634b09718abe'
let root: string
let config: string
let extension: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dm-native-browser-'))
  config = join(root, 'omp', CHAT, 'config.yml')
  extension = join(root, 'extension', 'index.ts')
})
afterEach(() => { removeScratch(root) })

/** Writes `body` as the descriptor `<root>/omp/<chat>/dm-client/<generation>.json` and answers its path. */
function descriptor(body: Record<string, unknown>, chat = CHAT, generation = GENERATION): string {
  const dir = join(root, 'omp', chat, 'dm-client')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${generation}.json`)
  writeFileSync(path, JSON.stringify(body))
  return path
}

describe('descriptorFacts', () => {
  it('names the chat and launch when the file in this chat’s folder carries both', () => {
    const path = descriptor({ chatId: CHAT, generation: GENERATION })
    expect(descriptorFacts(path, config)).toEqual({ descriptor: path, exists: true, chatId: CHAT, generation: GENERATION, names: true })
  })

  it('names nothing for another chat’s id, another generation, or a file in another chat’s folder', () => {
    expect(descriptorFacts(descriptor({ chatId: 'chat_other', generation: GENERATION }), config).names).toBe(false)
    expect(descriptorFacts(descriptor({ chatId: CHAT, generation: 'other-generation' }), config).names).toBe(false)
    expect(descriptorFacts(descriptor({ chatId: CHAT, generation: GENERATION }, 'chat_other'), config)).toMatchObject({ exists: true, chatId: CHAT, names: false })
  })

  it('reports no variable, a missing file and an unknown chat without reading anything', () => {
    expect(descriptorFacts(undefined, config)).toEqual({ descriptor: null, exists: false, chatId: CHAT, names: false })
    const gone = join(root, 'omp', CHAT, 'dm-client', `${GENERATION}.json`)
    expect(descriptorFacts(gone, config)).toEqual({ descriptor: gone, exists: false, chatId: CHAT, names: false })
    const path = descriptor({ chatId: CHAT, generation: GENERATION })
    expect(descriptorFacts(path, undefined)).toMatchObject({ exists: true, chatId: null, names: false })
  })
})

describe('nativeBrowserStatus', () => {
  const env = (path?: string) => (path === undefined ? {} : { DM_SKITARII_CLIENT_DESCRIPTOR: path })

  it('calls browser_status through the client in the dmClient.ts beside the extension, and answers its reply', async () => {
    const path = descriptor({ chatId: CHAT, generation: GENERATION })
    const run = vi.fn(async () => ({ ok: true, data: { enabled: true } }))
    const deps = { marker: 'node deps' }
    const createDmClient = vi.fn(() => ({ run }))
    const load = vi.fn(async () => ({ createDmClient, nodeDmClientDeps: () => deps }))
    const outcome = await nativeBrowserStatus({ env: env(path), configPath: config, extensionPath: extension, load })
    expect(load).toHaveBeenCalledWith(pathToFileURL(join(root, 'extension', 'dmClient.ts')).href)
    expect(createDmClient).toHaveBeenCalledWith(deps)
    expect(run).toHaveBeenCalledWith('browser_status', {})
    expect(outcome).toEqual({ descriptor: path, exists: true, chatId: CHAT, generation: GENERATION, names: true, reply: { ok: true, data: { enabled: true } } })
  })

  it('loads no client without a descriptor, or with one that names another launch', async () => {
    const load = vi.fn()
    expect(await nativeBrowserStatus({ env: env(), configPath: config, extensionPath: extension, load })).toMatchObject({ exists: false, error: 'no descriptor file' })
    const other = descriptor({ chatId: CHAT, generation: 'other-generation' })
    expect(await nativeBrowserStatus({ env: env(other), configPath: config, extensionPath: extension, load }))
      .toMatchObject({ exists: true, names: false, error: 'the descriptor names another chat or launch' })
    expect(load).not.toHaveBeenCalled()
  })

  it('reports the exact load error, of an Error or anything thrown, and no reply', async () => {
    const path = descriptor({ chatId: CHAT, generation: GENERATION })
    const failed = new Error('Cannot find module ./contextDelivery')
    failed.name = 'ERR_MODULE_NOT_FOUND'
    const outcome = await nativeBrowserStatus({ env: env(path), configPath: config, extensionPath: extension, load: async () => { throw failed } })
    expect(outcome).toMatchObject({ names: true, loadError: 'ERR_MODULE_NOT_FOUND: Cannot find module ./contextDelivery' })
    expect(outcome).not.toHaveProperty('reply')
    expect(await nativeBrowserStatus({ env: env(path), configPath: config, extensionPath: extension, load: () => Promise.reject('plain') }))
      .toMatchObject({ loadError: 'plain' })
  })
})

describe('typeScriptSiblings', () => {
  const missing = () => { throw new Error('not found') }

  it('resolves what Node finds as it is, and a relative specifier Node cannot find as its .ts sibling', () => {
    const found = vi.fn(() => ({ url: 'file:///x.js' }))
    expect(typeScriptSiblings('./x', { parentURL: 'p' }, found)).toEqual({ url: 'file:///x.js' })
    const next = vi.fn((specifier: string) => (specifier === './contextDelivery.ts' ? { url: 'file:///contextDelivery.ts' } : missing()))
    expect(typeScriptSiblings('./contextDelivery', { parentURL: 'p' }, next)).toEqual({ url: 'file:///contextDelivery.ts' })
    expect(next).toHaveBeenLastCalledWith('./contextDelivery.ts', { parentURL: 'p' })
  })

  it('rethrows for a bare package or a relative .ts file Node cannot find, trying nothing else', () => {
    for (const specifier of ['some-package', './gone.ts']) {
      const next = vi.fn(missing)
      expect(() => typeScriptSiblings(specifier, {}, next)).toThrow('not found')
      expect(next).toHaveBeenCalledTimes(1)
    }
  })
})
