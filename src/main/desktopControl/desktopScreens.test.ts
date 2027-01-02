/**
 * The desktop-control screenshots (DM-1166, dc-screens): the owner's `computer` folder (its launch TEMP) is watched and
 * each `omp-computer-*.png` becomes a tool image of the running `eval` item; the folder is gone after every kill reason;
 * and the startup sweep removes every chat's leftover folder. The ingest runs over the real GUI session manager and
 * the fake OMP computer persona (DM-1167), whose `[computer]` turn writes `omp-computer-1.png` into its TEMP during
 * the recorded `eval` call. The persona's desktop input is off (FAKE_AGENT_NO_DRIVE): these tests are about the
 * screenshot, and the turn must not also wait for the PowerShell process that drives the fixture.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem, ChatRecord } from '../../shared/agents/chat'
import { pngBytes } from '../../test/images'
import { agentChatRig } from '../agentChat/__mocks__/agentChatRig'
import { folderStoreId } from '../agentChat/folderStoreId'
import { EXIT_AFTER_MS, KILL_CHAT, SENDER, desktopControlRig, desktopKillRig } from './__mocks__/desktopControlRig'
import { HOOK_WATCH_MS, type DesktopControl, type DesktopControlEndReason } from './desktopControl'
import { computerFolder, sweepComputerFolders } from './desktopScreens'

const SWATCH = readFileSync(fileURLToPath(new URL('../agentChat/__fixtures__/images/swatch.png', import.meta.url)))
const SCREEN = /^omp-computer-.*\.png$/i

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.useRealTimers()
  while (cleanups.length) await cleanups.pop()!()
})

/** Real child processes report over stdout and exit, which a fake clock cannot advance: poll the condition, bounded. */
async function eventually(check: () => boolean, state?: () => string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for the condition.${state ? ` ${state()}` : ''}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => { rmSync(root, { recursive: true, force: true }) })
  return root
}

/** Every file under `dir`, recursively, as its contents. */
function contentsUnder(dir: string): string {
  if (!existsSync(dir)) return ''
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => readFileSync(join(entry.parentPath, entry.name), 'latin1')).join('\n')
}

/** One instance: the real GUI session manager over the fake OMP and its desktop control. */
function controlled() {
  let control: DesktopControl<typeof SENDER> | undefined
  const r = agentChatRig('omp', {
    holdsDesktopControl: id => control?.holds(id) ?? false,
    endDesktopControl: (reason, selects) => control?.endDesktopControl(reason, selects) ?? Promise.resolve()
  })
  const desktop = desktopControlRig(r, r.sessions)
  control = desktop.control
  cleanups.push(async () => {
    await desktop.dispose()
    await r.cleanup()
  })
  return { r, control: desktop.control }
}

type ToolCall = Extract<ChatItem, { kind: 'tool_call' }>

/** An OMP chat holding desktop control after its `[computer]` turn: the turn's `eval` item has its first image. */
async function afterComputerTurn() {
  const { r, control } = controlled()
  // POSIX tmpdir() prefers an inherited TMPDIR over the Windows launcher's per-chat TMP and TEMP.
  if (process.platform !== 'win32') delete r.env['TMPDIR']
  r.env['FAKE_AGENT_NO_DRIVE'] = '1'
  const chat = r.newChat('hello')
  await r.sessions.start(chat)
  await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.store.getChat(chat)!.sessionId !== null)
  expect(await control.set(SENDER, chat, true)).toEqual({ phase: 'active' })
  const since = Date.now()
  await r.sessions.send(chat, { text: `[computer title="dm-screens ${randomUUID()}"]` })
  const evalItem = (): ToolCall | undefined => r.store.readTranscript(chat)!.items.find((item): item is ToolCall => item.kind === 'tool_call' && item.name === 'eval')
  // A failure names which half is missing: the turn's end, or the screenshot.
  await eventually(
    () => r.sessions.snapshot(chat).status === 'idle' && (evalItem()?.images?.length ?? 0) > 0,
    () => `status ${r.sessions.snapshot(chat).status}, eval images ${evalItem()?.images?.length ?? 0}, in TEMP: ${readdirSync(computerFolder(r.userData, chat.id)).join()}`
  )
  expect(JSON.stringify(r.store.readTranscript(chat)!.items)).toContain('desktop input is off')
  return { r, control, chat, since, evalItem, folder: computerFolder(r.userData, chat.id) }
}

describe('screenshots inline while a chat owns desktop control (c1)', () => {
  it('a PNG written during the eval turn becomes that item\'s tool image by id; non-images, oversize files and other names are dropped; 8 at most', async () => {
    const { r, control, chat, since, evalItem, folder } = await afterComputerTurn()
    expect(readdirSync(folder)).toEqual(['omp-computer-1.png'])
    const [image] = evalItem()!.images!
    expect(evalItem()!.images).toHaveLength(1)
    expect(image).toEqual({ id: expect.stringMatching(/^ci_/), mime: 'image/png', width: expect.any(Number), height: expect.any(Number), bytes: SWATCH.byteLength })
    const ref = { folder: chat.folder, chatId: chat.id }
    expect(Buffer.from((await r.chatImages.read(ref, image.id))!.bytes)).toEqual(SWATCH)
    // The transcript and every push name the image by id only, never its bytes.
    expect(contentsUnder(join(r.userData, 'agents', 'chats'))).not.toContain(SWATCH.toString('base64'))
    expect(JSON.stringify(r.pushes)).not.toContain(SWATCH.toString('base64'))
    expect(r.pushes.some(event => event.type === 'item' && event.item.kind === 'tool_call' && event.item.images?.[0]?.id === image.id)).toBe(true)

    // The intake drops a non-image and an oversize file; files without OMP's screenshot name are never read.
    writeFileSync(join(folder, 'omp-computer-2.png'), 'not an image')
    writeFileSync(join(folder, 'omp-computer-3.png'), Buffer.concat([SWATCH, Buffer.alloc(10 * 1024 * 1024)]))
    writeFileSync(join(folder, 'notes.txt'), 'notes')
    writeFileSync(join(folder, 'screen.png'), pngBytes(4, 4, 1))
    await eventually(() => (evalItem()?.resultSummary ?? '').includes('image not shown (invalid)'))
    const imageDir = join(r.userData, 'agents', 'chat-images', folderStoreId(chat.folder!), chat.id)
    expect(readdirSync(imageDir)).toEqual([`${image.id}.png`])

    // Capped like every tool image: 8 per item. Each screenshot upserts the item once, so the ninth's upsert is the
    // second showing 8 images: it was refused by the cap, not still pending.
    const showingEight = () => r.pushes.filter(event => event.type === 'item' && event.item.kind === 'tool_call' && event.item.images?.length === 8).length
    for (let index = 10; index < 19; index++) writeFileSync(join(folder, `omp-computer-${index}.png`), pngBytes(4, 4, index))
    await eventually(() => showingEight() >= 2)
    expect(evalItem()!.images).toHaveLength(8)
    expect(readdirSync(imageDir)).toHaveLength(8)

    expect(await control.set(SENDER, chat, false)).toEqual({ phase: 'off', reason: 'stop' })
    expect(existsSync(folder)).toBe(false)
    // OMP's TEMP was the chat's folder (dc-live-facts fact 1): the real %TEMP% got no screenshot of this session.
    expect(readdirSync(tmpdir()).filter(name => SCREEN.test(name) && statSync(join(tmpdir(), name)).mtimeMs >= since)).toEqual([])
    // The kept tool images stay with the chat.
    expect(readdirSync(imageDir)).toHaveLength(8)
  })

  it('a screenshot with no live process or no eval item is not kept', async () => {
    const { r } = controlled()
    const chat = r.newChat('hello')
    expect(r.sessions.addComputerScreen(chat.id, SWATCH)).toBe(false)
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(r.sessions.addComputerScreen(chat.id, SWATCH)).toBe(false)
    expect(existsSync(join(r.userData, 'agents', 'chat-images'))).toBe(false)
  })
})

/** Two screenshots in the controlling chat's folder, as OMP leaves them. */
function seedScreens(userData: string): string {
  const folder = computerFolder(userData, KILL_CHAT.id)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'omp-computer-1.png'), pngBytes(4, 4, 1))
  writeFileSync(join(folder, 'omp-computer-2.png'), pngBytes(4, 4, 2))
  return folder
}

type KillRig = ReturnType<typeof desktopKillRig>

/** Each reason's trigger while control is active. */
const TRIGGERS: Array<[DesktopControlEndReason, (k: KillRig) => void]> = [
  ['physical-esc', k => k.kill({ reason: 'physical-esc', atMs: 0 })],
  ['heartbeat-lost', k => k.kill({ reason: 'heartbeat-lost', atMs: 0 })],
  ['ping-lost', k => k.kill({ reason: 'ping-lost', atMs: 0 })],
  ['hook-exited', k => k.kill({ reason: 'hook-exited', atMs: 0 })],
  ['overlay-lost', k => k.lose()],
  ['stop', k => { void k.control.set(SENDER, KILL_CHAT, false) }],
  ['chat-stop', k => { void k.control.endDesktopControl('chat-stop', chat => chat.id === KILL_CHAT.id) }],
  ['chat-delete', k => { void k.control.endDesktopControl('chat-delete', chat => chat.id === KILL_CHAT.id) }],
  ['untrack', k => { void k.control.endDesktopControl('untrack', (chat: ChatRecord) => chat.folder === KILL_CHAT.folder) }],
  ['agent-removed', k => { void k.control.endDesktopControl('agent-removed', chat => chat.agent === KILL_CHAT.agent) }],
  ['quit', k => { void k.control.dispose() }],
  ['omp-exited', k => k.exit()]
]

describe('no screenshot outlives control (c2)', () => {
  for (const [reason, fire] of TRIGGERS) it(`${reason}: the folder and its PNGs are deleted once the process has exited`, async () => {
    vi.useFakeTimers()
    const userData = tempRoot('dm-screens-kill-')
    const k = desktopKillRig({ userData })
    expect(await k.control.set(SENDER, KILL_CHAT, true)).toEqual({ phase: 'active' })
    const folder = seedScreens(userData)
    fire(k)
    if (reason !== 'omp-exited') {
      await vi.advanceTimersByTimeAsync(EXIT_AFTER_MS - 1)
      // The process may still write: nothing is deleted before it has exited.
      expect(readdirSync(folder)).toHaveLength(2)
    }
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS)
    expect(k.ends()).toEqual([expect.objectContaining({ phase: 'off', reason })])
    expect(existsSync(folder)).toBe(false)
  })

  for (const [reason, options] of [
    ['status-unconfirmed', { unconfirmed: true }],
    ['launch-failed', { launchFails: true }],
    ['hook-exited', { early: { reason: 'hook-exited', atMs: 0 } }]
  ] as const) it(`${reason} during the enable: the folder is deleted`, async () => {
    vi.useFakeTimers()
    const userData = tempRoot('dm-screens-enable-')
    const folder = seedScreens(userData)
    const k = desktopKillRig({ userData, ...options })
    const state = k.control.set(SENDER, KILL_CHAT, true)
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS + EXIT_AFTER_MS)
    expect(await state).toEqual({ phase: 'off', reason })
    expect(existsSync(folder)).toBe(false)
  })

  it('a junctioned computer folder: only the link is removed at the end, never its target\'s files', async () => {
    vi.useFakeTimers()
    const userData = tempRoot('dm-screens-link-end-')
    const outside = seedOutside()
    const folder = computerFolder(userData, KILL_CHAT.id)
    mkdirSync(join(folder, '..'), { recursive: true })
    symlinkSync(outside, folder, 'junction')
    const k = desktopKillRig({ userData })
    expect(await k.control.set(SENDER, KILL_CHAT, true)).toEqual({ phase: 'active' })
    void k.control.set(SENDER, KILL_CHAT, false)
    await vi.advanceTimersByTimeAsync(HOOK_WATCH_MS + EXIT_AFTER_MS)
    expect(k.ends()).toEqual([expect.objectContaining({ phase: 'off', reason: 'stop' })])
    expect(existsSync(folder)).toBe(false)
    expect(readdirSync(outside).sort()).toEqual(['computer', 'keep.txt'])
    expect(readFileSync(join(outside, 'computer', 'keep.txt'), 'utf8')).toBe('keep')
  })
})

describe('the startup sweep (c3)', () => {
  it('removes every chat\'s computer folder left by a crash and leaves the chats\' other files', () => {
    const userData = tempRoot('dm-screens-sweep-')
    const omp = join(userData, 'agents', 'omp')
    for (const chatId of ['chat_a', 'chat_b']) {
      mkdirSync(join(omp, chatId, 'computer', 'nested'), { recursive: true })
      writeFileSync(join(omp, chatId, 'computer', 'omp-computer-1.png'), pngBytes(4, 4, 1))
      writeFileSync(join(omp, chatId, 'computer', 'nested', 'omp-computer-2.png'), pngBytes(4, 4, 2))
      mkdirSync(join(omp, chatId, 'sessions'))
      writeFileSync(join(omp, chatId, 'config.yml'), 'computer:\n  enabled: true\n')
      writeFileSync(join(omp, chatId, 'sessions', 'session.jsonl'), '{}\n')
    }
    mkdirSync(join(omp, 'chat_c'))
    writeFileSync(join(omp, 'chat_c', 'config.yml'), '')
    mkdirSync(join(userData, 'agents', 'chats'))
    writeFileSync(join(userData, 'agents', 'chats', 'computer'), 'not a chat folder')

    sweepComputerFolders(userData)

    for (const chatId of ['chat_a', 'chat_b']) {
      expect(existsSync(join(omp, chatId, 'computer'))).toBe(false)
      expect(readdirSync(join(omp, chatId)).sort()).toEqual(['config.yml', 'sessions'])
      expect(readFileSync(join(omp, chatId, 'sessions', 'session.jsonl'), 'utf8')).toBe('{}\n')
    }
    expect(readdirSync(join(omp, 'chat_c'))).toEqual(['config.yml'])
    expect(readFileSync(join(userData, 'agents', 'chats', 'computer'), 'utf8')).toBe('not a chat folder')
  })

  it('does nothing for a profile with no OMP chats', () => {
    const userData = tempRoot('dm-screens-empty-')
    expect(() => sweepComputerFolders(userData)).not.toThrow()
    expect(readdirSync(userData)).toEqual([])
  })
})

describe('the startup sweep never follows a link (c3)', () => {
  it('never follows a junctioned chat folder or a junctioned computer folder: both targets survive', () => {
    const userData = tempRoot('dm-screens-link-sweep-')
    const omp = join(userData, 'agents', 'omp')
    mkdirSync(join(omp, 'chat_b'), { recursive: true })
    const chatTarget = seedOutside()
    const computerTarget = seedOutside()
    symlinkSync(chatTarget, join(omp, 'chat_a'), 'junction')
    symlinkSync(computerTarget, join(omp, 'chat_b', 'computer'), 'junction')

    sweepComputerFolders(userData)

    for (const target of [chatTarget, computerTarget]) {
      expect(readdirSync(target).sort()).toEqual(['computer', 'keep.txt'])
      expect(readFileSync(join(target, 'computer', 'keep.txt'), 'utf8')).toBe('keep')
    }
    expect(existsSync(join(omp, 'chat_a'))).toBe(true)
    expect(existsSync(join(omp, 'chat_b', 'computer'))).toBe(false)
  })

  it('touches only entries named like a chat id', () => {
    const userData = tempRoot('dm-screens-names-')
    const odd = join(userData, 'agents', 'omp', 'not.a chat', 'computer')
    mkdirSync(odd, { recursive: true })
    writeFileSync(join(odd, 'omp-computer-1.png'), pngBytes(4, 4, 1))
    sweepComputerFolders(userData)
    expect(readdirSync(odd)).toEqual(['omp-computer-1.png'])
  })
})

/** A folder outside the profile holding a `computer` folder and a file, as a link target that must never be emptied. */
function seedOutside(): string {
  const outside = tempRoot('dm-screens-outside-')
  mkdirSync(join(outside, 'computer'))
  writeFileSync(join(outside, 'computer', 'keep.txt'), 'keep')
  writeFileSync(join(outside, 'keep.txt'), 'keep')
  return outside
}
