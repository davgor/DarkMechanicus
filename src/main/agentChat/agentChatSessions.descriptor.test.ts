/**
 * DM-1118: a GUI start cancelled, or a manager disposed, while the launch's DM client descriptor is being written
 * leaves no descriptor behind once that write lands. The write is held at its end (after the file exists) through the
 * one module boundary the manager writes it through, so the stop or dispose lands deterministically meanwhile.
 */
import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as TerminalFiles from '../terminals/terminalFiles'
import { agentChatRig } from './__mocks__/agentChatRig'

const held = vi.hoisted(() => ({ written: [] as string[], release: (): void => undefined, gate: Promise.resolve() }))

vi.mock('../terminals/terminalFiles', async (importOriginal) => {
  const actual = await importOriginal<typeof TerminalFiles>()
  return {
    ...actual,
    writeLaunchDmClient: async (options: TerminalFiles.LaunchDmClientOptions) => {
      const path = await actual.writeLaunchDmClient(options)
      if (path !== null) held.written.push(path)
      await held.gate
      return path
    }
  }
})

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  held.release()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** A rig whose omp grant has a mailbox, with the next descriptor write held until `held.release()`. */
function heldRig() {
  const r = agentChatRig('omp')
  cleanups.push(r.cleanup)
  const issue = r.deps.issueChatCli
  r.deps.issueChatCli = async (folder, grant, chat) => ({ ...await issue(folder, grant, chat), endpointId: 'me_gui' })
  held.written = []
  held.gate = new Promise<void>(resolve => { held.release = resolve })
  return r
}

/** Polls real file and process state (the descriptor write runs on the fs thread pool; no fake clock drives it). */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Expected condition was not reached within 3 seconds.')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('omp GUI launch: a descriptor written while its start ends (DM-1118)', () => {
  it('removes the descriptor a cancelled start’s write leaves, and spawns nothing', async () => {
    const r = heldRig(), chat = r.newChat()
    const starting = r.sessions.start(chat)
    await eventually(() => held.written.length === 1)
    await r.sessions.stop(chat)
    expect(await starting).toMatchObject({ status: 'failed' })
    held.release()
    await eventually(() => !existsSync(held.written[0]!))
    expect(r.children).toHaveLength(0)
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('removes the descriptor a write leaves once the manager is disposed meanwhile', async () => {
    const r = heldRig(), chat = r.newChat()
    const starting = r.sessions.start(chat)
    await eventually(() => held.written.length === 1)
    const disposed = r.sessions.dispose()
    held.release()
    await disposed
    await starting
    await eventually(() => !existsSync(held.written[0]!))
    expect(r.children).toHaveLength(0)
  })
})
