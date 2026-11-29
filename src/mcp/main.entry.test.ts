import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js'
import { expect, it, vi } from 'vitest'
import { createHarness } from '../test/workspaceHarness'

/** Runs the actual mcp.js entry on isolated stdio, never attaching it to the test runner's input stream. */
async function startEntry(script: string, args: string[]) {
  const input = new PassThrough()
  const output = new PassThrough()
  const lines = createInterface({ input: output })
  const replies = lines[Symbol.asyncIterator]()
  const argv = process.argv
  const warningListeners = process.rawListeners('warning')
  const signals = ['SIGINT', 'SIGTERM'] as const
  const signalListeners = signals.map(signal => new Set(process.rawListeners(signal)))
  const { log, info, debug } = console
  const stderr: string[] = []
  let stdout = ''
  let ready!: () => void
  let exit!: (code: Parameters<typeof process.exit>[0]) => void
  const started = new Promise<void>(resolve => { ready = resolve })
  const exited = new Promise<Parameters<typeof process.exit>[0]>(resolve => { exit = resolve })
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout += String(chunk)
    return output.write(chunk)
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr.push(String(chunk))
    if (String(chunk).includes(' ready: ')) ready()
    return true
  })
  vi.spyOn(process, 'exit').mockImplementation(code => {
    exit(code)
    output.end()
    ready()
    return undefined as never
  })
  const dispose = () => {
    lines.close()
    input.destroy()
    output.destroy()
    process.argv = argv
    Object.assign(console, { log, info, debug })
    process.removeAllListeners('warning')
    for (const listener of warningListeners) process.on('warning', listener as NodeJS.WarningListener)
    for (const [index, signal] of signals.entries()) {
      for (const listener of process.rawListeners(signal)) {
        if (!signalListeners[index]?.has(listener)) process.off(signal, listener as NodeJS.SignalsListener)
      }
    }
    vi.restoreAllMocks()
  }
  const close = async () => {
    try {
      input.end()
      return await exited
    } finally {
      dispose()
    }
  }
  process.argv = [process.execPath, script, ...args]
  // The real entry check runs at module load, after the isolated process arguments are in place.
  vi.resetModules()
  await import('./main')
  if (!args.includes('--help')) await started
  let id = 0
  const notify = (method: string, params?: object) => input.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  const call = async (method: string, params?: object) => {
    const expected = ++id
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: expected, method, params })}\n`)
    const line = await replies.next()
    if (line.done) throw new Error(`MCP exited before replying to ${method}: ${stderr.join('')}`)
    const reply = JSON.parse(line.value)
    expect(reply).toMatchObject({ jsonrpc: '2.0', id: expected })
    return reply.result
  }
  return { call, notify, close, dispose, stderr, stdout: () => stdout }
}

it('serves real development claims over stdio and closes the workspace on EOF', async () => {
  const h = createHarness()
  try {
    vi.stubEnv('DARKMECHANICUS_HOME', h.homeDir)
    const dev = join(h.homeDir, 'development')
    mkdirSync(dev)
    writeFileSync(join(dev, 'package.json'), JSON.stringify({ version: '4.5.6' }))
    const script = join(dev, 'out', 'main', 'mcp.js')
    const desktop = h.open('desktop', { mode: 'db' })
    await desktop.initializeRepository({ name: 'Development Godot fixture' })
    writeFileSync(join(h.root, 'project.godot'), 'config/features=PackedStringArray("4.7", "Forward Plus")\n')
    const active = await desktop.createKanbanCard({ title: 'Export the Godot project' })
    const inactive = await desktop.createKanbanCard({ title: 'Export without guidance' })
    for (const cardId of [active.id, inactive.id]) await desktop.playKanbanCard({ cardId })

    const entry = await startEntry(script, ['--repo', h.root, '--role', 'orchestrator', '--label', 'Development MCP fixture'])
    try {
      const info = await entry.call('initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'entry-test', version: '1.0.0' }
      })
      expect(info.serverInfo).toEqual({ name: 'darkmechanicus', version: '4.5.6' })
      entry.notify('notifications/initialized')
      const claim = (cardId: string) => entry.call('tools/call', { name: 'claim_kanban_card', arguments: { cardId } })
      const first = await claim(active.id)
      expect(first.structuredContent).toMatchObject({ ok: true, data: { cardId: active.id } })
      expect(first.structuredContent.data.gamedev.instructions).toContain('Official agent surface: godot CLI')
      expect(first.structuredContent.data.gamedev.instructions).toContain(join(dev, 'resources', 'gamedev-skills', 'router', 'SKILL.md'))

      await desktop.setGamedevSkills({ setting: 'off' })
      const second = await claim(inactive.id)
      expect(second.structuredContent).toMatchObject({ ok: true, data: { cardId: inactive.id } })
      expect(second.structuredContent.data).not.toHaveProperty('gamedev')
      expect(entry.stderr.join('')).toContain(`ready: repo=${h.root} role=orchestrator`)
    } finally {
      expect(await entry.close()).toBe(0)
    }
    expect((await desktop.getKanbanCard({ cardId: active.id })).openAttempt).toEqual({ number: 1, state: 'claimed' })
    expect(await desktop.listSessions()).toContainEqual(expect.objectContaining({ label: 'Development MCP fixture', active: false }))
  } finally {
    vi.unstubAllEnvs()
    h.cleanup()
  }
})

it('reports a missing workspace on stderr without emitting protocol output', async () => {
  const h = createHarness()
  try {
    const missing = join(h.root, 'missing')
    const entry = await startEntry(join(h.homeDir, 'out', 'main', 'mcp.js'), ['--repo', missing])
    expect(await entry.close()).toBe(1)
    expect(entry.stdout()).toBe('')
    expect(entry.stderr.join('')).toContain(`Repository folder not found or unreadable: ${missing}`)
  } finally {
    h.cleanup()
  }
})

it('prints entry help without attempting to open the requested workspace', async () => {
  const h = createHarness()
  try {
    const missing = join(h.root, 'missing')
    const entry = await startEntry(join(h.homeDir, 'out', 'main', 'mcp.js'), ['--repo', missing, '--help'])
    try {
      expect(entry.stdout()).toContain('Usage:')
      expect(entry.stderr).toEqual([])
    } finally {
      entry.dispose()
    }
  } finally {
    h.cleanup()
  }
})

it('offers initialization over stdio when there is no existing workspace session', async () => {
  const h = createHarness()
  try {
    vi.stubEnv('DARKMECHANICUS_HOME', h.homeDir)
    const entry = await startEntry(join(h.homeDir, 'out', 'main', 'mcp.js'), ['--repo', h.root, '--role', 'planner'])
    try {
      expect(entry.stderr.join('')).toContain('session=none')
      expect(entry.stderr.join('')).toContain('Call the initialize_repository tool')
      const result = await entry.call('tools/call', { name: 'initialize_repository', arguments: { name: 'First setup' } })
      expect(result.structuredContent).toMatchObject({ ok: true, data: { name: 'First setup' } })
    } finally {
      expect(await entry.close()).toBe(0)
    }
    expect(await h.open('reader').getProject()).toMatchObject({ name: 'First setup' })
  } finally {
    vi.unstubAllEnvs()
    h.cleanup()
  }
})
