/**
 * Private-details mode in a terminal: covers the emails, keys, home paths and names on the visible rows with xterm
 * decorations, since xterm draws on a canvas that no DOM highlight reaches. The rendered screen is searched, never the
 * raw output, so a color change inside a detail hides nothing from the search, and a wrapped line is searched as one.
 *
 * Each sweep runs in a microtask after what changed the screen, so a detail is covered before the frame that would
 * have drawn it. A line that cannot be searched, or has no known person to search for, is covered whole.
 */
import type { IBuffer, IBufferCell, IBufferLine, IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm'
import { findPrivateDetails } from '../../../shared/privacy/privateDetails'
import type { TerminalPrivacy } from './terminalView'

/** What the covers use of xterm's `Terminal`. */
export type CoveredTerminal = Pick<
  Terminal,
  'cols' | 'rows' | 'buffer' | 'registerMarker' | 'registerDecoration' | 'onWriteParsed' | 'onScroll' | 'onResize' | 'onRender' | 'focus'
>

/** Cells of one row to cover. */
interface Cover {
  line: number
  x: number
  width: number
  /** The whole detail, which may go on in other rows; a click reveals it wherever this terminal shows it. */
  words: string
}

/** A cover xterm draws; its marker moves with the row. */
interface DrawnCover {
  marker: IMarker
  decoration: IDecoration | undefined
  x: number
  width: number
  color: string
}

/** A row of a line that may be wrapped over several: its text is at `start` in the line's. */
interface Row {
  line: number
  start: number
  text: string
  /** The row above surely ended its own line, though this row is still flagged as its next. */
  apart: boolean
}

interface Range {
  start: number
  end: number
}

interface TerminalCovers {
  setPrivate(privacy: TerminalPrivacy): void
  /** Covers what was revealed again; true when a revealed detail was on the visible rows. */
  hide(): boolean
  dispose(): void
}

/**
 * The rows near the visible ones that are searched from each row's edge. A row keeps its wrap flag when the CLI
 * overwrites it or the row above, so a full row above a detail may or may not be the start of its line: the screen
 * looks the same either way. So every run of up to this many rows of a line is searched by itself as well, which finds
 * any detail that lies within that many rows, whatever is left of the line around it: one that starts at a row's edge
 * may be EDGE_ROWS × columns long.
 */
const EDGE_ROWS = 4

/**
 * Whether `above` surely ended its line: xterm fills a row to its last cell before it wraps, except before a wide
 * character that no longer fit there.
 */
function endsLine(above: IBufferLine, below: IBufferLine, cell: IBufferCell): boolean {
  const last = above.getCell(above.length - 1, cell)
  if (last === undefined || last.getChars() !== '' || last.getWidth() === 0) return false
  return below.getCell(0, cell)?.getWidth() !== 2
}

/**
 * The rows of the unwrapped line that `line` is a part of. Past the last row of a full buffer xterm answers its first
 * rows again, so the end of the buffer ends the line too.
 */
function rowsAround(buffer: IBuffer, line: number): Row[] {
  let first = line
  while (first > 0 && buffer.getLine(first)?.isWrapped === true) first--
  const rows: Row[] = []
  const cell = buffer.getNullCell()
  let start = 0
  let above: IBufferLine | undefined
  for (let at = first; at < buffer.length; at++) {
    const cells = buffer.getLine(at)
    if (at > first && cells?.isWrapped !== true) break
    const text = cells?.translateToString(true) ?? ''
    rows.push({ line: at, start, text, apart: above !== undefined && cells !== undefined && endsLine(above, cells, cell) })
    start += text.length
    above = cells
  }
  return rows
}

type Run = [first: number, last: number]

/** The parts of a line's rows, by index, that no join known to be stale runs through. */
function partsOf(rows: readonly Row[]): Run[] {
  const parts: Run[] = []
  let first = 0
  for (let at = 1; at <= rows.length; at++) {
    if (at < rows.length && !rows[at]!.apart) continue
    parts.push([first, at - 1])
    first = at
  }
  return parts
}

/** The runs of up to EDGE_ROWS rows of the part `first` to `last` that hold a row from `shown.first` to `shown.last`. */
function edgeRuns([first, last]: Run, shown: { first: number; last: number }): Run[] {
  const runs: Run[] = []
  for (let from = Math.max(first, shown.first - EDGE_ROWS + 1); from <= Math.min(last, shown.last); from++) {
    const end = Math.min(last, from + EDGE_ROWS - 1)
    for (let to = Math.max(from, shown.first); to <= end; to++) runs.push([from, to])
  }
  return runs
}

/**
 * The runs of a line's rows to search, by index: the whole line, each part of it between stale joins that shows on the
 * lines from `top` to before `bottom`, and the short runs of those parts from each row's edge.
 */
function runsOf(rows: readonly Row[], top: number, bottom: number): Run[] {
  const shown = { first: Math.max(top - rows[0]!.line, 0), last: Math.min(bottom - 1 - rows[0]!.line, rows.length - 1) }
  const runs = new Map<string, Run>([['0 ' + (rows.length - 1), [0, rows.length - 1]]])
  for (const part of partsOf(rows)) {
    if (part[1] < shown.first || part[0] > shown.last) continue
    for (const run of [part, ...edgeRuns(part, shown)]) runs.set(run.join(' '), run)
  }
  return [...runs.values()]
}

/** `ranges` in order, with those that overlap or touch as one, so that a cell has one cover. */
function merged(ranges: Range[]): Range[] {
  const all: Range[] = []
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const last = all.at(-1)
    if (last !== undefined && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else all.push({ ...range })
  }
  return all
}


/** The cells that show `range` of a row's text: a wide character takes two, a combined one holds several code units. */
function cellsOf(buffer: IBuffer, line: number, range: Range): Pick<Cover, 'x' | 'width'> {
  const cells = buffer.getLine(line)
  let from = -1
  let x = 0
  for (let at = 0; at < range.end; ) {
    const cell = cells?.getCell(x)
    at += cell?.getChars().length || 1
    if (from === -1 && at > range.start) from = x
    x += cell?.getWidth() || 1
  }
  return { x: from, width: x - from }
}

/** What to cover in a line: all of it when it cannot be searched. */
function privateRanges(text: string, privacy: Exclude<TerminalPrivacy, null>): readonly Range[] {
  if (text.trim() === '') return []
  const whole = [{ start: 0, end: text.length }]
  if (privacy === 'unknown') return whole
  try {
    return findPrivateDetails(text, privacy)
  } catch {
    // The engine gives up on a run of several MB.
    return whole
  }
}

/** The parts of `rows` between lines `top` and `bottom` that show `range` of their line. */
function coversOf(buffer: IBuffer, rows: readonly Row[], range: Range, view: { top: number; bottom: number; words: string }): Cover[] {
  const covers: Cover[] = []
  for (const { line, start, text } of rows) {
    const part = { start: Math.max(range.start - start, 0), end: Math.min(range.end - start, text.length) }
    if (line >= view.top && line < view.bottom && part.start < part.end) {
      covers.push({ line, ...cellsOf(buffer, line, part), words: view.words })
    }
  }
  return covers
}

const keyOf = (line: number, { x, width }: Pick<Cover, 'x' | 'width'>, color: string): string => `${line} ${x} ${width} ${color}`

function draw(terminal: CoveredTerminal, { line, x, width }: Cover, color: string): DrawnCover {
  const { baseY, cursorY } = terminal.buffer.active
  const marker = terminal.registerMarker(line - baseY - cursorY)
  // The letters take the cover's color too: the cell's background alone would leave them readable.
  const decoration = terminal.registerDecoration({ marker, x, width, backgroundColor: color, foregroundColor: color, layer: 'top' })
  decoration?.onRender((element) => {
    // Over an emoji, which keeps its own colors.
    element.style.backgroundColor = color
    element.style.cursor = 'pointer'
  })
  return { marker, decoration, x, width, color }
}

/** The decoration first: xterm finds it by its marker's line, which a disposed marker no longer has. */
function erase({ marker, decoration }: DrawnCover): void {
  decoration?.dispose()
  marker.dispose()
}

/** The covers on a terminal's visible rows, and the details revealed in it. */
class Covers {
  private readonly revealed = new Set<string>()
  private covers: Cover[] = []
  private drawn: DrawnCover[] = []
  /** What the last sweep found in each text it searched, so that unchanged rows are not searched again. */
  private found = new Map<string, readonly Range[]>()
  /** Whether the last search met a revealed detail on the visible rows. */
  private revealedShown = false

  constructor(
    private readonly terminal: CoveredTerminal,
    private readonly color: () => string
  ) {}

  /** Covers what the visible rows show now; a cover that is still right stays as it is. */
  sweep(privacy: Exclude<TerminalPrivacy, null>): void {
    this.covers = this.find(privacy)
    const color = this.covers.length > 0 ? this.color() : ''
    const missing = new Map(this.covers.map((cover) => [keyOf(cover.line, cover, color), cover]))
    this.drawn = this.drawn.filter((drawn) => {
      const kept = missing.delete(keyOf(drawn.marker.line, drawn, drawn.color))
      if (!kept) erase(drawn)
      return kept
    })
    for (const cover of missing.values()) this.drawn.push(draw(this.terminal, cover, color))
  }

  /** What to cover in the line of `rows`, at its joined text's positions, searching each text once. */
  private rangesIn(rows: readonly Row[], text: string, view: { top: number; bottom: number; privacy: Exclude<TerminalPrivacy, null>; found: Map<string, readonly Range[]> }): Range[] {
    const finds: Range[] = []
    for (const [first, last] of runsOf(rows, view.top, view.bottom)) {
      const from = rows[first]!.start
      const part = text.slice(from, rows[last]!.start + rows[last]!.text.length)
      const ranges = view.found.get(part) ?? this.found.get(part) ?? privateRanges(part, view.privacy)
      view.found.set(part, ranges)
      for (const { start, end } of ranges) finds.push({ start: start + from, end: end + from })
    }
    return merged(finds)
  }

  private find(privacy: Exclude<TerminalPrivacy, null>): Cover[] {
    const buffer = this.terminal.buffer.active
    const top = buffer.viewportY
    const bottom = Math.min(top + this.terminal.rows, buffer.length)
    const found = new Map<string, readonly Range[]>()
    const covers: Cover[] = []
    this.revealedShown = false
    for (let line = top; line < bottom; ) {
      const rows = rowsAround(buffer, line)
      const text = rows.map((row) => row.text).join('')
      for (const range of this.rangesIn(rows, text, { top, bottom, privacy, found })) {
        const words = text.slice(range.start, range.end)
        const parts = coversOf(buffer, rows, range, { top, bottom, words })
        if (!this.revealed.has(words)) covers.push(...parts)
        else if (parts.length > 0) this.revealedShown = true
      }
      line = rows.at(-1)!.line + 1
    }
    this.found = found
    return covers
  }

  /** Reveals the detail covered at a cell; false when none is. */
  reveal(line: number, column: number): boolean {
    const cover = this.covers.find(({ line: at, x, width }) => at === line && column >= x && column < x + width)
    if (cover === undefined) return false
    this.revealed.add(cover.words)
    return true
  }

  /** Forgets what was revealed; true when the visible rows show any of it, which the screen is searched for now. */
  hide(privacy: Exclude<TerminalPrivacy, null>): boolean {
    if (this.revealed.size === 0) return false
    this.find(privacy)
    this.revealed.clear()
    return this.revealedShown
  }

  /** Erases every cover: the mode is off, or another screen buffer shows. */
  erase(): void {
    this.drawn.forEach(erase)
    this.drawn = []
    this.covers = []
  }

  /** Starts over, as for another person. */
  reset(): void {
    this.erase()
    this.revealed.clear()
    this.found.clear()
  }
}

/** The buffer line and column under the pointer. */
function cellAt(terminal: CoveredTerminal, host: HTMLElement, event: MouseEvent): [line: number, column: number] | null {
  const screen = host.querySelector('.xterm-screen')?.getBoundingClientRect()
  if (screen === undefined) return null
  const row = Math.floor(((event.clientY - screen.top) / screen.height) * terminal.rows)
  const column = Math.floor(((event.clientX - screen.left) / screen.width) * terminal.cols)
  return [terminal.buffer.active.viewportY + row, column]
}

/** Calls `changed` after anything that may change what the visible rows show, and `switched` as another screen buffer shows. */
function onScreenChange(terminal: CoveredTerminal, changed: () => void, switched: () => void): IDisposable[] {
  return [
    terminal.onWriteParsed(changed),
    terminal.onScroll(changed),
    terminal.onResize(changed),
    terminal.onRender(changed),
    terminal.buffer.onBufferChange(switched)
  ]
}

/** Covers private details in `terminal`, mounted in `host`, with the color `color` answers, while `setPrivate` has them covered. */
export function createTerminalCovers(terminal: CoveredTerminal, host: HTMLElement, color: () => string): TerminalCovers {
  const covers = new Covers(terminal, color)
  let privacy: TerminalPrivacy = null
  let subscriptions: IDisposable[] = []
  let queued = false
  const sweep = (): void => {
    queued = false
    if (privacy !== null) covers.sweep(privacy)
  }
  const queueSweep = (): void => {
    if (!queued) queueMicrotask(sweep)
    queued = true
  }
  // Decorations of one screen buffer would color the same lines of the other.
  const switchBuffer = (): void => {
    covers.erase()
    queueSweep()
  }
  // Before xterm hears of it: the click that reveals is no selection, and never the CLI's.
  const onMouseDown = (event: MouseEvent): void => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey) return
    const cell = cellAt(terminal, host, event)
    if (cell === null || !covers.reveal(...cell)) return
    event.preventDefault()
    event.stopPropagation()
    sweep()
    terminal.focus()
  }
  const setPrivate = (next: TerminalPrivacy): void => {
    for (const subscription of subscriptions) subscription.dispose()
    subscriptions = next === null ? [] : onScreenChange(terminal, queueSweep, switchBuffer)
    if (next === null) host.removeEventListener('mousedown', onMouseDown, true)
    else host.addEventListener('mousedown', onMouseDown, true)
    covers.reset()
    privacy = next
    sweep()
  }
  const hide = (): boolean => {
    const shown = privacy !== null && covers.hide(privacy)
    if (shown) sweep()
    return shown
  }
  return { setPrivate, hide, dispose: () => setPrivate(null) }
}

/**
 * Has Esc cover what is revealed again. The CLI never hears of an Esc that covered a detail on the visible rows; an Esc
 * pressed while none is there (none revealed, or scrolled away, or the screen changed) goes to `next` like every other key.
 */
export function hidesOnEscape(covers: Pick<TerminalCovers, 'hide'>, next: (event: KeyboardEvent) => boolean): (event: KeyboardEvent) => boolean {
  return (event) => {
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && !event.isComposing
    if (event.type !== 'keydown' || event.key !== 'Escape' || !plain || !covers.hide()) return next(event)
    event.preventDefault()
    event.stopPropagation()
    return false
  }
}
