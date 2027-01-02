/**
 * The chat pane's terminal emulator: `@xterm/xterm` 6 with the fit addon, the WebGL renderer, grapheme
 * widths, link opening and OSC 52 copy
 * (`docs/design/chat-shells.md`, "In the app's window"). See `inertStyles.ts` for how it keeps the production
 * CSP's `style-src 'self'` free of violations.
 */
import { ClipboardAddon } from '@xterm/addon-clipboard'
import type { IClipboardProvider } from '@xterm/addon-clipboard'
import { FitAddon } from '@xterm/addon-fit'
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes'
import { WebglAddon } from '@xterm/addon-webgl'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import type { IDisposable, IParser, ITerminalAddon, ITerminalOptions } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { withInertStyleElements } from './inertStyles'
import { createTerminalCovers, hidesOnEscape, type CoveredTerminal, type TerminalCovers } from './terminalCovers'
import { modifiedEnter, type KeyModes } from './terminalKeys'
import { rootTokens } from './terminalTheme'
import type { TerminalKit, TerminalSize, TerminalView, TerminalViewOptions } from './terminalView'
import { TERMINAL_COLOR } from '../../../shared/agents/terminalColors'
import { suppressTerminalQueryResponses } from '../../../shared/agents/terminalQueryResponses'

const FONT_SIZE = 13

type WindowChord = TerminalViewOptions['windowChord']

type CsiParams = readonly (number | number[])[]

/** What the kit uses of xterm's `Terminal`. */
interface XtermTerminal extends CoveredTerminal {
  /** What can change while the terminal is open. */
  readonly options: Pick<ITerminalOptions, 'theme' | 'minimumContrastRatio'>
  loadAddon(addon: ITerminalAddon): void
  open(parent: HTMLElement): void
  write(data: string): void
  onData(listener: (data: string) => void): IDisposable
  onTitleChange(listener: (title: string) => void): IDisposable
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void
  input(data: string, wasUserInput?: boolean): void
  readonly parser: Pick<IParser, 'registerCsiHandler' | 'registerDcsHandler'>
  dispose(): void
}

interface XtermFit extends ITerminalAddon {
  fit(): void
  proposeDimensions(): TerminalSize | undefined
}

interface XtermWebgl extends ITerminalAddon {
  onContextLoss(listener: () => void): IDisposable
}

/**
 * Whether xterm handles a key: never a Cmd combination, which stays the app menu's on macOS (Cmd+C and Cmd+V
 * through the Edit role, Cmd+W, Cmd+Q), nor a chord the app's keymap takes; Ctrl+C and every other key go to the CLI.
 */
function keyGoesToTerminal(event: KeyboardEvent, windowChord: WindowChord): boolean {
  return !event.metaKey && !windowChord(event)
}

/** Whether the click that activates a link was made with the key that asks for it: Ctrl, or Cmd on macOS. */
function opensLink(event: Pick<MouseEvent, 'ctrlKey' | 'metaKey'>): boolean {
  return event.ctrlKey || event.metaKey
}

/** The classes the kit builds on: xterm's in the app, fakes in its unit test. */
export interface XtermParts {
  Terminal: new (options: ITerminalOptions) => XtermTerminal
  FitAddon: new () => XtermFit
  WebglAddon: new () => XtermWebgl
  /** Grapheme-clustered Unicode widths, as OMP's layout counts them. */
  UnicodeGraphemesAddon: new () => ITerminalAddon
  /** Makes plain URLs in the output clickable. */
  WebLinksAddon: new (handler: (event: MouseEvent, uri: string) => void) => ITerminalAddon
  /** OSC 52: lets the CLI put text on the clipboard. */
  ClipboardAddon: new (base64: undefined, provider: IClipboardProvider) => ITerminalAddon
  /** Opens a link through the app's external-open path (which refuses anything but http, https and mailto). */
  openLink(url: string): void
  writeClipboard(text: string): Promise<void>
  ResizeObserver: new (callback: () => void) => { observe(target: Element): void; disconnect(): void }
}

/**
 * Loads a WebGL renderer into the terminal. A lost context that the browser does not restore (the addon waits
 * 3 s) ends that addon: it is disposed and a fresh one loaded, both with style elements inert, since disposing
 * puts xterm's DOM renderer back until the new addon replaces it.
 */
function loadWebgl(parts: XtermParts, terminal: XtermTerminal, doc: Document): void {
  const webgl = new parts.WebglAddon()
  const lost = webgl.onContextLoss(() => {
    lost.dispose()
    withInertStyleElements(doc, () => {
      webgl.dispose()
      loadWebgl(parts, terminal, doc)
    })
  })
  terminal.loadAddon(webgl)
}

/** Follows the keyboard modes the CLI switches on and off (`terminalKeys.ts`); xterm itself carries on with each sequence. */
function trackKeyModes(terminal: XtermTerminal): KeyModes {
  const modes: KeyModes = { win32: false, modifyOtherKeys: false }
  const has = (params: CsiParams, value: number): boolean => params.some((param) => param === value)
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
    modes.win32 ||= has(params, 9001)
    return false
  })
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
    modes.win32 &&= !has(params, 9001)
    return false
  })
  terminal.parser.registerCsiHandler({ prefix: '>', final: 'm' }, (params) => {
    // `CSI > 4 ; 2 m` sets level 2; `CSI > 4 m` (or level 0 or 1) resets it.
    if (params[0] === 4) {
      modes.modifyOtherKeys = params[1] === 2
    }
    return false
  })
  return modes
}

/** The addons every terminal gets besides fit and WebGL: grapheme widths, plain-URL links, and OSC 52 copy. */
function loadContentAddons(parts: XtermParts, terminal: XtermTerminal, activate: LinkActivate): void {
  terminal.loadAddon(new parts.UnicodeGraphemesAddon())
  terminal.loadAddon(new parts.WebLinksAddon(activate))
  // Write-only: a CLI can copy to the clipboard, never read what the person copied.
  terminal.loadAddon(new parts.ClipboardAddon(undefined, { readText: () => '', writeText: (_selection, text) => parts.writeClipboard(text) }))
}

/** Leaves the Cmd combinations and the app's own chords to the app, and sends a modified Enter the way the CLI's keyboard mode defines it. */
function keyHandler(terminal: XtermTerminal, modes: KeyModes, windowChord: WindowChord): (event: KeyboardEvent) => boolean {
  return (event) => {
    if (!keyGoesToTerminal(event, windowChord)) {
      return false
    }
    const sequence = modifiedEnter(event, modes)
    if (sequence === null) {
      return true
    }
    terminal.input(sequence, true)
    return false
  }
}

type LinkActivate = (event: MouseEvent, uri: string) => void

/** The color over a private detail: the theme's `--faint`, in the only form xterm takes; any other would cover nothing. */
function coverColor(doc: Document): string {
  const faint = rootTokens(doc)('--faint')
  return TERMINAL_COLOR.test(faint) ? faint : '#797165'
}

/**
 * The terminal as the pane's view of it. `shown` is the contrast its look asks for and whether details are covered:
 * xterm lifts a cell's text to that contrast against its background, a cover's text too, which it would make readable
 * again. So while anything is covered, or may be, no text is lifted (ratio 1), and the look's ratio comes back after.
 */
function viewOf(terminal: XtermTerminal, fit: XtermFit, covers: TerminalCovers, shown: { minimumContrast: number; covered: boolean }): TerminalView {
  const applyContrast = (): void => {
    terminal.options.minimumContrastRatio = shown.covered ? 1 : shown.minimumContrast
  }
  return {
    write: (data) => terminal.write(data),
    onInput: (listener) => {
      const subscription = terminal.onData(listener)
      return () => subscription.dispose()
    },
    onTitleChange: (listener) => {
      const subscription = terminal.onTitleChange(listener)
      return () => subscription.dispose()
    },
    fit: () => {
      const proposed = fit.proposeDimensions()
      // Undefined, or NaN, while the host is hidden or has not been laid out.
      if (proposed === undefined || !(proposed.cols > 0 && proposed.rows > 0)) {
        return null
      }
      fit.fit()
      return { cols: terminal.cols, rows: terminal.rows }
    },
    setTheme: ({ theme, minimumContrast }) => {
      shown.minimumContrast = minimumContrast
      applyContrast()
      terminal.options.theme = theme
    },
    focus: () => terminal.focus(),
    setPrivate: (privacy) => {
      shown.covered = privacy !== null
      // Before the covers when they come, after them when they go: no frame draws a cover's text lifted.
      if (shown.covered) applyContrast()
      covers.setPrivate(privacy)
      applyContrast()
    },
    dispose: () => {
      covers.dispose()
      terminal.dispose()
    }
  }
}

export function createXtermKit(parts: XtermParts): TerminalKit {
  const activate: LinkActivate = (event, uri) => {
    if (opensLink(event)) {
      parts.openLink(uri)
    }
  }
  return {
    create: (host, { theme, minimumContrast, privacy, fontFamily, windowChord }) => {
      const terminal = new parts.Terminal({
        theme,
        minimumContrastRatio: privacy === null ? minimumContrast : 1,
        fontFamily,
        fontSize: FONT_SIZE,
        // The grapheme addon's Unicode version is proposed API.
        allowProposedApi: true,
        // OSC 8 hyperlinks; http, https and mailto only.
        linkHandler: { activate, allowNonHttpProtocols: false }
      })
      const fit = new parts.FitAddon()
      terminal.loadAddon(fit)
      loadContentAddons(parts, terminal, activate)
      suppressTerminalQueryResponses(terminal.parser)
      const covers = createTerminalCovers(terminal, host, () => coverColor(host.ownerDocument))
      terminal.attachCustomKeyEventHandler(hidesOnEscape(covers, keyHandler(terminal, trackKeyModes(terminal), windowChord)))
      // Loaded before `open`, the addon sets its renderer as the terminal opens, so xterm never makes a DOM renderer.
      loadWebgl(parts, terminal, host.ownerDocument)
      withInertStyleElements(host.ownerDocument, () => terminal.open(host))
      covers.setPrivate(privacy)
      return viewOf(terminal, fit, covers, { minimumContrast, covered: privacy !== null })
    },
    observeSize: (element, onChange) => {
      const observer = new parts.ResizeObserver(onChange)
      observer.observe(element)
      return () => observer.disconnect()
    }
  }
}

export const xtermKit = createXtermKit({
  Terminal,
  FitAddon,
  WebglAddon,
  UnicodeGraphemesAddon,
  WebLinksAddon,
  ClipboardAddon,
  ResizeObserver: globalThis.ResizeObserver,
  openLink: (url) => void window.dm.openExternal(url),
  writeClipboard: (text) => navigator.clipboard.writeText(text)
})
