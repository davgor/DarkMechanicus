/**
 * An Antigravity chat in its terminal (DM-1246): the first start asks once whether agy's global bridge entry may be
 * registered (over the real `antigravityMcp` and a fake agy), the launch carries the descriptor and the grant either
 * way, the instructions name the native tools only with the entry, the person's keys (and nothing a terminal answers on
 * its own) reach `onPersonInput`, and `pasteIfRunning` says whether it pasted.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import { fakeAgy } from '../desktop/__mocks__/fakeAgy'
import { createAntigravityMcp, type AntigravityMcp } from '../desktop/antigravityMcp'
import { startTerminal, terminalRig, type TerminalRig } from './__mocks__/terminalSessionsRig'
import { terminalFilePaths } from './terminalFiles'

const BRIDGE = { command: '/Apps/dark-mechanicus', args: ['/Apps/out/main/chatBridge.js'] }
const DESCRIPTOR_ENV = 'DM_SKITARII_CLIENT_DESCRIPTOR'

let rig: TerminalRig | undefined
afterEach(() => {
  rig?.cleanup()
  rig = undefined
})

function setup(answer: boolean, extra: { onPersonInput?: (chatId: string) => void } = {}) {
  const agy = fakeAgy()
  let declined = false
  const confirm = vi.fn(async () => answer)
  const mcp: AntigravityMcp = createAntigravityMcp({
    agyPath: () => '/opt/agy', probe: { platform: 'linux', inspect: () => 'ok' }, run: agy.run, bridge: () => BRIDGE, configFile: '/home/dev/.gemini/config/mcp_config.json',
    confirm, consent: { declined: () => declined, setDeclined: value => { declined = value } }, onError: () => {}
  })
  const nativeTools = { ensureForTerminal: vi.fn(() => mcp.ensureForTerminal()) }
  rig = terminalRig({ agents: [builtInAgent('antigravity')], deps: () => ({ nativeTools }) })
  if (extra.onPersonInput !== undefined) rig.sessions.onPersonInput(extra.onPersonInput)
  return { agy, confirm, nativeTools: nativeTools.ensureForTerminal, rig }
}

const instructionsOf = (r: TerminalRig, chatId: string): string => readFileSync(terminalFilePaths(r.userData, chatId, 'darwin').instructions, 'utf8')

async function startAndStop(r: TerminalRig, chat: ReturnType<TerminalRig['newChat']>) {
  const { pty } = await startTerminal(r, chat)
  pty.exit()
  await vi.waitFor(() => expect(r.sessions.isRunning(chat.id)).toBe(false))
  return pty
}

describe('the first terminal start of an Antigravity chat', () => {
  it('asks once, registers the entry on OK with one add, and starts with the native-tool instructions', async () => {
    const { agy, confirm, rig: r } = setup(true)
    const chat = r.newChat('antigravity')
    const pty = await startAndStop(r, chat)

    expect(confirm).toHaveBeenCalledOnce()
    expect(agy.calls.filter(call => call[1] === 'add')).toEqual([['mcp', 'add', '-e', 'ELECTRON_RUN_AS_NODE=1', 'darkmechanicus', '--', BRIDGE.command, ...BRIDGE.args]])
    const text = instructionsOf(r, chat.id)
    expect(text).toContain('`dm_call` tool of the `darkmechanicus` MCP server')
    expect(text).not.toContain('There is no MCP server in this chat')
    expect(pty.spec.env[DESCRIPTOR_ENV]).toMatch(/dm-client/)
    expect(pty.spec.env['DM_SESSION_TOKEN']).toMatch(/^token-gr_/)

    const second = r.newChat('antigravity')
    await startAndStop(r, second)
    expect(confirm).toHaveBeenCalledOnce()
    expect(agy.calls.filter(call => call[1] === 'add')).toHaveLength(1)
  })

  it('runs no agy command on Cancel, remembers it, keeps the descriptor and the grant, and gives the CLI instructions', async () => {
    const { agy, confirm, rig: r } = setup(false)
    const chat = r.newChat('antigravity')
    const pty = await startAndStop(r, chat)

    expect(agy.calls.every(call => call[1] === 'list')).toBe(true)
    expect(instructionsOf(r, chat.id)).toContain('There is no MCP server in this chat')
    expect(instructionsOf(r, chat.id)).not.toContain('`dm_call` tool')
    expect(pty.spec.env[DESCRIPTOR_ENV]).toMatch(/dm-client/)
    expect(pty.spec.env['DM_SESSION_TOKEN']).toMatch(/^token-gr_/)

    const later = r.newChat('antigravity')
    await startAndStop(r, later)
    expect(confirm).toHaveBeenCalledOnce()
    expect(agy.calls.some(call => call[1] === 'add')).toBe(false)
    expect(instructionsOf(r, later.id)).toContain('There is no MCP server in this chat')
  })

  it('asks nothing of a project-less chat, which has no descriptor and no mail tools', async () => {
    const { nativeTools, rig: r } = setup(true)
    const chat = r.newProjectless('antigravity')
    const pty = await startAndStop(r, chat)
    expect(nativeTools).not.toHaveBeenCalled()
    expect(pty.spec.env[DESCRIPTOR_ENV]).toBeUndefined()
  })

  it('does not ask for any other agent', async () => {
    const { nativeTools, rig: r } = setup(true)
    r.cleanup()
    rig = terminalRig({ deps: () => ({ nativeTools: { ensureForTerminal: nativeTools } }) })
    await startAndStop(rig, rig.newChat('claude'))
    expect(nativeTools).not.toHaveBeenCalled()
  })
})

describe('the descriptor of an Antigravity terminal launch', () => {
  it('exists while the terminal runs, holds no grant, and is removed when the terminal ends', async () => {
    const { rig: r } = setup(false)
    const chat = r.newChat('antigravity')
    const { pty } = await startTerminal(r, chat)
    const path = pty.spec.env[DESCRIPTOR_ENV]!
    expect(path.startsWith(join(r.userData, 'agents', 'antigravity', chat.id, 'dm-client'))).toBe(true)
    expect(readFileSync(path, 'utf8')).not.toContain('token-gr_')
    pty.exit()
    await vi.waitFor(() => expect(existsSync(path)).toBe(false))
  })

  it('is removed again when the PTY cannot be started', async () => {
    const { rig: r } = setup(false)
    const chat = r.newChat('antigravity')
    let written: string | undefined
    r.host.spawn = (spec) => {
      written = spec.env[DESCRIPTOR_ENV]
      throw new Error('no pty')
    }
    const answer = await r.sessions.start(chat, { kickoff: 'Carry the card to Ready for review.' })
    expect(answer).toMatchObject({ state: 'failed', message: 'no pty' })
    expect(written).toBeDefined()
    await vi.waitFor(() => expect(existsSync(written!)).toBe(false))
  })
})

describe('the person typing in the terminal', () => {
  it.each([['text', 'hello'], ['Enter', '\r'], ['an arrow key', '\u001b[A'], ['a paste', '\u001b[200~x\u001b[201~']])('reaches onPersonInput for %s', async (_name, data) => {
    const onPersonInput = vi.fn()
    const { rig: r } = setup(true, { onPersonInput })
    const chat = r.newChat('antigravity')
    await startTerminal(r, chat)
    r.sessions.write(chat.id, data)
    expect(onPersonInput).toHaveBeenCalledExactlyOnceWith(chat.id)
  })

  it.each([['a cursor position report', '\u001b[12;40R'], ['device attributes', '\u001b[?62;4c'], ['a focus event', '\u001b[I'], ['a mode report', '\u001b[?2026;1$y'], ['an OSC reply', '\u001b]11;rgb:0000/0000/0000\u0007'], ['nothing', '']])('does not count %s', async (_name, data) => {
    const onPersonInput = vi.fn()
    const { rig: r } = setup(true, { onPersonInput })
    const chat = r.newChat('antigravity')
    await startTerminal(r, chat)
    r.sessions.write(chat.id, data)
    expect(onPersonInput).not.toHaveBeenCalled()
  })

  it('stops telling a listener that unsubscribed', async () => {
    const onPersonInput = vi.fn()
    const { rig: r } = setup(true)
    const stop = r.sessions.onPersonInput(onPersonInput)
    const chat = r.newChat('antigravity')
    await startTerminal(r, chat)
    stop()
    r.sessions.write(chat.id, 'hello')
    expect(onPersonInput).not.toHaveBeenCalled()
  })

  it('does not count input for a chat whose terminal does not run', () => {
    const onPersonInput = vi.fn()
    const { rig: r } = setup(true, { onPersonInput })
    r.sessions.write(r.newChat('antigravity').id, 'hello')
    expect(onPersonInput).not.toHaveBeenCalled()
  })
})

describe('pasteIfRunning', () => {
  it('says whether the text went into a running terminal, and queues nothing for a stopped one', async () => {
    const { rig: r } = setup(true)
    const chat = r.newChat('antigravity')
    expect(r.sessions.pasteIfRunning(chat, 'early')).toBe(false)
    const { pty } = await startTerminal(r, chat)
    expect(r.sessions.pasteIfRunning(chat, 'now')).toBe(true)
    pty.exit()
    await vi.waitFor(() => expect(r.sessions.isRunning(chat.id)).toBe(false))
    expect(r.sessions.pasteIfRunning(chat, 'late')).toBe(false)
  })

  it('pastes nothing once the manager is shutting down', async () => {
    const { rig: r } = setup(true)
    const chat = r.newChat('antigravity')
    const { pty } = await startTerminal(r, chat)
    const disposing = r.sessions.dispose()
    pty.exit()
    await disposing
    expect(r.sessions.pasteIfRunning(chat, 'too late')).toBe(false)
  })
})
