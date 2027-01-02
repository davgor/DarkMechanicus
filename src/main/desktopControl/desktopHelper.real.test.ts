/**
 * The real desktop helper on a Windows host (DM-1248): every computer operation goes through the real control pipe and
 * dispatcher to the real helper, and lands in the fixture window (`scripts/desktop-fixture.electron.cjs`), which records
 * what reached it. Input is sent only to points of that always-on-top window. It needs a drawn, unlocked desktop.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { decodePng } from '../../../scripts/mascotFrames.mjs'
import type { ComputerActed, ComputerOperation, ComputerScreenshot, ComputerTree } from '../../shared/desktop/desktopActions'
import { goneWithin } from '../../test/goneWithin'
import { removeScratch } from '../../test/removeScratch'
import { desktopActionsRig } from './__mocks__/desktopActionsRig'
import { startDesktopHelper, type DesktopHelper } from './desktopHelper'

const TITLE = 'DM-1248 fixture'
/** Quotes, a backslash, accents, CJK and a character outside the BMP. */
const TEXT = 'Zażółć "C:\\x" 日本 🙂'

interface FixtureState {
  ready: boolean
  clicks: number
  text: string
  keys: { key: string; trusted: boolean }[]
  wheel: { x: number; y: number }
  drag: { from: { x: number; y: number }; to: { x: number; y: number } } | null
  /** Mouse buttons the page saw go down and up, in order. */
  mouse: { type: 'down' | 'up'; button: number }[]
  buttonPhysical: { x: number; y: number }
  bounds: { scaleFactor: number }
}

const WINDOWS = process.platform === 'win32'

let scratch: string
let temp: string
let fixture: ChildProcess
let helper: DesktopHelper
let rig: Awaited<ReturnType<typeof desktopActionsRig>>

/** The fixture's record once `test` holds; the last one read when it never does, for the assertion to show. */
async function recorded(test: (state: FixtureState) => boolean, ms = 5000): Promise<FixtureState | null> {
  const deadline = Date.now() + ms
  for (;;) {
    let state: FixtureState | null = null
    // The fixture rewrites the file in place: a read can meet it missing or half written.
    try { state = JSON.parse(readFileSync(join(scratch, 'state.json'), 'utf8')) as FixtureState } catch { /* Read again. */ }
    if ((state !== null && test(state)) || Date.now() > deadline) return state
    await new Promise((done) => setTimeout(done, 50))
  }
}

async function run<Data>(operation: ComputerOperation): Promise<Data> {
  const reply = await rig.send('a', operation)
  expect(reply, JSON.stringify(operation)).toMatchObject({ ok: true })
  return (reply as unknown as { data: Data }).data
}

/** The middle of the named element, in pixels of a fresh screenshot of the fixture. */
async function find(name: string): Promise<{ x: number; y: number }> {
  const shot = await run<ComputerScreenshot>({ op: 'computer_screenshot', args: {} })
  expect(shot.window?.title).toBe(TITLE)
  const tree = await run<ComputerTree>({ op: 'computer_tree', args: {} })
  const element = tree.elements.find((entry) => entry.name === name && entry.type !== 'Text')
  expect(element, JSON.stringify(tree.elements)).toBeDefined()
  return { x: element!.x + Math.floor(element!.width / 2), y: element!.y + Math.floor(element!.height / 2) }
}

beforeAll(async () => {
  if (!WINDOWS) return
  scratch = mkdtempSync(join(tmpdir(), 'dm-desktop-helper-'))
  temp = join(scratch, 'temp')
  mkdirSync(temp)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  fixture = spawn(createRequire(import.meta.url)('electron') as string, [
    resolve('scripts/desktop-fixture.electron.cjs'), `--state=${join(scratch, 'state.json')}`, `--title=${TITLE}`, `--profile=${join(scratch, 'profile')}`, '--force-a11y'
  ], { env, stdio: 'ignore' })
  expect(await recorded((state) => state.ready, 40_000)).toMatchObject({ ready: true })
  // Anything the helper wrote to a temporary file would be here.
  vi.stubEnv('TEMP', temp)
  vi.stubEnv('TMP', temp)
  const started = performance.now()
  helper = startDesktopHelper()
  await helper.ready
  console.log(`desktop helper ready in ${(performance.now() - started).toFixed(0)} ms`)
  vi.unstubAllEnvs()
  rig = await desktopActionsRig(helper)
}, 75_000)

afterAll(async () => {
  if (!WINDOWS) return
  await rig?.close()
  await helper?.terminate()
  if (fixture?.exitCode === null) {
    const exited = once(fixture, 'exit')
    fixture.kill()
    await exited
  }
  removeScratch(scratch)
})

describe.skipIf(!WINDOWS)('the real desktop helper: screenshots and clicks', () => {
  it('clicks a point of a whole-desktop screenshot, which brings the window to the front', async () => {
    const request = vi.spyOn(helper, 'request')
    const shot = await run<ComputerScreenshot>({ op: 'computer_screenshot', args: { area: 'desktop' } })
    const { screen } = await (request.mock.results[0]!.value as ReturnType<typeof helper.request<'screenshot'>>)
    request.mockRestore()
    console.log(`desktop ${screen.width}x${screen.height} at ${screen.x},${screen.y}; image ${shot.width}x${shot.height}; in front ${JSON.stringify(shot.window)}`)
    expect(Math.max(shot.width, shot.height)).toBeLessThanOrEqual(1920)
    const { buttonPhysical } = (await recorded(() => true))!
    const x = Math.floor((buttonPhysical.x - screen.x) * shot.width / screen.width), y = Math.floor((buttonPhysical.y - screen.y) * shot.height / screen.height)
    const acted = await run<ComputerActed>({ op: 'computer_click', args: { x, y } })
    expect(await recorded((state) => state.clicks === 1)).toMatchObject({ clicks: 1 })
    expect(acted.window?.title).toBe(TITLE)
  })

  it('shows the window in front at full size, and clicks an element the tree names', async () => {
    const button = await find('Probe button')
    const shot = await run<ComputerScreenshot>({ op: 'computer_screenshot', args: {} })
    const { width, height, data } = decodePng(Buffer.from(shot.image, 'base64'))
    expect({ width, height }).toEqual({ width: shot.width, height: shot.height })
    // The page's own background (#fdf6e3) near the window's bottom right corner: the image is the drawn window.
    const at = ((height - 20) * width + width - 20) * (data.length / (width * height))
    expect([...data.subarray(at, at + 3)]).toEqual([0xfd, 0xf6, 0xe3])
    await run({ op: 'computer_click', args: button })
    expect(await recorded((state) => state.clicks === 2)).toMatchObject({ clicks: 2 })
  })
})

describe.skipIf(!WINDOWS)('the real desktop helper: keyboard, wheel and drag', () => {
  it('types text of any script, and presses a key combination and a key', async () => {
    await run({ op: 'computer_click', args: await find('Probe input') })
    await run({ op: 'computer_type', args: { text: 'replaced' } })
    expect(await recorded((state) => state.text === 'replaced')).toMatchObject({ text: 'replaced' })
    await run({ op: 'computer_key', args: { keys: 'ctrl+a' } })
    await run({ op: 'computer_type', args: { text: TEXT } })
    expect(await recorded((state) => state.text === TEXT)).toMatchObject({ text: TEXT })
    await run({ op: 'computer_key', args: { keys: 'escape' } })
    const state = await recorded(({ keys }) => keys.at(-1)?.key === 'Escape')
    expect(state?.keys.at(-1)).toMatchObject({ key: 'Escape', trusted: true })
  })

  it('scrolls and drags', async () => {
    const button = await find('Probe button')
    await run({ op: 'computer_scroll', args: { ...button, dy: 2 } })
    expect((await recorded((state) => state.wheel.y > 0))?.wheel.y).toBeGreaterThan(0)
    await run({ op: 'computer_scroll', args: { ...button, dx: 1 } })
    expect((await recorded((state) => state.wheel.x > 0))?.wheel.x).toBeGreaterThan(0)
    // From the button to the empty page on its right.
    await run({ op: 'computer_drag', args: { fromX: button.x, fromY: button.y, toX: button.x + 200, toY: button.y + 10 } })
    const state = (await recorded(({ drag }) => drag !== null))!
    expect(state.drag).not.toBeNull()
    const { from, to } = state.drag!, { scaleFactor } = state.bounds
    expect(Math.abs((to.x - from.x) * scaleFactor - 200)).toBeLessThanOrEqual(2)
    expect(Math.abs((to.y - from.y) * scaleFactor - 10)).toBeLessThanOrEqual(2)
  })
})

describe.skipIf(!WINDOWS)('the real desktop helper: its end', () => {
  it('ends at once when terminated, in the middle of typing, and leaves no process and no image file', async () => {
    await run({ op: 'computer_click', args: await find('Probe input') })
    await run({ op: 'computer_key', args: { keys: 'ctrl+a' } })
    const typing = rig.send('a', { op: 'computer_type', args: { text: 'z'.repeat(4000) } })
    await recorded((state) => /^z+$/.test(state.text))
    const started = performance.now()
    await helper.terminate()
    console.log(`desktop helper terminated in ${(performance.now() - started).toFixed(1)} ms`)
    expect(await typing).toMatchObject({ ok: false, error: { code: 'computer_off' } })
    expect(await goneWithin(helper.pid, 1000)).toBe(true)
    // What was already sent arrives; nothing follows it.
    await new Promise((done) => setTimeout(done, 300))
    const after = (await recorded(() => true))!.text
    expect(after.length).toBeLessThan(4000)
    await new Promise((done) => setTimeout(done, 300))
    expect((await recorded(() => true))!.text).toBe(after)
    expect(await rig.send('a', { op: 'computer_key', args: { keys: 'enter' } })).toMatchObject({ ok: false, error: { code: 'computer_off' } })
    expect(readdirSync(temp, { recursive: true }).filter((name) => /\.(png|bmp|jpe?g|tmp)$/i.test(String(name)))).toEqual([])
  })
})
