// @vitest-environment jsdom
import { Terminal as HeadlessTerminal } from '@xterm/headless'
import type { IDecoration, IDecorationOptions, IDisposable, IMarker, ITerminalOptions } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chordOfEvent, keyChord } from '../../../shared/keyboard/chords'
import { leavesTerminal, resolveBindings, toSavedKeymap, type KeyBindings } from '../../../shared/keyboard/keymap'
import { FakeTerminalHandle } from '../__mocks__/fakeTerminals'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import type { TerminalSize, TerminalView } from './terminalView'
import { showTerminal } from './useTerminal'
import { createXtermKit, type XtermParts } from './xtermKit'

/** What happened to the fakes, in order. */
let log: string[]
let terminals: FakeXterm[]
let webgls: FakeWebgl[]
let observers: FakeResizeObserver[]
let proposed: TerminalSize | undefined

/** Adds a `<style>` the way xterm's viewport and DOM renderer do, and logs whether it came out a style element. */
function addStyle(parent: HTMLElement, who: string): void {
  const style = parent.ownerDocument.createElement('style')
  style.textContent = '.xterm { color: red; }'
  parent.append(style)
  log.push(`${who} style ${style instanceof HTMLStyleElement ? 'applied' : 'inert'}`)
}

/** A decoration as the terminal was asked for it. */
class FakeDecoration {
  disposed = false
  private readonly rendered: ((element: HTMLElement) => void)[] = []

  constructor(readonly options: IDecorationOptions) {
    options.marker.onDispose(() => this.dispose())
  }

  onRender(listener: (element: HTMLElement) => void): IDisposable {
    this.rendered.push(listener)
    return { dispose: () => undefined }
  }

  /** Draws it, as xterm does on its next frame: shown (`block`), or hidden (`none`) off the visible rows and on the alternate screen. */
  render(display: 'block' | 'none' = 'block'): HTMLElement {
    const element = document.createElement('div')
    element.style.display = display
    for (const listener of this.rendered) listener(element)
    return element
  }

  dispose(): void {
    this.disposed = true
  }
}

/** What xterm measures of a cell in these tests. */
const CELL = { width: 10, height: 20 }

class FakeXterm {
  cols = 80
  rows = 24
  element: HTMLElement | null = null
  readonly written: string[] = []
  readonly addons: { dispose(): void }[] = []
  readonly inputs: string[] = []
  readonly csi: { key: string; callback: (params: (number | number[])[]) => boolean }[] = []
  readonly parser = {
    registerCsiHandler: (id: { prefix?: string; intermediates?: string; final: string }, callback: (params: (number | number[])[]) => boolean): IDisposable => {
      this.csi.push({ key: `${id.prefix ?? ''}${id.intermediates ?? ''}${id.final}`, callback })
      return { dispose: () => undefined }
    },
    registerDcsHandler: (): IDisposable => ({ dispose: () => undefined })
  }
  /** The real parser and screen buffers, without a renderer. */
  readonly screen = new HeadlessTerminal({ cols: 80, rows: 24, allowProposedApi: true })
  readonly buffer = this.screen.buffer
  readonly onWriteParsed = this.screen.onWriteParsed
  readonly onScroll = this.screen.onScroll
  readonly onResize = this.screen.onResize
  readonly decorations: FakeDecoration[] = []
  private readonly renders = new Set<() => void>()
  private readonly data = new Set<(data: string) => void>()
  keyHandler: ((event: KeyboardEvent) => boolean) | null = null

  constructor(readonly options: ITerminalOptions) {
    terminals.push(this)
  }

  loadAddon(addon: { activate(terminal: FakeXterm): void; dispose(): void }): void {
    this.addons.push(addon)
    addon.activate(this)
  }

  open(parent: HTMLElement): void {
    this.element = parent
    log.push('open')
    addStyle(parent, 'viewport')
    const screen = parent.ownerDocument.createElement('div')
    screen.className = 'xterm-screen'
    screen.getBoundingClientRect = () => new DOMRect(0, 0, this.cols * CELL.width, this.rows * CELL.height)
    parent.append(screen)
  }

  write(data: string): void {
    this.written.push(data)
    this.screen.write(data)
  }

  onRender(listener: () => void): IDisposable {
    this.renders.add(listener)
    return { dispose: () => this.renders.delete(listener) }
  }

  render(): void {
    for (const listener of this.renders) listener()
  }

  registerMarker(offset: number): IMarker {
    // The headless terminal marks no line of the alternate screen; the one in the app does.
    const { buffer } = (this.screen as unknown as { _core: { buffer: { ybase: number; y: number; addMarker(line: number): IMarker } } })._core
    return buffer.addMarker(buffer.ybase + buffer.y + offset)
  }

  registerDecoration(options: IDecorationOptions): IDecoration {
    const decoration = new FakeDecoration(options)
    this.decorations.push(decoration)
    return decoration as unknown as IDecoration
  }

  onData(listener: (data: string) => void): IDisposable {
    this.data.add(listener)
    return { dispose: () => this.data.delete(listener) }
  }

  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
    this.keyHandler = handler
  }

  input(data: string): void {
    this.inputs.push(data)
  }

  /** Runs the CSI handlers registered for `key` the way xterm's parser does, until one answers true. */
  feed(key: string, ...params: number[]): void {
    for (const handler of this.csi.filter((entry) => entry.key === key)) if (handler.callback(params)) return
  }

  private readonly titles = new Set<(title: string) => void>()

  onTitleChange(listener: (title: string) => void): IDisposable {
    this.titles.add(listener)
    return { dispose: () => this.titles.delete(listener) }
  }

  setTitle(title: string): void {
    for (const listener of this.titles) listener(title)
  }

  type(data: string): void {
    for (const listener of this.data) listener(data)
  }

  focus(): void {
    log.push('focus')
  }

  dispose(): void {
    log.push('dispose terminal')
    for (const addon of this.addons) addon.dispose()
  }
}

/** An addon that logs when it is loaded, and when it is disposed. */
const fakeAddon = (name: string): (new (...args: unknown[]) => { activate(terminal: FakeXterm): void; dispose(): void }) =>
  class {
    activate(terminal: FakeXterm): void {
      log.push(`${name} loaded ${terminal.element === null ? 'before open' : 'after open'}`)
    }
    dispose(): void {
      log.push(`${name} disposed`)
    }
  }

let opened: string[]
let copied: string[]

class FakeFit {
  activate(): void {}
  dispose(): void {}
  proposeDimensions(): TerminalSize | undefined {
    return proposed
  }
  fit(): void {
    const terminal = terminals.at(-1)
    if (terminal !== undefined && proposed !== undefined) {
      terminal.cols = proposed.cols
      terminal.rows = proposed.rows
    }
  }
}

class FakeWebgl {
  private lost: (() => void) | null = null
  private terminal: FakeXterm | null = null

  constructor() {
    webgls.push(this)
  }

  activate(terminal: FakeXterm): void {
    this.terminal = terminal
    log.push(`webgl ${webgls.indexOf(this)} loaded ${terminal.element === null ? 'before open' : 'after open'}`)
  }

  onContextLoss(listener: () => void): IDisposable {
    this.lost = listener
    return { dispose: () => (this.lost = null) }
  }

  loseContext(): void {
    this.lost?.()
  }

  listening(): boolean {
    return this.lost !== null
  }

  /** Disposing the addon puts xterm's DOM renderer back, which adds its style elements. */
  dispose(): void {
    log.push(`webgl ${webgls.indexOf(this)} disposed`)
    if (this.terminal?.element) addStyle(this.terminal.element, 'dom renderer')
  }
}

class FakeResizeObserver {
  readonly observed: Element[] = []
  disconnected = false
  constructor(readonly callback: () => void) {
    observers.push(this)
  }
  observe(target: Element): void {
    this.observed.push(target)
  }
  disconnect(): void {
    this.disconnected = true
  }
}

const PARTS = {
  Terminal: FakeXterm,
  FitAddon: FakeFit,
  WebglAddon: FakeWebgl,
  UnicodeGraphemesAddon: fakeAddon('graphemes'),
  WebLinksAddon: fakeAddon('web-links'),
  ClipboardAddon: fakeAddon('clipboard'),
  ResizeObserver: FakeResizeObserver,
  openLink: (url: string) => void opened.push(url),
  writeClipboard: (text: string) => Promise.resolve(void copied.push(text))
} as unknown as XtermParts
const THEME = { background: '#100d0c', foreground: '#ece6da' }

const DEFAULT_KEYS = resolveBindings(toSavedKeymap({}), 'other')

let host: HTMLElement
/** The installed keymap the terminal's `windowChord` reads on each key. */
let bindings: KeyBindings

const windowChord = (event: KeyboardEvent): boolean => {
  const chord = chordOfEvent(event, 'other')
  return chord !== undefined && leavesTerminal(chord, bindings)
}

beforeEach(() => {
  log = []
  opened = []
  copied = []
  terminals = []
  webgls = []
  observers = []
  proposed = { cols: 120, rows: 40 }
  bindings = DEFAULT_KEYS
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  document.body.innerHTML = ''
})

const create = (): TerminalView => createXtermKit(PARTS).create(host, { theme: THEME, minimumContrast: 1, privacy: null, fontFamily: 'Menlo', windowChord })

describe('xtermKit setTheme', () => {
  it('gives the open terminal the new background, ANSI colors and contrast, without opening another', () => {
    const view = create()
    expect(terminals[0].options).toMatchObject({ theme: THEME, minimumContrastRatio: 1 })
    const light = { background: '#faf7f1', foreground: '#1f1a16', red: '#b3261e', brightWhite: '#3d342c' }
    view.setTheme({ theme: light, minimumContrast: 4.5 })
    expect(terminals).toHaveLength(1)
    expect(terminals[0].options).toMatchObject({ theme: light, minimumContrastRatio: 4.5, fontFamily: 'Menlo' })
    expect(log).not.toContain('dispose terminal')
    view.setTheme({ theme: THEME, minimumContrast: 1 })
    expect(terminals[0].options).toMatchObject({ theme: THEME, minimumContrastRatio: 1 })
  })
})

describe('xtermKit contrast under the covers', () => {
  const LIGHT = { theme: { background: '#faf7f1', foreground: '#1f1a16' }, minimumContrast: 4.5 }
  const open = (privacy: Parameters<TerminalView['setPrivate']>[0]): TerminalView =>
    createXtermKit(PARTS).create(host, { ...LIGHT, privacy, fontFamily: 'Menlo', windowChord })
  const ratio = (): number | undefined => terminals[0]!.options.minimumContrastRatio

  it.each([['on', SAM], ['not known yet', 'unknown']] as const)('opens a terminal with the mode %s at ratio 1, whatever the theme asks', (_mode, privacy) => {
    open(privacy)
    expect(ratio()).toBe(1)
  })

  it('opens a terminal with the mode off at the theme’s ratio', () => {
    open(null)
    expect(ratio()).toBe(4.5)
  })

  it('keeps ratio 1 through a theme change while the mode is on, and gives the latest theme’s ratio back when it is turned off', () => {
    const view = open(SAM)
    view.setTheme({ theme: THEME, minimumContrast: 1 })
    view.setTheme({ theme: LIGHT.theme, minimumContrast: 7 })
    expect(terminals[0]!.options).toMatchObject({ theme: LIGHT.theme, minimumContrastRatio: 1 })
    view.setPrivate(null)
    expect(ratio()).toBe(7)
  })

  it('drops to ratio 1 as the mode is turned on after a theme change, also while it is unknown whose details to hide', () => {
    const view = open(null)
    view.setTheme({ theme: LIGHT.theme, minimumContrast: 7 })
    expect(ratio()).toBe(7)
    view.setPrivate('unknown')
    expect(ratio()).toBe(1)
    view.setPrivate(SAM)
    expect(ratio()).toBe(1)
    view.setPrivate(null)
    expect(ratio()).toBe(7)
    view.setPrivate(SAM)
    expect(ratio()).toBe(1)
  })
})

describe('xtermKit create', () => {
  it('opens a terminal in the host with the theme and face, the WebGL renderer loaded before open, and xterm’s styles inert', () => {
    create()
    expect(terminals).toHaveLength(1)
    expect(terminals[0]?.options).toMatchObject({ theme: THEME, fontFamily: 'Menlo' })
    expect(terminals[0]?.element).toBe(host)
    expect(log).toEqual([
      'graphemes loaded before open',
      'web-links loaded before open',
      'clipboard loaded before open',
      'webgl 0 loaded before open',
      'open',
      'viewport style inert'
    ])
    expect(document.querySelectorAll('style')).toHaveLength(0)
    expect(document.createElement('style')).toBeInstanceOf(HTMLStyleElement)
  })

})

describe('xtermKit addons', () => {
  it('loads the grapheme widths, link and clipboard addons on open and disposes each with the terminal', () => {
    const view = create()
    expect(terminals[0]?.options.allowProposedApi).toBe(true)
    log = []
    view.dispose()
    expect(log.filter((entry) => entry.endsWith(' disposed') || entry === 'dispose terminal')).toEqual([
      'dispose terminal',
      'graphemes disposed',
      'web-links disposed',
      'clipboard disposed',
      'webgl 0 disposed'
    ])
  })

  it('opens an OSC 8 link only on a Ctrl or Cmd click, and only through the app', () => {
    create()
    const handler = terminals[0]?.options.linkHandler
    handler?.activate(new MouseEvent('click'), 'https://example.com/a', { start: { x: 1, y: 1 }, end: { x: 2, y: 1 } })
    expect(opened).toEqual([])
    handler?.activate(new MouseEvent('click', { ctrlKey: true }), 'https://example.com/a', { start: { x: 1, y: 1 }, end: { x: 2, y: 1 } })
    handler?.activate(new MouseEvent('click', { metaKey: true }), 'mailto:a@b.c', { start: { x: 1, y: 1 }, end: { x: 2, y: 1 } })
    expect(opened).toEqual(['https://example.com/a', 'mailto:a@b.c'])
    expect(handler?.allowNonHttpProtocols).toBe(false)
  })

})

describe('xtermKit WebGL', () => {
  it('recreates the WebGL renderer when its context is lost, with the DOM renderer’s styles inert in between', () => {
    create()
    log = []
    webgls[0]?.loseContext()
    expect(log).toEqual(['webgl 0 disposed', 'dom renderer style inert', 'webgl 1 loaded after open'])
    expect(webgls[0]?.listening()).toBe(false)
    expect(webgls[1]?.listening()).toBe(true)

    log = []
    webgls[1]?.loseContext()
    expect(log).toEqual(['webgl 1 disposed', 'dom renderer style inert', 'webgl 2 loaded after open'])
    expect(document.querySelectorAll('style')).toHaveLength(0)
    expect(document.createElement('style')).toBeInstanceOf(HTMLStyleElement)
  })
})

describe('xtermKit view', () => {
  it('writes to the terminal, and hands on what is typed until unsubscribed', () => {
    const view = create()
    view.write('hello')
    const typed: string[] = []
    const stop = view.onInput((data) => typed.push(data))
    terminals[0]?.type('a')
    stop()
    terminals[0]?.type('b')
    expect(terminals[0]?.written).toEqual(['hello'])
    expect(typed).toEqual(['a'])
  })

  it('fits the grid to the host and answers its size', () => {
    const view = create()
    expect(view.fit()).toEqual({ cols: 120, rows: 40 })
  })

  it('answers null without fitting while the host has no size', () => {
    const view = create()
    proposed = undefined
    expect(view.fit()).toBeNull()
    proposed = { cols: Number.NaN, rows: Number.NaN }
    expect(view.fit()).toBeNull()
    proposed = { cols: 0, rows: 10 }
    expect(view.fit()).toBeNull()
    expect(terminals[0]?.cols).toBe(80)
  })

  it('focuses and disposes the terminal', () => {
    const view = create()
    log = []
    view.focus()
    view.dispose()
    expect(log.slice(0, 2)).toEqual(['focus', 'dispose terminal'])
  })
})

describe('xtermKit observeSize', () => {
  it('watches the element and stops when asked', () => {
    let changes = 0
    const stop = createXtermKit(PARTS).observeSize(host, () => (changes += 1))
    expect(observers[0]?.observed).toEqual([host])
    observers[0]?.callback()
    expect(changes).toBe(1)
    stop()
    expect(observers[0]?.disconnected).toBe(true)
  })
})

describe('xtermKit following the pane’s size', () => {
  /** The chat terminal as the pane mounts it: this kit, observed and fitted by `showTerminal`, wired to a PTY handle. */
  function mount(): { pty: FakeTerminalHandle; scheduler: ManualScheduler; resizeHost(size: TerminalSize): void } {
    const pty = new FakeTerminalHandle()
    const scheduler = new ManualScheduler()
    showTerminal({ element: host, terminal: pty, snapshot: '', kit: createXtermKit(PARTS), scheduler, look: { theme: THEME, minimumContrast: 1 }, privacy: null, windowChord, onExit: () => undefined })
    return {
      pty,
      scheduler,
      // The host's box changed: what fits it now, then the ResizeObserver's call.
      resizeHost: (size) => {
        proposed = size
        observers[0]?.callback()
      }
    }
  }

  it('observes the host itself and refits the grid as it grows and shrinks in width and height, sending each new size to the PTY', () => {
    const { pty, scheduler, resizeHost } = mount()
    expect(observers[0]?.observed).toEqual([host])
    expect(pty.resizes).toEqual([[120, 40]])
    // Wider, taller, narrower, shorter.
    const steps: TerminalSize[] = [
      { cols: 240, rows: 40 },
      { cols: 240, rows: 60 },
      { cols: 90, rows: 60 },
      { cols: 90, rows: 22 }
    ]
    for (const size of steps) {
      resizeHost(size)
      scheduler.fireTimeouts()
      expect({ cols: terminals[0]?.cols, rows: terminals[0]?.rows }).toEqual(size)
    }
    expect(pty.resizes).toEqual([[120, 40], ...steps.map(({ cols, rows }): [number, number] => [cols, rows])])
  })

  it('refits once the size settles, and sends a size the PTY already has only once', () => {
    const { pty, scheduler, resizeHost } = mount()
    resizeHost({ cols: 200, rows: 50 })
    resizeHost({ cols: 100, rows: 20 })
    expect(pty.resizes).toEqual([[120, 40]])
    scheduler.fireTimeouts()
    resizeHost({ cols: 100, rows: 20 })
    scheduler.fireTimeouts()
    expect(pty.resizes).toEqual([
      [120, 40],
      [100, 20]
    ])
  })
})

describe('xtermKit keys', () => {
  it('leaves every Cmd combination to the app menu, and hands Ctrl+C, Escape and Tab to the CLI', () => {
    create()
    const handler = terminals[0]?.keyHandler
    const press = (init: KeyboardEventInit): boolean | undefined => handler?.(new KeyboardEvent('keydown', init))
    for (const key of ['c', 'v', 'w', 'q']) {
      expect(press({ key, metaKey: true })).toBe(false)
    }
    expect(press({ key: 'c', ctrlKey: true })).toBe(true)
    expect(press({ key: 'Escape' })).toBe(true)
    expect(press({ key: 'Tab' })).toBe(true)
  })

  it('sends Shift+Enter as the CLI’s keyboard mode defines it, once the CLI has switched the mode on', () => {
    create()
    const terminal = terminals[0]
    const handler = terminal?.keyHandler
    const shiftEnter = (): boolean | undefined => handler?.(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }))
    expect(shiftEnter()).toBe(true)
    terminal?.feed('?h', 9001)
    expect(shiftEnter()).toBe(false)
    expect(terminal?.inputs).toEqual(['[13;28;13;1;16;1_[13;28;13;0;16;1_'])
    terminal?.feed('?l', 9001)
    expect(shiftEnter()).toBe(true)
    terminal?.feed('>m', 4, 2)
    expect(shiftEnter()).toBe(false)
    expect(terminal?.inputs.at(-1)).toBe('[27;2;13~')
    terminal?.feed('>m', 4)
    expect(shiftEnter()).toBe(true)
    expect(handler?.(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(true)
  })

  it('only watches the mode switches: xterm’s own handlers still get every one of them', () => {
    create()
    const terminal = terminals[0]
    const reached: string[] = []
    for (const key of ['?h', '?l', '>m']) {
      terminal?.parser.registerCsiHandler({ prefix: key.slice(0, 1), final: key.slice(1) }, () => {
        reached.push(key)
        return false
      })
    }
    terminal?.feed('?h', 9001)
    terminal?.feed('?l', 9001)
    terminal?.feed('>m', 4, 2)
    expect(reached).toEqual(['?h', '?l', '>m'])
  })

})

describe('xtermKit window chords', () => {
  /** Whether xterm keeps the key for the CLI; false leaves it to the app. */
  const press = (code: string, init: KeyboardEventInit = {}): boolean | undefined =>
    terminals[0]?.keyHandler?.(new KeyboardEvent('keydown', { code, ...init }))

  it('leaves Ctrl+Shift+K, Ctrl+Tab and Ctrl+Shift+Tab to the app', () => {
    create()
    expect(press('KeyK', { key: 'K', ctrlKey: true, shiftKey: true })).toBe(false)
    expect(press('Tab', { key: 'Tab', ctrlKey: true })).toBe(false)
    expect(press('Tab', { key: 'Tab', ctrlKey: true, shiftKey: true })).toBe(false)
  })

  it('hands Ctrl+K, Ctrl+C, Escape, Tab and a window-scoped chord to the CLI', () => {
    create()
    expect(press('KeyK', { key: 'k', ctrlKey: true })).toBe(true)
    expect(press('KeyC', { key: 'c', ctrlKey: true })).toBe(true)
    expect(press('Escape', { key: 'Escape' })).toBe(true)
    expect(press('Tab', { key: 'Tab' })).toBe(true)
    expect(press('Comma', { key: ',', ctrlKey: true })).toBe(true)
  })

  it('leaves every Cmd combination to the app, bound or not', () => {
    create()
    for (const [code, key] of [['KeyK', 'k'], ['KeyJ', 'j'], ['KeyC', 'c'], ['Slash', '/'], ['ArrowLeft', 'ArrowLeft']]) {
      expect(press(code, { key, metaKey: true }), key).toBe(false)
    }
  })

  it('follows a rebinding while the terminal is open', () => {
    create()
    bindings = resolveBindings(toSavedKeymap({ 'agentTabs.next': [keyChord('J', { ctrl: true, alt: true })] }), 'other')
    expect(press('KeyJ', { key: 'j', ctrlKey: true, altKey: true })).toBe(false)
    expect(press('Tab', { key: 'Tab', ctrlKey: true })).toBe(true)
  })
})

describe('xtermKit title', () => {
  it('hands on the title the terminal reports until the subscription is stopped', () => {
    const view = create()
    const heard: string[] = []
    const stop = view.onTitleChange((title) => heard.push(title))
    terminals[0]?.setTitle('Skitarii · work')
    stop()
    terminals[0]?.setTitle('later')
    expect(heard).toEqual(['Skitarii · work'])
  })
})

const SAM: PrivacyContext = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }

/** Prints `data` and waits until the screen shows it and has been swept. */
async function print(data: string): Promise<void> {
  terminals[0]!.write(data)
  await new Promise<void>((done) => terminals[0]!.screen.write('', done))
  await settled()
}

const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0))

/** The covers on the screen now, as the buffer line, first cell and width of each. */
const covered = (): (number | undefined)[][] =>
  terminals[0]!.decorations.filter(({ disposed }) => !disposed).map(({ options: { marker, x, width } }) => [marker.line, x, width])

/** Opens a terminal of `cols` by `rows` with private-details mode on for Sam. */
function openPrivate({ cols, rows }: TerminalSize = { cols: 80, rows: 24 }): TerminalView {
  const view = create()
  const terminal = terminals[0]!
  Object.assign(terminal, { cols, rows })
  terminal.screen.resize(cols, rows)
  view.setPrivate(SAM)
  return view
}

/** Presses the mouse over a cell of the visible rows; answers whether xterm would have heard of it. */
function press(column: number, row: number, init: MouseEventInit = {}): boolean {
  let heard = false
  const listener = (): void => void (heard = true)
  const screen = host.querySelector('.xterm-screen')!
  screen.addEventListener('mousedown', listener)
  const at = { clientX: (column + 0.5) * CELL.width, clientY: (row + 0.5) * CELL.height }
  screen.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...at, ...init }))
  screen.removeEventListener('mousedown', listener)
  return heard
}

/** Presses a key; answers whether it goes on to the CLI. */
const key = (name: string, init: KeyboardEventInit = {}, type = 'keydown'): boolean =>
  terminals[0]!.keyHandler!(new KeyboardEvent(type, { key: name, cancelable: true, ...init }))

describe('xtermKit private details', () => {
  it('covers the cells of a home path with one opaque top-layer decoration, and keeps it over later renders', async () => {
    openPrivate()
    await print('ls /Users/sam/code')
    terminals[0]!.render()
    await settled()
    expect(covered()).toEqual([[0, 3, 15]])
    expect(terminals[0]!.decorations).toHaveLength(1)
    const [cover] = terminals[0]!.decorations
    expect(cover!.options).toMatchObject({ layer: 'top', backgroundColor: '#797165', foregroundColor: '#797165' })
    expect(cover!.render().style.backgroundColor).toBe('rgb(121, 113, 101)')
  })

  it('covers with the theme’s --faint color', async () => {
    document.documentElement.style.setProperty('--faint', '#857a6d')
    openPrivate()
    await print('sam@ex.com')
    document.documentElement.style.removeProperty('--faint')
    expect(terminals[0]!.decorations[0]!.options.backgroundColor).toBe('#857a6d')
  })

  it('covers an email, a key and a user name, each with one decoration over its cells', async () => {
    openPrivate()
    await print(`mail a@ex.com\r\nkey ghp_${'a1'.repeat(10)}\r\nby sam`)
    expect(covered()).toEqual([
      [0, 5, 8],
      [1, 4, 24],
      [2, 3, 3]
    ])
  })

})

describe('xtermKit private details switched on and off', () => {
  it('covers what was on the screen before the mode was turned on, and uncovers everything when it is turned off', async () => {
    const view = create()
    await print('a@ex.com b@ex.com')
    expect(covered()).toEqual([])
    view.setPrivate(SAM)
    expect(covered()).toEqual([
      [0, 0, 8],
      [0, 9, 8]
    ])
    view.setPrivate(null)
    expect(covered()).toEqual([])
    await print(' c@ex.com')
    terminals[0]!.render()
    await settled()
    expect(covered()).toEqual([])
  })

  it('uncovers everything when the terminal is disposed', async () => {
    const view = openPrivate()
    await print('a@ex.com')
    view.dispose()
    expect(covered()).toEqual([])
  })
})

describe('xtermKit private details on the rendered screen', () => {
  it('finds an email with a color change inside it', async () => {
    openPrivate()
    await print('to d@\x1b[31mex\x1b[0m.com now')
    expect(covered()).toEqual([[0, 3, 8]])
  })

  it('finds a path wrapped over two rows, and covers its part of each', async () => {
    openPrivate({ cols: 20, rows: 5 })
    await print('cd /Users/sam/code/project here')
    expect(covered()).toEqual([
      [0, 3, 17],
      [1, 0, 6]
    ])
  })

  it('counts cells, not characters: wide and combined characters before a detail', async () => {
    openPrivate()
    await print('日本 e\u0301 a@ex.com')
    expect(covered()).toEqual([[0, 7, 8]])
  })

  it('covers the whole row when the search gives up', async () => {
    const view = create()
    await print('first\r\n\r\nlast one')
    view.setPrivate({
      homeDir: '/Users/sam',
      get userName(): string {
        throw new RangeError('Maximum call stack size exceeded')
      }
    })
    expect(covered()).toEqual([
      [0, 0, 5],
      [2, 0, 8]
    ])
  })

  it('covers every row while it is unknown whose details to hide, and only the details once it is known', async () => {
    const view = create()
    view.setPrivate('unknown')
    await print('plain\r\na@ex.com')
    expect(covered()).toEqual([
      [0, 0, 5],
      [1, 0, 8]
    ])
    view.setPrivate(SAM)
    expect(covered()).toEqual([[1, 0, 8]])
  })
})

describe('xtermKit private details as the screen changes', () => {
  it('disposes a cover scrolled out of view, and covers it again when it is scrolled back', async () => {
    openPrivate({ cols: 40, rows: 3 })
    await print('a@ex.com\r\n')
    expect(covered()).toEqual([[0, 0, 8]])
    await print('1\r\n2\r\n3\r\n')
    expect(covered()).toEqual([])
    terminals[0]!.screen.scrollLines(-2)
    await settled()
    expect(covered()).toEqual([[0, 0, 8]])
  })

  it('keeps a cover on its row as rows are added below it', async () => {
    openPrivate({ cols: 40, rows: 3 })
    await print('\r\na@ex.com\r\n')
    const [cover] = terminals[0]!.decorations
    await print('more\r\n')
    expect(terminals[0]!.buffer.active.viewportY).toBe(1)
    expect(covered()).toEqual([[1, 0, 8]])
    expect(cover!.disposed).toBe(false)
  })

  it('takes a cover away when the CLI overwrites the detail', async () => {
    openPrivate()
    await print('a@ex.com')
    await print('\r\x1b[2Kdone')
    expect(covered()).toEqual([])
  })

  it('covers the alternate screen on its own, and the normal one again after it', async () => {
    openPrivate()
    await print('a@ex.com')
    await print('\x1b[?1049h\x1b[2;1Hxx b@ex.com')
    expect(covered()).toEqual([[1, 3, 8]])
    await print('\x1b[?1049l')
    expect(covered()).toEqual([[0, 0, 8]])
  })
})

describe('xtermKit covers on the alternate screen, where xterm hides a decoration’s element and no longer moves it', () => {
  /** Where the element of the one live cover is drawn, once xterm has rendered it hidden. */
  const drawn = (): Partial<CSSStyleDeclaration> => {
    const { display, top, left, width, height } = terminals[0]!.decorations.find(({ disposed }) => !disposed)!.render('none').style
    return { display, top, left, width, height }
  }

  it('shows the element over the cover’s cells, so that nothing of the letters drawn under it is left', async () => {
    openPrivate({ cols: 80, rows: 20 })
    await print('\x1b[?1049h\x1b[5;1Hxx b@ex.com')
    expect(covered()).toEqual([[4, 3, 8]])
    expect(drawn()).toEqual({ display: 'block', top: '20%', left: '3.75%', width: '10%', height: '5%' })
  })

  it('moves the element with its row as a line above it is deleted, and places it again after a resize', async () => {
    openPrivate({ cols: 80, rows: 20 })
    await print('\x1b[?1049h\x1b[5;1Hxx b@ex.com\x1b[1;1H\x1b[M')
    expect(covered()).toEqual([[3, 3, 8]])
    expect(drawn()).toMatchObject({ display: 'block', top: '15%' })
    Object.assign(terminals[0]!, { cols: 40, rows: 10 })
    terminals[0]!.screen.resize(40, 10)
    await settled()
    expect(drawn()).toEqual({ display: 'block', top: '30%', left: '7.5%', width: '20%', height: '10%' })
  })

  it('leaves the element to xterm on the normal screen, shown or scrolled out of view', async () => {
    openPrivate()
    await print('a@ex.com')
    const [cover] = terminals[0]!.decorations
    expect(cover!.render('block').style).toMatchObject({ display: 'block', top: '', left: '', width: '', height: '' })
    expect(cover!.render('none').style).toMatchObject({ display: 'none', top: '' })
  })
})

describe('xtermKit cursor on a covered cell', () => {
  const LIGHT = { background: '#faf7f1', cursor: '#8a5a1c', cursorAccent: '#faf7f1' }

  it('draws the block cursor’s character in the cursor’s own color while it is on a covered cell, and as the theme says once it has left', async () => {
    const view = openPrivate()
    await print('to sam@ex.com ok')
    expect(terminals[0]!.options.theme).toBe(THEME)
    await print('\x1b[1;6H')
    // The theme names no cursor color, so it is xterm's own.
    expect(terminals[0]!.options.theme).toEqual({ ...THEME, cursor: '#ffffff', cursorAccent: '#ffffff' })
    view.setTheme({ theme: LIGHT, minimumContrast: 4.5 })
    expect(terminals[0]!.options.theme).toEqual({ ...LIGHT, cursorAccent: '#8a5a1c' })
    await print('\x1b[1;1H')
    expect(terminals[0]!.options.theme).toBe(LIGHT)
  })

  it('counts a cursor past the last column as on the last, where xterm draws it', async () => {
    openPrivate()
    await print(`${'x'.repeat(69)} sam@ex.com`)
    expect(terminals[0]!.buffer.active.cursorX).toBe(80)
    expect(terminals[0]!.options.theme).toMatchObject({ cursorAccent: '#ffffff' })
  })

  it('gives the theme’s cursor back when the mode is turned off with the cursor on a covered cell', async () => {
    const view = openPrivate()
    await print('sam@ex.com\x1b[1;2H')
    expect(terminals[0]!.options.theme).not.toBe(THEME)
    view.setPrivate(null)
    expect(terminals[0]!.options.theme).toBe(THEME)
  })
})

describe('xtermKit revealing private details', () => {
  it('reveals the clicked detail only, and Esc hides it again without reaching the CLI', async () => {
    openPrivate()
    await print('a@ex.com b@ex.com')
    log = []
    expect(press(9, 0)).toBe(false)
    expect(covered()).toEqual([[0, 0, 8]])
    expect(log).toEqual(['focus'])
    await print('\r\nmore')
    expect(covered()).toEqual([[0, 0, 8]])

    expect(key('Escape')).toBe(false)
    expect(covered()).toHaveLength(2)
    expect(terminals[0]!.inputs).toEqual([])
  })

  it('sends Esc to the CLI when nothing is revealed, before a reveal and after it was hidden', async () => {
    openPrivate()
    await print('a@ex.com')
    expect(key('Escape')).toBe(true)
    press(0, 0)
    expect(key('Escape')).toBe(false)
    expect(key('Escape')).toBe(true)
  })

  it('hides on a plain Esc press only', async () => {
    openPrivate()
    await print('a@ex.com')
    press(0, 0)
    expect(key('Escape', {}, 'keyup')).toBe(true)
    expect(key('Escape', { altKey: true })).toBe(true)
    expect(key('a')).toBe(true)
    expect(covered()).toEqual([])
  })
})

describe('xtermKit Esc while the revealed detail is not on the visible rows', () => {
  it('sends Esc to the CLI once the revealed detail has scrolled away, and covers it again when it is scrolled back', async () => {
    openPrivate({ cols: 40, rows: 3 })
    await print('a@ex.com\r\n')
    press(0, 0)
    expect(covered()).toEqual([])
    await print('1\r\n2\r\n3\r\n')
    expect(key('Escape')).toBe(true)
    terminals[0]!.screen.scrollLines(-3)
    await settled()
    expect(covered()).toEqual([[0, 0, 8]])
  })

  it('sends Esc to the CLI once the CLI has overwritten the revealed detail, and covers it when it is printed again', async () => {
    openPrivate()
    await print('a@ex.com b@ex.com')
    press(0, 0)
    await print('\r\x1b[2Kgone b@ex.com')
    expect(key('Escape')).toBe(true)
    await print('\r\na@ex.com')
    expect(covered()).toEqual([
      [0, 5, 8],
      [1, 0, 8]
    ])
  })

  it('sends Esc to the CLI on the alternate screen when the detail was revealed on the normal one', async () => {
    openPrivate()
    await print('a@ex.com')
    press(0, 0)
    await print('\x1b[?1049h\x1b[Hb@ex.com')
    expect(key('Escape')).toBe(true)
    await print('\x1b[?1049l')
    expect(covered()).toEqual([[0, 0, 8]])
  })

  it('keeps Esc from the CLI while any revealed detail is on the visible rows, and hides all of them', async () => {
    openPrivate({ cols: 40, rows: 3 })
    await print('a@ex.com\r\n')
    press(0, 0)
    await print('1\r\n2\r\nb@ex.com')
    press(0, 2)
    expect(covered()).toEqual([])
    expect(key('Escape')).toBe(false)
    expect(covered()).toEqual([[3, 0, 8]])
    expect(key('Escape')).toBe(true)
    terminals[0]!.screen.scrollLines(-3)
    await settled()
    expect(covered()).toEqual([[0, 0, 8]])
  })
})

describe('xtermKit clicks on private details', () => {
  it('reveals every row of a wrapped detail at once', async () => {
    openPrivate({ cols: 20, rows: 5 })
    await print('cd /Users/sam/code/project here')
    press(2, 1)
    expect(covered()).toEqual([])
  })

  it('leaves to xterm a click beside a cover, one with another button or with a link’s key, and any while off', async () => {
    const view = openPrivate()
    await print('x a@ex.com')
    expect(press(0, 0)).toBe(true)
    expect(press(2, 0, { button: 2 })).toBe(true)
    expect(press(2, 0, { ctrlKey: true })).toBe(true)
    expect(press(2, 0, { metaKey: true })).toBe(true)
    expect(covered()).toHaveLength(1)
    view.setPrivate(null)
    expect(press(2, 0)).toBe(true)
  })

  it('forgets what was revealed when the mode is turned off and on', async () => {
    const view = openPrivate()
    await print('a@ex.com')
    press(0, 0)
    view.setPrivate(null)
    view.setPrivate(SAM)
    expect(covered()).toEqual([[0, 0, 8]])
  })
})

describe('xtermKit private details on rows whose wrap flags are wrong', () => {
  const KEY = `ghp_${'a1B2c3D4'.repeat(3)}`
  /** The key wraps at column 40; the line feed from the first row then clears the flag of the second. */
  const SPLIT_KEY = `\x1b[H${'x'.repeat(30)} ${KEY}\x1b[1;1H\n`

  it('reveals a key on both of its rows at one click, keeps it revealed as it is redrawn, and Esc hides both', async () => {
    openPrivate({ cols: 40, rows: 10 })
    await print(SPLIT_KEY)
    expect(terminals[0]!.buffer.active.getLine(1)!.isWrapped).toBe(false)
    expect(covered()).toEqual([[0, 31, 9], [1, 0, 19]])
    expect(press(3, 1)).toBe(false)
    expect(covered()).toEqual([])
    await print(SPLIT_KEY)
    expect(covered()).toEqual([])

    expect(key('Escape')).toBe(false)
    expect(covered()).toEqual([[0, 31, 9], [1, 0, 19]])
    expect(terminals[0]!.inputs).toEqual([])
    await print(SPLIT_KEY)
    expect(covered()).toEqual([[0, 31, 9], [1, 0, 19]])
    expect(key('Escape')).toBe(true)
  })

  it('covers what two searches found as one: a click on either row reveals all of it, and Esc hides it', async () => {
    openPrivate({ cols: 40, rows: 10 })
    // The second row keeps its flag: with the row above it reads `bobsam@ex.com`, on its own `sam@ex.com`.
    const drawn = `\x1b[H${'x'.repeat(60)}\x1b[1;1H${'='.repeat(37)}bob\x1b[2;1Hsam@ex.com\x1b[K`
    await print(drawn)
    expect(terminals[0]!.buffer.active.getLine(1)!.isWrapped).toBe(true)
    expect(covered()).toEqual([[0, 37, 3], [1, 0, 10]])
    expect(press(8, 1)).toBe(false)
    expect(covered()).toEqual([])
    await print(drawn)
    expect(covered()).toEqual([])
    expect(key('Escape')).toBe(false)
    expect(covered()).toEqual([[0, 37, 3], [1, 0, 10]])
    expect(terminals[0]!.inputs).toEqual([])
  })
})

describe.each([['normal', ''], ['alternate', '\x1b[?1049h']] as const)('xtermKit Esc on the %s screen after the pane was narrowed', (screen, enter) => {
  /** Only the normal screen wraps its lines again, but for the cursor's; the alternate one keeps what a narrower pane no longer shows. */
  const reflows = screen === 'normal'

  /** The covers from the first row down: one that stays is kept as it is, so a new one above it comes after it. */
  const shown = (): (number | undefined)[][] => covered().sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!)

  async function narrow(cols: number): Promise<void> {
    Object.assign(terminals[0]!, { cols })
    terminals[0]!.screen.resize(cols, 10)
    await settled()
  }

  it('keeps Esc from the CLI only while the revealed detail is on the columns the screen shows', async () => {
    openPrivate({ cols: 40, rows: 10 })
    await print(`${enter}${'-'.repeat(8)} a@ex.com${' '.repeat(12)}b@ex.com\r\n`)
    expect(shown()).toEqual([[0, 9, 8], [0, 29, 8]])
    press(30, 0)
    expect(shown()).toEqual([[0, 9, 8]])
    await narrow(25)
    // Wrapped onto the second row, where it is still shown; or past the last column, where it is not.
    expect(key('Escape')).toBe(!reflows)
    expect(shown()).toEqual(reflows ? [[0, 9, 8], [1, 4, 8]] : [[0, 9, 8]])
    await narrow(40)
    expect(shown()).toEqual([[0, 9, 8], [0, 29, 8]])
    expect(key('Escape')).toBe(true)
  })

  it('hides a revealed detail that the narrowed screen still shows, and keeps that Esc from the CLI', async () => {
    openPrivate({ cols: 40, rows: 10 })
    await print(`${enter}${'-'.repeat(8)} a@ex.com${' '.repeat(12)}b@ex.com\r\n`)
    press(10, 0)
    await narrow(25)
    expect(shown()).toEqual(reflows ? [[1, 4, 8]] : [])
    expect(key('Escape')).toBe(false)
    expect(shown()).toEqual(reflows ? [[0, 9, 8], [1, 4, 8]] : [[0, 9, 8]])
    expect(terminals[0]!.inputs).toEqual([])
  })
})
