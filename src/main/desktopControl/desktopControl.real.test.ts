/**
 * Desktop control for an Antigravity owner on a Windows host (DM-1249): the real Escape hook and mutex, the real desktop
 * helper and the real control pipe and chat bridge, driven by the fake `agy acp` in its real job. Input goes only to the
 * fixture window (`scripts/desktop-fixture.electron.cjs`). No test can press a physical key, so the press is the line the
 * hook prints for one, added to the real hook helper's own output. The border is `overlayWindows.test.ts`'s.
 */
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { goneWithin } from '../../test/goneWithin'
import { removeScratch } from '../../test/removeScratch'
import { startAgentProcess } from '../agentChat/agentProcess'
import { antigravityDesktop } from './__mocks__/antigravityDesktop'
import { SENDER } from './__mocks__/desktopControlRig'
import { startDesktopHelper, type DesktopHelper, type HeldButton } from './desktopHelper'
import { startEscHook, type EscHook, type EscHookLine } from './escHook'
import { createMachineOwner } from './machineOwner'

const WINDOWS = process.platform === 'win32'
const TITLE = 'DM-1249 fixture'
/** D §6.2: the controlling tree has ended this long after the kill decision. */
const TREE_BOUND_MS = 150
const PHYSICAL_ESC: EscHookLine = { type: 'key', vk: 27, down: true, injected: false, lowerIl: false, own: false, kind: 0 }

interface FixtureState {
  ready: boolean
  clicks: number
  text: string
  keys: { key: string; trusted: boolean }[]
  mouse: { type: 'down' | 'up'; button: number }[]
  buttonPhysical: { x: number; y: number }
}

let scratch: string
let fixture: ChildProcess
let state: FixtureState
const watchers = new Set<() => void>()

/** The fixture's state once `test` holds; it prints each change as it happens. */
function seen(test: (state: FixtureState) => boolean): Promise<FixtureState> {
  return new Promise((done) => {
    const check = (): void => {
      if (state === undefined || !test(state)) return
      watchers.delete(check)
      done(state)
    }
    watchers.add(check)
    check()
  })
}

/** Starts the real hook helper; `press` adds a physical Escape's line to what it prints. */
function pressableHook(onKill: Parameters<typeof startEscHook>[0]['onKill']): { started: Promise<EscHook>; press(): void } {
  const printed = new PassThrough()
  const started = startEscHook({
    onKill,
    spawnHelper: (file, args) => {
      const child = spawn(file, args, { stdio: 'pipe', windowsHide: true })
      child.stdout.on('data', (chunk: Buffer) => { printed.write(chunk) })
      return new Proxy(child, {
        get: (target, name) => {
          if (name === 'stdout') return printed
          const value: unknown = Reflect.get(target, name, target)
          return typeof value === 'function' ? value.bind(target) : value
        }
      }) as ChildProcessWithoutNullStreams
    }
  })
  return { started, press: () => { printed.write(`${JSON.stringify(PHYSICAL_ESC)}\n`) } }
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

/** An Antigravity chat with desktop control on, over real helpers. */
async function controlling() {
  const helpers: DesktopHelper[] = [], hooks: EscHook[] = []
  let press: () => void = () => {}
  const machine = createMachineOwner({
    userData: scratch, ownerDir: join(scratch, 'owner'),
    startHook: async (onKill) => {
      const hook = pressableHook(onKill)
      press = hook.press
      hooks.push(await hook.started)
      return hooks.at(-1)!
    }
  })
  await machine.firstReport()
  const d = await antigravityDesktop({
    machine, startProcess: (spec) => startAgentProcess(spec),
    startHelper: () => { const helper = startDesktopHelper(); helpers.push(helper); return helper }
  })
  cleanups.push(d.dispose)
  expect(await d.control.set(SENDER, d.chat, true)).toEqual({ phase: 'active' })
  return { ...d, helpers, hooks, press: () => press(), agy: d.control.owner()!.pid! }
}

type Ended = { reason?: string; treeExitedMs?: number }
const ended = (d: Awaited<ReturnType<typeof controlling>>): Ended | undefined =>
  d.pushes.flatMap((event) => event.type === 'desktop_control' && event.phase === 'off' ? [event] : [])[0]

/** Starts a drag over the fixture's empty page and resolves once the page has the button down. */
async function dragging(d: Awaited<ReturnType<typeof controlling>>): Promise<void> {
  const before = state.mouse.length, { x, y } = state.buttonPhysical
  void d.helpers[0]!.request('drag', { x: x + 200, y, toX: x + 260, toY: y + 10 }).catch(() => {})
  await seen(({ mouse }) => mouse.length > before && mouse.at(-1)!.type === 'down')
}

beforeAll(async () => {
  if (!WINDOWS) return
  scratch = mkdtempSync(join(tmpdir(), 'dm-desktop-control-'))
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(createRequire(import.meta.url)('electron') as string, [
    resolve('scripts/desktop-fixture.electron.cjs'), `--title=${TITLE}`, `--profile=${join(scratch, 'profile')}`, '--force-a11y'
  ], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  fixture = child
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.startsWith('{"fixture"')) return
    state = (JSON.parse(line) as { fixture: FixtureState }).fixture
    for (const watcher of watchers) watcher()
  })
  await seen(({ ready }) => ready)
}, 75_000)

afterAll(async () => {
  if (!WINDOWS) return
  if (fixture?.exitCode === null) {
    const exited = once(fixture, 'exit')
    fixture.kill()
    await exited
  }
  removeScratch(scratch)
})

describe.skipIf(!WINDOWS)('an Antigravity owner on a real desktop', () => {
  it('drives the window through the computer server, its own Escape ends nothing, and a physical Escape ends the helper and agy', async () => {
    const d = await controlling()
    // To the front first, as a person would have it.
    await d.helpers[0]!.request('click', { ...state.buttonPhysical, button: 'left', count: 1 })
    await seen(({ clicks }) => clicks === 1)
    await d.r.sessions.send(d.chat, { text: `[computer title="${TITLE}"]` })
    const driven = await seen(({ clicks, text, keys }) => clicks === 2 && text === 'hello' && keys.at(-1)?.key === 'Escape')
    expect(driven.keys.at(-1)).toMatchObject({ key: 'Escape', trusted: true })
    expect(d.control.owner()).toMatchObject({ phase: 'active' })

    const mouse = state.mouse.length, [helper] = d.helpers
    let helperEndedMs = Infinity
    const pressedAt = performance.now()
    helper!.onExit(() => { helperEndedMs = performance.now() - pressedAt })
    d.press()
    expect(await goneWithin(helper!.pid, 1000)).toBe(true)
    expect(await goneWithin(d.agy, 1000)).toBe(true)
    await d.control.endDesktopControl('stop')
    const end = ended(d)
    console.log(`physical Escape: desktop helper ended in ${helperEndedMs.toFixed(1)} ms, agy's tree in ${end?.treeExitedMs?.toFixed(1)} ms`)
    expect(end).toMatchObject({ reason: 'physical-esc' })
    expect(helperEndedMs).toBeLessThanOrEqual(TREE_BOUND_MS)
    expect(end!.treeExitedMs).toBeLessThanOrEqual(TREE_BOUND_MS)
    expect(d.control.owner()).toBeNull()
    expect(await goneWithin(d.hooks[0]!.pid, 1000)).toBe(true)
    // No drag was under way: nothing touched the mouse.
    expect([state.mouse.length, d.helpers.length]).toEqual([mouse, 1])
  }, 60_000)
})

describe.skipIf(!WINDOWS)('an Antigravity owner whose control ends in the middle of a drag', () => {
  it('lets go of the mouse button when a physical Escape ends control in the middle of a drag', async () => {
    const d = await controlling()
    await dragging(d)
    const before = state.mouse.length
    d.press()
    const released = await seen(({ mouse }) => mouse.length > before)
    expect(released.mouse.at(-1)).toEqual({ type: 'up', button: 0 })
    const held: HeldButton | null = await d.helpers[0]!.terminate()
    await d.control.endDesktopControl('stop')
    expect(held).toBe('left')
    // The hook helper released it: no other desktop helper was started.
    expect([ended(d)?.reason, d.helpers.length]).toEqual(['physical-esc', 1])
  }, 60_000)

  it('lets go of it when the hook helper is what died', async () => {
    const d = await controlling()
    await dragging(d)
    const before = state.mouse.length
    process.kill(d.hooks[0]!.pid)
    const released = await seen(({ mouse }) => mouse.length > before)
    expect(released.mouse.at(-1)).toEqual({ type: 'up', button: 0 })
    await d.control.endDesktopControl('stop')
    expect([ended(d)?.reason, d.helpers.length]).toEqual(['hook-exited', 2])
    expect(await goneWithin(d.helpers[1]!.pid, 1000)).toBe(true)
  }, 60_000)

  it('sends no release for a button that is already up', async () => {
    const helper = startDesktopHelper()
    cleanups.push(async () => { await helper.terminate() })
    await helper.ready
    const before = state.mouse.length
    await helper.request('release', { button: 'left' })
    // The click after it is the next thing the page sees.
    await helper.request('click', { ...state.buttonPhysical, button: 'left', count: 1 })
    const { mouse } = await seen((now) => now.mouse.length >= before + 2)
    expect(mouse.slice(before)).toEqual([{ type: 'down', button: 0 }, { type: 'up', button: 0 }])
  }, 60_000)
})
