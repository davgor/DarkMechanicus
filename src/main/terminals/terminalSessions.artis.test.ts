import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ChatRecord } from '../../shared/agents/chat'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import { startTerminal, terminalRig } from './__mocks__/terminalSessionsRig'
import { writeArtisMcpSetup } from './artisMcpSetup'

it('loads an enabled tool only for the artist PTY and drops its private package when the setup is disabled', async () => {
  const rig = terminalRig({ agents: [builtInAgent('omp')] })
  const argvFor = async (chat: ChatRecord) => {
    const { pty } = await startTerminal(rig, chat)
    const args = pty.spec.args
    if (typeof args === 'string') throw new Error('Expected the terminal rig’s POSIX argv')
    pty.exit()
    return args.flatMap((arg, index) => arg === '-e' ? [args[index + 1]!] : [])
  }
  try {
    const worker = rig.newChat('omp')
    const artist = rig.store.createChat({ folder: rig.repo, agent: 'omp', role: 'artist', model: null, allowSave: false, surface: 'terminal' })
    const command = join(rig.root, 'render tools', 'render.exe')
    await writeArtisMcpSetup(rig.userData, rig.repo, { render: { transport: 'stdio', command, args: ['--preview'] } })
    const packages = await argvFor(artist)
    expect(packages).toHaveLength(2)
    const manifest = join(packages[1]!, '.mcp.json')
    expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual({ mcpServers: { render: { type: 'stdio', command, args: ['--preview'] } } })
    expect(await argvFor(worker)).toEqual([packages[0]])
    await writeArtisMcpSetup(rig.userData, rig.repo, {})
    expect(await argvFor(artist)).toEqual([packages[0]])
    expect(existsSync(manifest)).toBe(false)
  } finally {
    await rig.sessions.dispose()
    rig.cleanup()
  }
})
