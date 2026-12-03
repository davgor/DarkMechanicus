/**
 * The hooks a cult supervisor drives member terminals with (`cultMemberEntries`): grants attached to and detached from
 * a running PTY (revoked with it, or not), and `endChat`'s graceful end typing the exit keys at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventually, startTerminal, terminalRig, type TerminalRig } from './__mocks__/terminalSessionsRig'

let rig: TerminalRig

beforeEach(() => {
  rig = terminalRig()
})

afterEach(async () => {
  await rig.sessions.dispose()
  rig.cleanup()
})

/** Ends the chat's terminal at once; its fake PTY exits when killed, as a killed tree does. */
async function endKilled(chatId: string): Promise<void> {
  const pty = rig.host.last()
  const ending = rig.sessions.endChat(chatId)
  await eventually(() => pty.kills === 1, 'the kill')
  pty.exit()
  await ending
}

it('isolates a failing member observer and does not notify it after unsubscribe', async () => {
  const launchError = new Error('launch observer failed'), exitError = new Error('exit observer failed')
  const unlaunch = rig.sessions.onLaunch(() => { throw launchError })
  const unexit = rig.sessions.onExit(() => { throw exitError })
  const launched = vi.fn(), exited = vi.fn()
  rig.sessions.onLaunch(launched)
  rig.sessions.onExit(exited)
  const chat = rig.newChat()

  await startTerminal(rig, chat)
  await endKilled(chat.id)
  expect(rig.errors).toEqual([launchError, exitError])
  expect(launched).toHaveBeenCalledExactlyOnceWith(chat.id)
  expect(exited).toHaveBeenCalledExactlyOnceWith(chat.id)
  unlaunch()
  unexit()

  await startTerminal(rig, chat)
  await endKilled(chat.id)
  expect(launched.mock.calls).toEqual([[chat.id], [chat.id]])
  expect(exited.mock.calls).toEqual([[chat.id], [chat.id]])
  expect(rig.errors).toEqual([launchError, exitError])
  expect(rig.revoked).toEqual(['gr_1', 'gr_2'])
})

it('refuses a confirmed stop for a deleted scratch chat without affecting another live owner', async () => {
  const removed = rig.newProjectless(), kept = rig.newChat()
  await startTerminal(rig, removed)
  const generation = rig.sessions.owner(removed)!
  await endKilled(removed.id)
  rig.store.deleteChat(removed)
  await startTerminal(rig, kept)

  await expect(rig.sessions.stop(removed, generation)).rejects.toMatchObject({
    code: 'not_found', message: expect.stringContaining('project-less chats')
  })
  expect(rig.sessions.owner(kept)).not.toBeNull()
  expect(rig.revoked).toEqual(['gr_1'])
  expect(rig.host.last().kills).toBe(0)
  await endKilled(kept.id)
  expect(rig.revoked).toEqual(['gr_1', 'gr_2'])
})

describe('terminal sessions: grants of a running member terminal', () => {
  it('takes no grant for a chat without a running terminal, and none once its terminal is being stopped', async () => {
    const chat = rig.newChat()
    expect(rig.sessions.attachGrant(chat.id, 'gr_extra')).toBe(false)
    expect(rig.sessions.detachGrant(chat.id, 'gr_extra')).toBe(false)
    const { pty } = await startTerminal(rig, chat)
    const ending = rig.sessions.endChat(chat.id)
    expect(rig.sessions.attachGrant(chat.id, 'gr_late')).toBe(false)
    expect(rig.sessions.detachGrant(chat.id, 'gr_1')).toBe(false)
    pty.exit()
    await ending
    expect(rig.revoked).not.toContain('gr_late')
  })

  it('revokes an attached grant with the terminal, once even when attached twice', async () => {
    const chat = rig.newChat()
    await startTerminal(rig, chat)
    expect(rig.sessions.attachGrant(chat.id, 'gr_upgrade')).toBe(true)
    expect(rig.sessions.attachGrant(chat.id, 'gr_upgrade')).toBe(true)
    await endKilled(chat.id)
    expect(rig.revoked.filter((grantId) => grantId === 'gr_upgrade')).toEqual(['gr_upgrade'])
  })

  it('leaves a detached grant alone when the terminal ends, and detaches only a grant it holds', async () => {
    const chat = rig.newChat()
    await startTerminal(rig, chat)
    rig.sessions.attachGrant(chat.id, 'gr_upgrade')
    expect(rig.sessions.detachGrant(chat.id, 'gr_unknown')).toBe(false)
    expect(rig.sessions.detachGrant(chat.id, 'gr_upgrade')).toBe(true)
    expect(rig.sessions.detachGrant(chat.id, 'gr_upgrade')).toBe(false)
    await endKilled(chat.id)
    expect(rig.revoked).toContain('gr_1')
    expect(rig.revoked).not.toContain('gr_upgrade')
  })
})

describe('terminal sessions: ending a member terminal gracefully', () => {
  it('types the exit keys at once when no delay is given, and kills nothing when the CLI exits on its own', async () => {
    const chat = rig.newChat()
    const { pty } = await startTerminal(rig, chat)
    const ending = rig.sessions.endChat(chat.id, { input: '\u0004', withinMs: 10_000 })
    expect(pty.written).toContain('\u0004')
    pty.exit()
    await ending
    expect(pty.kills).toBe(0)
    expect(rig.clock.pending).toBe(0)
    expect(rig.sessions.generationOf(chat.id)).toBeNull()
  })

  it('reports a trusted exit request that fails, then kills the terminal once its time is up', async () => {
    const chat = rig.newChat()
    const { pty } = await startTerminal(rig, chat)
    const refused = new Error('The control file could not be written.')
    const ending = rig.sessions.endChat(chat.id, { request: () => Promise.reject(refused), input: '\u0004', inputAfterMs: 1_000, withinMs: 5_000 })
    await eventually(() => rig.errors.includes(refused), 'the refused request reported')
    rig.clock.advance(1_000)
    expect(pty.written).toContain('\u0004')
    expect(pty.kills).toBe(0)
    rig.clock.advance(4_000)
    await eventually(() => pty.kills === 1, 'the kill once the time is up')
    pty.exit()
    await ending
    expect(rig.revoked).toContain('gr_1')
  })

  it('ends a chat without a terminal at once', async () => {
    const chat = rig.newChat()
    await rig.sessions.endChat(chat.id, { input: '\u0004', withinMs: 5_000 })
    expect(rig.killed).toEqual([])
    expect(rig.clock.pending).toBe(0)
  })
})
