/**
 * Desktop control for an Antigravity owner (DM-1249): the desktop helper is the process that acts, so every end
 * terminates it first, in the step that closes the border, and agy's tree after it. The kill paths run over a fake
 * session manager on a fake clock; enabling runs over the real one and the fake `agy acp`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DM_CLIENT_DESCRIPTOR_ENV } from '../../../resources/skitarii/extension/dmClient'
import type { ChatRecord } from '../../shared/agents/chat'
import { DomainError } from '../../core/errors'
import { agentChatRig } from '../agentChat/__mocks__/agentChatRig'
import type { AgentChatLaunchSpec } from '../agentChat/agentChatLaunch'
import { startAgentProcess } from '../agentChat/agentProcess'
import { FORGE_FILE } from '../desktop/forgeManifest'
import { antigravityDesktop } from './__mocks__/antigravityDesktop'
import { EXIT_AFTER_MS, KILL_CHAT, KILL_GENERATION, KILL_TRIGGERS, SENDER, desktopControlRig, desktopKillRig, type KillRig } from './__mocks__/desktopControlRig'
import { HOOK_WATCH_MS, type DesktopControl } from './desktopControl'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.useRealTimers()
  while (cleanups.length) await cleanups.pop()!()
})

const codeOf = async (work: Promise<unknown>): Promise<string> => work.then(() => 'ok', (error: unknown) => error instanceof DomainError ? error.code : String(error))

/** Control active for an Antigravity chat over the kill rig, with fake timers; `order` starts empty. */
async function activeRig(): Promise<KillRig> {
  vi.useFakeTimers()
  const k = desktopKillRig({ host: 'antigravity' })
  expect(await k.control.set(SENDER, k.chat, true)).toEqual({ phase: 'active' })
  k.order.length = 0
  return k
}

describe('every end of an Antigravity owner', () => {
  for (const [reason, fire] of KILL_TRIGGERS) it(`${reason}: the helper is terminated with the border, before agy's tree; all is released after the exit`, async () => {
    const k = await activeRig()
    const [helper] = k.helpers
    fire(k)
    fire(k)
    // Synchronous: nothing is awaited between the decision and the three.
    expect(k.order).toEqual(['helper-terminate', 'overlay-close', 'force-stop'])
    expect(k.control.owner()).toMatchObject({ phase: 'ending' })
    await vi.advanceTimersByTimeAsync(EXIT_AFTER_MS)
    expect(helper!.state.ended).toBe(true)
    expect(k.order).toEqual(['helper-terminate', 'overlay-close', 'force-stop', 'exit'])
    expect([k.control.locked(), k.other.locked()]).toEqual([true, true])
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS - EXIT_AFTER_MS)
    expect(k.order.slice(4)).toEqual(['release', 'hook-stop'])
    expect([k.control.owner(), k.control.helper(), k.control.locked(), k.other.locked()]).toEqual([null, null, false, false])
    expect(k.ends()).toEqual([{ type: 'desktop_control', folder: k.chat.folder, chatId: k.chat.id, phase: 'off', reason, overlayClosedMs: 0, treeExitedMs: EXIT_AFTER_MS }])
    expect(k.helpers).toHaveLength(1)
  })

  it("helper-exited: the helper's own exit ends control and agy's tree", async () => {
    const k = await activeRig()
    k.helpers[0]!.exit()
    expect(k.order).toEqual(['helper-terminate', 'overlay-close', 'force-stop'])
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect(k.order.slice(3)).toEqual(['exit', 'release', 'hook-stop'])
    expect(k.ends()).toMatchObject([{ reason: 'helper-exited' }])
  })

  it("omp-exited: agy's own exit ends the helper", async () => {
    const k = await activeRig()
    k.exit()
    expect(k.order).toEqual(['exit', 'helper-terminate', 'overlay-close', 'force-stop'])
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect(k.helpers[0]!.state.ended).toBe(true)
    expect(k.ends()).toMatchObject([{ reason: 'omp-exited' }])
  })
})

describe('an Antigravity enable that does not finish', () => {
  for (const [reason, fire] of KILL_TRIGGERS) it(`${reason} while the helper starts: it is terminated and agy never launches`, async () => {
    vi.useFakeTimers()
    const k = desktopKillRig({ host: 'antigravity', holdHelper: true })
    const state = k.control.set(SENDER, k.chat, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(k.order).toEqual(['overlay-open', 'force-stop', 'helper-start'])
    fire(k)
    expect(k.order.slice(3)).toEqual(['helper-terminate', 'overlay-close', 'force-stop'])
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect(await state).toEqual({ phase: 'off', reason })
    expect(k.order).not.toContain('start')
    expect(k.helpers[0]!.state.ended).toBe(true)
  })

  it.each([
    ['the helper cannot be started', { helperThrows: true }, 0],
    ['agy does not launch', { launchFails: true }, 1]
  ])('ends launch-failed when %s, leaving no helper', async (_case, options, helpers) => {
    vi.useFakeTimers()
    const k = desktopKillRig({ host: 'antigravity', ...options })
    const state = k.control.set(SENDER, k.chat, true)
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect(await state).toEqual({ phase: 'off', reason: 'launch-failed' })
    expect(k.helpers.map(helper => helper.state.ended)).toEqual(Array(helpers).fill(true))
    expect(k.control.owner()).toBeNull()
  })
})

describe('a mouse button a drag left pressed', () => {
  it.each(['left', 'right'] as const)('is released (%s) by the Escape hook helper once the desktop helper is gone', async (button) => {
    const k = await activeRig()
    k.helpers[0]!.state.held = button
    k.kill({ reason: 'physical-esc', atMs: 0 })
    expect(k.order).toEqual(['helper-terminate', 'overlay-close', 'force-stop'])
    await vi.advanceTimersByTimeAsync(0)
    expect(k.order).toEqual(['helper-terminate', 'overlay-close', 'force-stop', `hook-release:${button}`])
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect(k.order.slice(4)).toEqual(['exit', 'release', 'hook-stop'])
    expect(k.helpers).toHaveLength(1)
  })

  it('is released by a new desktop helper, ended at once, when the hook helper is what died', async () => {
    const k = await activeRig()
    k.helpers[0]!.state.held = 'left'
    vi.mocked(k.hook.releaseButton).mockResolvedValueOnce(false)
    k.kill({ reason: 'hook-exited', atMs: 0 })
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    const spare = k.helpers[1]!
    expect(spare.helper.request).toHaveBeenCalledExactlyOnceWith('release', { button: 'left' })
    expect(spare.state.ended).toBe(true)
    expect(k.control.helper()).toBeNull()
    expect(k.order.at(-2)).toBe('release')
  })

  it('is logged, and control still ends, when nothing can release it', async () => {
    const k = await activeRig()
    k.helpers[0]!.state.held = 'left'
    vi.mocked(k.hook.releaseButton).mockRejectedValueOnce(new Error('no hook'))
    k.kill({ reason: 'hook-exited', atMs: 0 })
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect(k.logged).toEqual([expect.stringContaining('no hook')])
    expect(k.control.owner()).toBeNull()
  })

  it('sends nothing when no drag was under way', async () => {
    const k = await activeRig()
    k.kill({ reason: 'physical-esc', atMs: 0 })
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect(k.hook.releaseButton).not.toHaveBeenCalled()
    expect(k.helpers).toHaveLength(1)
  })
})

describe('a mouse button a drag left pressed, when the desktop helper exits late', () => {
  it('is released before the Escape hook helper stops, however late the desktop helper exits', async () => {
    const k = await activeRig()
    let exited: (held: 'left') => void = () => {}
    vi.mocked(k.helpers[0]!.helper.terminate).mockImplementationOnce(() => {
      k.order.push('helper-terminate')
      return new Promise(resolve => { exited = resolve })
    })
    k.kill({ reason: 'physical-esc', atMs: 0 })
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS * 2)
    expect(k.order).toEqual(['helper-terminate', 'overlay-close', 'force-stop', 'exit'])
    exited('left')
    await vi.advanceTimersByTimeAsync(0)
    expect(k.order.slice(4)).toEqual(['hook-release:left', 'release', 'hook-stop'])
  })
})

describe('the helper the computer tools reach', () => {
  it('is the Antigravity owner\'s while control is on, and never one for a Skitarii owner', async () => {
    const k = await activeRig()
    expect(k.control.helper()).toBe(k.helpers[0]!.helper)
    const omp = desktopKillRig()
    expect(await omp.control.set(SENDER, KILL_CHAT, true)).toEqual({ phase: 'active' })
    expect([omp.control.helper(), omp.helpers]).toEqual([null, []])
  })
})

/** A computer tool call as agy's permission request carries it (docs/reports/antigravity-desktop-backend.md, K4). */
const CLICK = { ToolName: 'computer_click', Arguments: { x: 1, y: 2 } }
/** The computer server's name of each launch with control so far, as the session manager was given it. */
const serversOf = (k: KillRig): string[] => k.sessions.start.mock.calls.flatMap(([, options]) => options?.computer !== undefined && 'serverName' in options.computer ? [options.computer.serverName] : [])
/** The click on the current launch's computer server. */
const click = (k: KillRig) => ({ ServerName: serversOf(k).at(-1), ...CLICK })
const asked = (k: KillRig, rawInput: unknown) => ({ folder: k.chat.folder, chatId: k.chat.id, generation: KILL_GENERATION, rawInput })

describe('agy asking permission for a computer tool: what desktop control allows', () => {
  it.each([
    ['computer_screenshot', {}], ['computer_screenshot', { area: 'desktop' }], ['computer_tree', {}], ['computer_click', { x: 1, y: 2, button: 'right', count: 2 }],
    ['computer_type', { text: 'hello' }], ['computer_key', { keys: 'ctrl+s' }], ['computer_scroll', { x: 1, y: 2, dy: 3 }],
    ['computer_drag', { fromX: 1, fromY: 2, toX: 3, toY: 4 }]
  ])('allows %s %j to the active owner', async (ToolName, Arguments) => {
    const k = await activeRig()
    expect(k.control.allowsTool(asked(k, { ...click(k), ToolName, Arguments }))).toBe(true)
  })

  it.each<[string, (name: string) => unknown]>([
    ['another server', () => ({ ...CLICK, ServerName: 'other' })],
    ['a server that took the chat bridge\'s name', () => ({ ...CLICK, ServerName: 'darkmechanicus' })],
    ['the right prefix with other digits', () => ({ ...CLICK, ServerName: `dm_computer_${'0'.repeat(32)}` })],
    ['the name with more after it', name => ({ ...CLICK, ServerName: `${name}_466683aa` })],
    ['the name in another case', name => ({ ...CLICK, ServerName: name.toUpperCase() })],
    ['a tool name in another case', name => ({ ...CLICK, ServerName: name, ToolName: 'Computer_Click' })],
    ['an eighth computer tool', name => ({ ...CLICK, ServerName: name, ToolName: 'computer_clipboard' })],
    ['a chat bridge tool', name => ({ ServerName: name, ToolName: 'dm_call', Arguments: { command: 'get_capabilities' } })],
    ['arguments out of range', name => ({ ...CLICK, ServerName: name, Arguments: { x: -1, y: 2 } })],
    ['arguments the tool does not take', name => ({ ...CLICK, ServerName: name, Arguments: { x: 1, y: 2, window: 7 } })],
    ['arguments as text', name => ({ ...CLICK, ServerName: name, Arguments: '{"x":1,"y":2}' })],
    ['no arguments', name => ({ ServerName: name, ToolName: 'computer_click' })],
    ['no server', () => CLICK],
    ['a field the call never has', name => ({ ...CLICK, ServerName: name, command: 'rm -rf /' })],
    ['a shell command', () => ({ command: 'computer_click' })],
    ['a list', name => [{ ...CLICK, ServerName: name }]], ['nothing', () => undefined]
  ])('leaves %s to the person', async (_case, rawInput) => {
    const k = await activeRig()
    expect(k.control.allowsTool(asked(k, rawInput(serversOf(k)[0]!)))).toBe(false)
  })

  it('names the computer server anew for every launch with control, and leaves the earlier name to the person', async () => {
    const k = await activeRig()
    const off = k.control.set(SENDER, k.chat, false)
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    await off
    expect(await k.control.set(SENDER, k.chat, true)).toEqual({ phase: 'active' })
    const [first, second] = serversOf(k)
    expect([first, second]).toEqual([expect.stringMatching(/^dm_computer_[0-9a-f]{32}$/), expect.stringMatching(/^dm_computer_[0-9a-f]{32}$/)])
    expect(second).not.toBe(first)
    expect([first, second].map(ServerName => k.control.allowsTool(asked(k, { ...CLICK, ServerName })))).toEqual([false, true])
    expect(JSON.stringify([k.control.owner(), k.chat, k.pushes, k.logged])).not.toContain('dm_computer_')
  })
})

describe('agy asking permission for a computer tool: when desktop control allows it', () => {
  it('leaves it to the person for another chat, folder or launch of the chat', async () => {
    const k = await activeRig()
    expect(k.control.allowsTool(asked(k, click(k)))).toBe(true)
    for (const other of [{ chatId: 'chat_b' }, { folder: 'C:\\elsewhere' }, { folder: null }, { generation: 'generation-0' }, { generation: undefined }]) {
      expect(k.control.allowsTool({ ...asked(k, click(k)), ...other })).toBe(false)
    }
  })

  it('leaves it to the person while control starts, while it ends and after it', async () => {
    vi.useFakeTimers()
    const k = desktopKillRig({ host: 'antigravity', holdHelper: true })
    const state = k.control.set(SENDER, k.chat, true)
    await vi.advanceTimersByTimeAsync(0)
    expect([k.control.phaseOf(k.chat.id), k.control.allowsTool(asked(k, click(k)))]).toEqual(['starting', false])
    k.helpers[0]!.readied()
    expect(await state).toEqual({ phase: 'active' })
    expect(k.control.allowsTool(asked(k, click(k)))).toBe(true)
    k.kill({ reason: 'physical-esc', atMs: 0 })
    expect([k.control.phaseOf(k.chat.id), k.control.allowsTool(asked(k, click(k)))]).toEqual(['ending', false])
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect([k.control.phaseOf(k.chat.id), k.control.allowsTool(asked(k, click(k)))]).toEqual(['off', false])
  })

  it('leaves it to the person for a Skitarii owner', async () => {
    const k = desktopKillRig()
    await k.control.set(SENDER, k.chat, true)
    expect(k.control.allowsTool(asked(k, click(k)))).toBe(false)
  })
})

/** Real child processes report over stdout and exit, which a fake clock cannot advance: poll the condition, bounded. */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the condition.')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

/** One instance over the real GUI session manager and the fake agy, whose launches note whether a helper was ready. */
function instance(options: Parameters<typeof desktopControlRig>[2] = {}) {
  let control: DesktopControl<typeof SENDER> | undefined
  const spawns: Array<{ overlay: string[]; helpers: number; descriptor: Record<string, unknown>; servers: unknown[] }> = []
  const r = agentChatRig('antigravity', {
    holdsDesktopControl: id => control?.holds(id) ?? false,
    endDesktopControl: (reason, selects) => control?.endDesktopControl(reason, selects) ?? Promise.resolve(),
    startProcess: spec => {
      const path = spec.env?.[DM_CLIENT_DESCRIPTOR_ENV]
      spawns.push({ overlay: [...desktop.overlay.calls], helpers: desktop.helpers.length, descriptor: path === undefined ? {} : JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>,
        servers: (spec as AgentChatLaunchSpec).acpSession!.mcpServers.map(server => server.name) })
      return startAgentProcess(spec, undefined, false)
    }
  })
  const desktop = desktopControlRig(r, r.sessions, options)
  control = desktop.control
  cleanups.push(async () => {
    await desktop.dispose()
    await r.cleanup()
  })
  return { r, spawns, ...desktop }
}

/** An Antigravity chat that has started once and is idle on its stored session. */
async function idleChat(r: ReturnType<typeof instance>['r']): Promise<ChatRecord> {
  const chat = r.newChat()
  await r.sessions.start(chat)
  await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.store.getChat(chat)!.sessionId !== null)
  return r.store.getChat(chat)!
}

describe('enabling desktop control for an Antigravity chat', () => {
  it('shows the border, readies the helper, then relaunches the same session with the computer tools; a second chat is refused', async () => {
    const a = instance({ holdHelper: true })
    const chat = await idleChat(a.r)
    const before = a.r.sessions.pidOf(chat.id)
    const enabling = a.control.set(SENDER, chat, true)
    await eventually(() => a.helpers.length === 1)
    expect([a.overlay.calls, a.overlay.hosts, a.hooks.length]).toEqual([['open'], ['antigravity'], 1])
    // Another start meanwhile (the person opens the chat) joins this launch: none runs without control.
    const opened = a.r.sessions.start(chat)
    a.helpers[0]!.readied()

    expect(await enabling).toEqual({ phase: 'active' })
    await opened
    expect(a.dialogs.map(dialog => dialog.id)).toEqual([chat.id])
    expect(a.spawns).toHaveLength(2)
    expect(a.spawns[0]!.descriptor).not.toHaveProperty('computer')
    expect(a.spawns[1]).toMatchObject({ overlay: ['open'], helpers: 1, descriptor: { chatId: chat.id, computer: true } })
    expect(a.spawns.map(spawn => spawn.servers)).toEqual([['darkmechanicus'], ['darkmechanicus', expect.stringMatching(/^dm_computer_[0-9a-f]{32}$/)]])
    expect(a.r.store.getChat(chat)!.sessionId).toBe(chat.sessionId)
    expect(a.r.sessions.pidOf(chat.id)).not.toBe(before)
    expect(a.control.owner()).toMatchObject({ folder: chat.folder, chatId: chat.id, phase: 'active', pid: a.r.sessions.pidOf(chat.id) })
    expect(JSON.stringify(a.r.store.getChat(chat))).not.toMatch(/computer|desktop/i)

    const other = a.r.newChat()
    expect(await codeOf(a.control.set(SENDER, other, true))).toBe('conflict')
    expect([a.dialogs.length, a.helpers.length]).toEqual([1, 1])
  })

  it('Stop ends the helper and agy; the next start has no computer tools and no owner', async () => {
    const a = instance()
    const chat = await idleChat(a.r)
    await a.control.set(SENDER, chat, true)
    expect(await a.control.set(SENDER, chat, false)).toEqual({ phase: 'off', reason: 'stop' })
    expect([a.helpers[0]!.state.ended, a.r.sessions.isRunning(chat.id), a.overlay.calls]).toEqual([true, false, ['open', 'close']])
    await a.r.sessions.start(chat)
    expect(a.spawns).toHaveLength(3)
    expect(a.spawns[2]!.descriptor).toMatchObject({ chatId: chat.id })
    expect(a.spawns[2]!.descriptor).not.toHaveProperty('computer')
    expect(a.spawns[2]!.servers).toEqual(['darkmechanicus'])
    expect([a.control.phaseOf(chat.id), a.helpers.length]).toEqual(['off', 1])
  })

  it('ends helper-exited when the helper dies as it starts, and agy is not launched', async () => {
    const a = instance({ holdHelper: true })
    const chat = await idleChat(a.r)
    const enabling = a.control.set(SENDER, chat, true)
    await eventually(() => a.helpers.length === 1)
    a.helpers[0]!.exit()
    expect(await enabling).toEqual({ phase: 'off', reason: 'helper-exited' })
    expect(a.spawns).toHaveLength(1)
    expect(a.control.owner()).toBeNull()
  })
})

describe('Antigravity chats that cannot hold desktop control', () => {
  type Rig = ReturnType<typeof instance>['r']
  const create = (r: Rig, fields: Partial<Parameters<Rig['store']['createChat']>[0]>) =>
    r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'gui', ...fields })
  for (const [label, chatOf, code] of [
    ['a terminal-surface chat', r => create(r, { surface: 'terminal' }), 'unsupported_agent'],
    ['a summoned chat', r => create(r, { parentChatId: r.newChat().id }), 'unsupported'],
    ['a cult member', r => create(r, { cultRunId: 'cult-1', cultRole: 'magos' }), 'unsupported'],
    ['a project-less chat, whose agent has no computer tools', r => create(r, { folder: null }), 'unsupported'],
    ['a Forge World chat, whose agent has no computer tools', r => { writeFileSync(join(r.repo, FORGE_FILE), '{}'); return create(r, {}) }, 'unsupported']
  ] as Array<[string, (r: Rig) => ChatRecord, string]>) it(`refuses ${label} with no dialog, no helper and no owner`, async () => {
    const a = instance()
    expect(await codeOf(a.control.set(SENDER, chatOf(a.r), true))).toBe(code)
    expect([a.dialogs, a.hooks, a.helpers, a.spawns, a.control.owner()]).toEqual([[], [], [], [], null])
  })

  it('refuses it off Windows', async () => {
    const a = instance({ platform: 'darwin' })
    expect(await codeOf(a.control.set(SENDER, a.r.newChat(), true))).toBe('unsupported')
    expect(a.dialogs).toEqual([])
  })

  it('still takes a summoned Skitarii chat, as before', async () => {
    const k = desktopKillRig({ chat: { parentChatId: 'chat_parent' } })
    expect(await k.control.set(SENDER, k.chat, true)).toEqual({ phase: 'active' })
  })
})

const FIXTURE_TITLE = 'DM desktop fixture'
/** What the helper answers: the fixture in front, its button at 100,50 of a desktop shown at full size. */
const WINDOW = { title: FIXTURE_TITLE, process: 'electron' }
const ANSWERS: Record<string, unknown> = {
  screenshot: { png: readFileSync(join(import.meta.dirname, '..', 'agentChat', '__fixtures__', 'images', 'swatch.png')).toString('base64'), width: 560, height: 340, screen: { x: 200, y: 100, width: 560, height: 340 }, window: WINDOW },
  tree: { elements: [{ name: 'Probe button', type: 'Button', x: 300, y: 150, width: 40, height: 20 }], truncated: false, window: WINDOW }
}
const reply = (d: Awaited<ReturnType<typeof antigravityDesktop>>) => d.r.store.readTranscript(d.chat)!.items.flatMap(item => item.kind === 'assistant_text' ? [item.text] : []).at(-1)
const turn = async (d: Awaited<ReturnType<typeof antigravityDesktop>>, text = '[computer]') => {
  const before = reply(d)
  await d.r.sessions.send(d.chat, { text })
  await eventually(() => d.r.sessions.snapshot(d.chat).status === 'idle' && reply(d) !== undefined && reply(d) !== before)
}

describe('the computer tools of an Antigravity chat, from agy to the desktop helper', () => {
  it('are not there without control; with it agy drives the window, asks for each call and the person is asked for none', async () => {
    const d = await antigravityDesktop()
    cleanups.push(d.dispose)
    await turn(d)
    expect(reply(d)).toBe(`Computer turn on "${FIXTURE_TITLE}": this session has no computer tools. Input sent: none.`)

    expect(await d.control.set(SENDER, d.chat, true)).toEqual({ phase: 'active' })
    const requested: string[] = [], { helper } = d.helpers[0]!
    vi.mocked(helper.request).mockImplementation((async (cmd: string, args: unknown) => {
      requested.push(`${cmd} ${JSON.stringify(args)}`)
      return ANSWERS[cmd] ?? { window: WINDOW }
    }) as unknown as typeof helper.request)
    await turn(d)
    expect(reply(d)).toBe(`Computer turn on "${FIXTURE_TITLE}": the fixture was in front before every input. Input sent: click, text hello, Escape.`)
    expect(requested.slice(2)).toEqual(['click {"x":320,"y":160,"button":"left","count":1}', 'type {"text":"hello"}', 'key {"codes":[27]}'])
    const items = d.r.store.readTranscript(d.chat)!.items
    expect(items.flatMap(item => item.kind === 'tool_call' ? [[item.name, item.status]] : [])).toEqual(
      ['computer_screenshot', 'computer_tree', 'computer_click', 'computer_type', 'computer_key'].map(name => [name, 'completed']))
    expect(items.flatMap(item => item.kind === 'approval_decision' ? [[item.decision, item.decidedBy]] : [])).toEqual(Array(5).fill(['allow_once', 'desktop_control']))
    expect(items.find(item => item.kind === 'tool_call')).toMatchObject({ images: [expect.objectContaining({ mime: 'image/png' })] })
    expect(d.r.pushes.filter(event => event.type === 'pending' && event.prompt !== null)).toEqual([])
    // agy numbers its requests as strings; each answer carries its own id back.
    expect(d.answers()).toEqual(['1', '2', '3', '4', '5'].map(id => ({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId: 'allow' } } })))
  })

  it('come from the launch\'s own server while agy runs a global bridge, and the name of an earlier launch is a failed call nobody is asked about', async () => {
    const d = await antigravityDesktop({ nativeBridge: { registered: async () => true } })
    cleanups.push(d.dispose)
    d.registerGlobalBridge()
    expect(await d.control.set(SENDER, d.chat, true)).toEqual({ phase: 'active' })
    await d.control.set(SENDER, d.chat, false)
    expect(await d.control.set(SENDER, d.chat, true)).toEqual({ phase: 'active' })
    vi.mocked(d.helpers[1]!.helper.request).mockImplementation((async (cmd: string) => ANSWERS[cmd] ?? { window: WINDOW }) as unknown as typeof d.helpers[1]['helper']['request'])
    const [[first], [second]] = d.servers() as [[string], [string]]
    expect(d.servers()).toEqual([[expect.stringMatching(/^dm_computer_/)], [expect.stringMatching(/^dm_computer_/)]])

    await turn(d, `[computer server=${first}]`)
    const items = () => d.r.store.readTranscript(d.chat)!.items.filter(item => item.kind !== 'user_message' && item.kind !== 'assistant_text')
    expect(items()).toMatchObject([{ kind: 'tool_call', status: 'failed', input: { ServerName: first, ToolName: 'computer_screenshot' } }])
    expect([d.answers(), d.r.pushes.filter(event => event.type === 'pending' && event.prompt !== null)]).toEqual([[], []])

    await turn(d, `[computer server=${second}]`)
    expect(items().slice(1)).toMatchObject([{ kind: 'tool_call', name: 'computer_screenshot', status: 'completed' }, { kind: 'approval_request' }, { kind: 'approval_decision', decidedBy: 'desktop_control' }])
    // The live name stays between main and agy.
    expect(JSON.stringify([items(), reply(d), d.r.pushes.filter(event => event.type !== 'item' || event.item.kind !== 'user_message')])).not.toContain(second)
  })
})
