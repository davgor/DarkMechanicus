/**
 * Who may act on the desktop, and where input lands (DM-1248). Every call goes through the real control pipe under a
 * chat's grant; the helper is a fake that records each request that reaches it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NamingOperation } from '../../shared/agents/chatNaming'
import type { ComputerOperation } from '../../shared/desktop/desktopActions'
import { desktopActionsRig } from './__mocks__/desktopActionsRig'
import type { DesktopHelper } from './desktopHelper'

const WINDOW = { title: 'Notepad', process: 'notepad' }
/** A desktop of two monitors whose origin is not 0,0, shown at half size. */
const SCREENSHOT = { png: Buffer.from('a picture').toString('base64'), width: 1600, height: 600, screen: { x: -1280, y: 40, width: 3200, height: 1200 }, window: WINDOW }

const EVERY: ComputerOperation[] = [
  { op: 'computer_screenshot', args: {} },
  { op: 'computer_tree', args: {} },
  { op: 'computer_click', args: { x: 1, y: 1 } },
  { op: 'computer_type', args: { text: 'x' } },
  { op: 'computer_key', args: { keys: 'enter' } },
  { op: 'computer_scroll', args: { x: 1, y: 1, dy: 1 } },
  { op: 'computer_drag', args: { fromX: 1, fromY: 1, toX: 2, toY: 2 } }
]

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

/** A helper that answers from `data` once `gates` lets it, and the requests it got. */
function fakeHelper(data: Record<string, unknown> = {}) {
  const requests: { cmd: string; args: unknown }[] = []
  const gates: Promise<void>[] = []
  const helper = {
    pid: 1, onExit: () => () => {}, terminate: async () => {},
    request: async (cmd: string, args: unknown) => {
      requests.push({ cmd, args })
      await gates.shift()
      return data[cmd] ?? (cmd === 'screenshot' ? SCREENSHOT : { window: WINDOW })
    }
  } as unknown as DesktopHelper
  return { helper, requests, gates }
}

async function rigged(data?: Record<string, unknown>) {
  const fake = fakeHelper(data)
  const rig = await desktopActionsRig(fake.helper)
  cleanups.push(rig.close)
  return { ...rig, ...fake }
}

const refused = (code: string) => ({ ok: false, error: { code } })

describe('who may act', () => {
  it.each(EVERY)('refuses $op to another chat, and to the owner unless its control is active with a helper', async (operation) => {
    const r = await rigged()
    expect(await r.send('b', operation)).toMatchObject(refused('computer_off'))
    expect(await r.send('elsewhere', operation)).toMatchObject(refused('computer_off'))
    const owner = r.state.owner!
    for (const phase of ['starting', 'ending'] as const) {
      r.state.owner = { ...owner, phase }
      expect(await r.send('a', operation)).toMatchObject(refused('computer_off'))
    }
    r.state.owner = null
    expect(await r.send('a', operation)).toMatchObject(refused('computer_off'))
    r.state.owner = owner
    r.state.helper = null
    expect(await r.send('a', operation)).toMatchObject(refused('computer_off'))
    expect(r.requests).toEqual([])
    expect(r.screens).toEqual([])
  })

  it('refuses a request that names a chat', async () => {
    const r = await rigged()
    const named = { op: 'computer_type', args: { text: 'x', chatId: 'chat-a' } } as unknown as NamingOperation
    expect(await r.send('b', named)).toMatchObject(refused('invalid_request'))
    expect(r.requests).toEqual([])
  })
})

describe('control that ends during an operation', () => {
  it('runs one action at a time, and refuses the waiting one once control has ended', async () => {
    const r = await rigged()
    let finish = (): void => {}
    r.gates.push(new Promise((resolve) => { finish = resolve }))
    const first = r.send('a', { op: 'computer_type', args: { text: 'first' } })
    await vi.waitFor(() => expect(r.requests).toHaveLength(1))
    const second = r.send('a', { op: 'computer_type', args: { text: 'second' } })
    // The chat's other calls do not wait for its computer operations.
    expect(await r.send('a', { op: 'name_chat', args: { title: 'Busy' } })).toMatchObject({ ok: true })
    expect(r.requests).toHaveLength(1)
    r.state.owner = { ...r.state.owner!, phase: 'ending' }
    finish()
    expect(await first).toMatchObject(refused('computer_off'))
    expect(await second).toMatchObject(refused('computer_off'))
    expect(r.requests).toEqual([{ cmd: 'type', args: { text: 'first' } }])
  })

  it('drops a screenshot that was being taken when control ended, even if control is on again with a new helper', async () => {
    const r = await rigged()
    let finish = (): void => {}
    r.gates.push(new Promise((resolve) => { finish = resolve }))
    const shot = r.send('a', { op: 'computer_screenshot', args: {} })
    await vi.waitFor(() => expect(r.requests).toHaveLength(1))
    r.state.helper = fakeHelper().helper
    finish()
    expect(await shot).toMatchObject(refused('computer_off'))
    expect(r.screens).toEqual([])
  })

  it('a cancelled screenshot changes neither the coordinates nor the card', async () => {
    const data = { screenshot: SCREENSHOT }
    const r = await rigged(data)
    await r.send('a', { op: 'computer_screenshot', args: {} })
    data.screenshot = { ...SCREENSHOT, width: 800, screen: { x: 0, y: 0, width: 800, height: 600 } }
    let finish = (): void => {}
    r.gates.push(new Promise((resolve) => { finish = resolve }))
    const caller = new AbortController()
    const shot = r.send('a', { op: 'computer_screenshot', args: {} }, caller.signal)
    await vi.waitFor(() => expect(r.requests).toHaveLength(2))
    caller.abort()
    expect(await shot).toMatchObject(refused('cancelled'))
    // Main has seen the caller leave, while the helper is still at work.
    await vi.waitFor(() => expect(r.ended).toHaveLength(2))
    finish()
    await r.send('a', { op: 'computer_click', args: { x: 100, y: 200 } })
    expect(r.requests.at(-1)).toEqual({ cmd: 'click', args: { x: -1079, y: 441, button: 'left', count: 1 } })
    expect(r.screens).toHaveLength(1)
  })
})

describe('what the helper is asked', () => {
  it('returns the image to the chat and keeps a copy for its card', async () => {
    const png = Buffer.alloc(300_000, 7).toString('base64')
    const r = await rigged({ screenshot: { ...SCREENSHOT, png } })
    expect(await r.send('a', { op: 'computer_screenshot', args: {} }))
      .toMatchObject({ ok: true, data: { image: png, width: 1600, height: 600, shows: 'window', window: WINDOW } })
    expect(r.screens).toEqual([{ chatId: 'chat-a', bytes: Buffer.alloc(300_000, 7) }])
    await r.send('a', { op: 'computer_screenshot', args: { area: 'desktop' } })
    expect(r.requests.map(({ args }) => args)).toMatchObject([{ area: 'window', maxEdge: 8000 }, { area: 'desktop', maxEdge: 1920 }])
  })

  it('maps points of a scaled image to the screen, and refuses a point outside it', async () => {
    const r = await rigged()
    await r.send('a', { op: 'computer_screenshot', args: { area: 'desktop' } })
    r.requests.length = 0
    expect(await r.send('a', { op: 'computer_click', args: { x: 100, y: 200 } })).toMatchObject({ ok: true, data: { acted: true, window: WINDOW } })
    await r.send('a', { op: 'computer_click', args: { x: 1599, y: 599, button: 'right', count: 2 } })
    await r.send('a', { op: 'computer_scroll', args: { x: 0, y: 0, dy: -3 } })
    await r.send('a', { op: 'computer_drag', args: { fromX: 0, fromY: 0, toX: 10, toY: 20 } })
    const sent = [
      { cmd: 'click', args: { x: -1079, y: 441, button: 'left', count: 1 } },
      { cmd: 'click', args: { x: 1919, y: 1239, button: 'right', count: 2 } },
      { cmd: 'scroll', args: { x: -1279, y: 41, dx: 0, dy: -3 } },
      { cmd: 'drag', args: { x: -1279, y: 41, toX: -1259, toY: 81 } }
    ]
    expect(r.requests).toEqual(sent)
    for (const operation of [
      { op: 'computer_click', args: { x: 1600, y: 0 } }, { op: 'computer_scroll', args: { x: 0, y: 600, dx: 1 } },
      { op: 'computer_drag', args: { fromX: 0, fromY: 0, toX: 0, toY: 600 } }
    ] as const) expect(await r.send('a', operation)).toMatchObject(refused('outside_image'))
    expect(r.requests).toEqual(sent)
  })
})

describe('the last screenshot and the keyboard', () => {
  it('has no coordinates before the first screenshot of a turn of control', async () => {
    const r = await rigged()
    expect(await r.send('a', { op: 'computer_click', args: { x: 1, y: 1 } })).toMatchObject(refused('no_screenshot'))
    await r.send('a', { op: 'computer_screenshot', args: {} })
    const next = fakeHelper()
    r.state.helper = next.helper
    expect(await r.send('a', { op: 'computer_tree', args: {} })).toMatchObject(refused('no_screenshot'))
    expect(next.requests).toEqual([])
  })

  it('lists elements in image pixels, cut to what the image shows', async () => {
    const element = (name: string, x: number, y: number) => ({ name, type: 'Button', x, y, width: 100, height: 40 })
    const r = await rigged({ tree: { elements: [element('In', -1080, 440), element('Edge', -1300, 20), element('Out', -1500, 40)], truncated: true, window: WINDOW } })
    await r.send('a', { op: 'computer_screenshot', args: {} })
    expect(await r.send('a', { op: 'computer_tree', args: {} })).toMatchObject({ ok: true, data: {
      truncated: true, elements: [{ name: 'In', type: 'Button', x: 100, y: 200, width: 50, height: 20 }, { name: 'Edge', type: 'Button', x: 0, y: 0, width: 40, height: 10 }]
    } })
  })

  it('types line breaks as one Enter each and sends key codes in press order', async () => {
    const r = await rigged()
    await r.send('a', { op: 'computer_type', args: { text: 'é\r\n日本\r🙂\n' } })
    await r.send('a', { op: 'computer_key', args: { keys: 'Ctrl+Shift+S' } })
    expect(r.requests).toEqual([{ cmd: 'type', args: { text: 'é\n日本\n🙂\n' } }, { cmd: 'key', args: { codes: [0x11, 0x10, 0x53] } }])
  })
})
