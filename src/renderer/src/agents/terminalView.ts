/**
 * What a chat's pane needs of a terminal emulator: xterm in the app (`xtermKit.ts`), a fake in tests, since
 * xterm needs a canvas and layout that jsdom does not have.
 */
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import type { TerminalLook } from './terminalTheme'

/** A grid size in whole cells. */
export interface TerminalSize {
  cols: number
  rows: number
}

export interface TerminalViewOptions extends TerminalLook {
  /** Whose details to cover from the first paint on. */
  privacy: TerminalPrivacy
  fontFamily: string
  /** Whether the app takes this key instead of the CLI; asked on every key, so it follows a rebinding. */
  windowChord(event: KeyboardEvent): boolean
}

/** Whose details a terminal covers: nobody's (null), or every line while it is `unknown` whose they are. */
export type TerminalPrivacy = PrivacyContext | 'unknown' | null

/** One terminal emulator mounted in a pane's host element. */
export interface TerminalView {
  /** Puts what the CLI printed (or main's snapshot of its screen) on the screen. */
  write(data: string): void
  /** Subscribes to what the person types or pastes, as the CLI should get it; returns the unsubscribe function. */
  onInput(listener: (data: string) => void): () => void
  /** Fits the grid to the host element and answers its size; null while the host has no size to fit. */
  /** Subscribes to the title the CLI sets (OSC 0 or 2), raw as xterm reports it; returns the unsubscribe function. */
  onTitleChange(listener: (title: string) => void): () => void
  fit(): TerminalSize | null
  /** Repaints what is on the screen, and all that follows, in another look. */
  setTheme(look: TerminalLook): void
  focus(): void
  /** Covers private details on the screen until they are clicked, or uncovers everything (null). */
  setPrivate(privacy: TerminalPrivacy): void
  /** Unmounts the emulator and frees what it holds (its WebGL context). */
  dispose(): void
}

export interface TerminalKit {
  create(host: HTMLElement, options: TerminalViewOptions): TerminalView
  /** Calls `onChange` when the element's size changes; returns the function that stops watching. */
  observeSize(element: HTMLElement, onChange: () => void): () => void
}
