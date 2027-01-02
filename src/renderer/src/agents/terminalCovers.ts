/**
 * Private-details mode in a terminal: covers the emails, keys, home paths and names on the visible rows with xterm
 * decorations, since xterm draws on a canvas that no DOM highlight reaches. The rendered screen is searched, never the
 * raw output, so a color change inside a detail hides nothing from the search, and a wrapped line is searched as one.
 * Which rows are one line is read from the screen as well as from xterm's wrap flags: see EDGE_ROWS.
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

/** A row on or near the visible ones: its text is at `start` in the text of them all. */
interface Row {
  line: number
  start: number
  text: string
  /** Flagged as the next row of the line the row above is of. */
  wrapped: boolean
  /** The row above is full to its last cell, so it may go on in this row, whatever the flag says. */
  joined: boolean
}

interface Range {
  start: number
  end: number
}

export interface TerminalCovers {
  setPrivate(privacy: TerminalPrivacy): void
  /** Covers what was revealed again; true when a revealed detail was on the visible rows. */
  hide(): boolean
  dispose(): void
}

/**
 * How many rows a detail may take and still be found whatever the wrap flags say. xterm's flag proves nothing either
 * way: a row keeps it when the CLI overwrites that row or the one above (set, though nothing wraps), and loses it when
 * a line feed moves the cursor onto it (cleared, though the text still wraps). The screen looks the same each time. So
 * besides every flagged line, each run of up to this many rows is searched by itself, as long as every row of it but
 * the last is full to its last cell, which a wrap needs.
 *
 * What that guarantees, for a set flag and for a cleared one alike: a detail that lies within 8 rows is found, whatever
 * is left of other lines around it. From a row's edge that is 8 × columns characters, 640 at 80 columns; from the
 * middle of a row, what is left of that row and 7 more. A longer detail is found only where the flags are right.
 *
 * Measured with processor time, a one-character write with its sweep: into one line that fills 1,000 rows, about
 * 2.4 ms before and 2.8 ms now at 80 columns; on a screen of 24 full rows of 80, about 0.15 ms before and 0.3 ms now.
 */
const EDGE_ROWS = 8

/**
 * Whether `above` surely ended its line: xterm fills a row to its last cell before it wraps, except before a wide
 * character that no longer fit there. The last cell is the last of the `cols` the screen shows: a row of the alternate
 * screen keeps the cells it had before the pane was narrowed.
 */
function endsLine(above: IBufferLine, below: IBufferLine, cols: number, cell: IBufferCell): boolean {
  const last = above.getCell(cols - 1, cell)
  if (last === undefined || last.getChars() !== '' || last.getWidth() === 0) return false
  return below.getCell(0, cell)?.getWidth() !== 2
}

/** The lines from the first row of the line that `top` is a part of, or EDGE_ROWS - 1 rows above it, to as far below `bottom`. */
function linesNear(buffer: IBuffer, top: number, bottom: number): Run {
  let first = top
  while (first > 0 && buffer.getLine(first)?.isWrapped === true) first--
  // Past the last row of a full buffer xterm answers its first rows again, so the end of the buffer ends a line too.
  let end = bottom
  while (end < buffer.length && buffer.getLine(end)?.isWrapped === true) end++
  return [Math.min(first, Math.max(top - EDGE_ROWS + 1, 0)), Math.max(end, Math.min(bottom + EDGE_ROWS - 1, buffer.length)) - 1]
}

/**
 * The text of the `cols` cells the screen shows of a row, up to the last of them that holds anything. xterm would trim
 * by the whole row, and a row of the alternate screen keeps the cells it had before the pane was narrowed: with those
 * filled, the blank that a wide character leaves at the edge as it goes to the next row would read as a space, inside
 * the detail it is part of.
 */
function shownText(cells: IBufferLine, cols: number, cell: IBufferCell): string {
  if (cells.length <= cols) return cells.translateToString(true)
  let end = cols
  for (; end > 0; end--) {
    const last = cells.getCell(end - 1, cell)!
    if (last.getChars() !== '' || last.getWidth() === 0) break
  }
  return cells.translateToString(false, 0, end)
}

/**
 * The rows that may hold a part of what the lines from `top` to before `bottom` show, each with the text of the `cols`
 * cells the screen shows of it.
 */
function rowsNear(buffer: IBuffer, cols: number, [top, bottom]: Run): Row[] {
  const [first, last] = linesNear(buffer, top, bottom)
  const rows: Row[] = []
  const cell = buffer.getNullCell()
  let start = 0
  let above: IBufferLine | undefined
  for (let at = first; at <= last; at++) {
    const cells = buffer.getLine(at)
    const text = cells === undefined ? '' : shownText(cells, cols, cell)
    const below = above !== undefined && cells !== undefined
    rows.push({ line: at, start, text, wrapped: below && cells.isWrapped, joined: below && !endsLine(above!, cells, cols, cell) })
    start += text.length
    above = cells
  }
  return rows
}

type Run = [first: number, last: number]

/** The longest runs of `rows`, by index, in which each row after the first `goesOn`. */
function runsBy(rows: readonly Row[], goesOn: (row: Row) => boolean): Run[] {
  const runs: Run[] = []
  let first = 0
  for (let at = 1; at <= rows.length; at++) {
    if (at < rows.length && goesOn(rows[at]!)) continue
    runs.push([first, at - 1])
    first = at
  }
  return runs
}

/** The runs of up to EDGE_ROWS rows of the run `first` to `last` that hold a row from `shown[0]` to `shown[1]`. */
function edgeRuns([first, last]: Run, shown: Run): Run[] {
  const runs: Run[] = []
  for (let from = Math.max(first, shown[0] - EDGE_ROWS + 1); from <= Math.min(last, shown[1]); from++) {
    const end = Math.min(last, from + EDGE_ROWS - 1)
    for (let to = Math.max(from, shown[0]); to <= end; to++) runs.push([from, to])
  }
  return runs
}

/**
 * The runs of `rows` to search, by index, each of which holds a row from `shown[0]` to `shown[1]`: the flagged lines,
 * their parts between the rows that surely ended a line, and the short runs of rows that are full to their last cell.
 */
function runsOf(rows: readonly Row[], shown: Run): Run[] {
  const lines = runsBy(rows, (row) => row.wrapped)
  const parts = runsBy(rows, (row) => row.wrapped && row.joined)
  const short = runsBy(rows, (row) => row.joined).flatMap((run) => edgeRuns(run, shown))
  const runs = new Map<number, Run>()
  for (const run of [...lines, ...parts, ...short]) {
    if (run[1] >= shown[0] && run[0] <= shown[1]) runs.set(run[0] * rows.length + run[1], run)
  }
  return [...runs.values()]
}

/**
 * `ranges` in order, with those that overlap as one, so that a cell has one cover. Those that touch are one too, but
 * for where `apart` has their place: there the text of a row that ended its line meets the next row's.
 */
function merged(ranges: Range[], apart: ReadonlySet<number>): Range[] {
  const all: Range[] = []
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const last = all.at(-1)
    if (last !== undefined && (range.start < last.end || (range.start === last.end && !apart.has(range.start)))) {
      last.end = Math.max(last.end, range.end)
    } else all.push({ ...range })
  }
  return all
}

/**
 * The cells that show `range` of a row's text: a wide character takes two, a combined one holds several code units.
 * None is past the `cols` the screen shows, where a wide character at the edge has its second half.
 */
function cellsOf(cells: IBufferLine | undefined, range: Range, cols: number): Pick<Cover, 'x' | 'width'> {
  let from = -1
  let x = 0
  for (let at = 0; at < range.end; ) {
    const cell = cells?.getCell(x)
    at += cell?.getChars().length || 1
    if (from === -1 && at > range.start) from = x
    x += cell?.getWidth() || 1
  }
  return { x: from, width: Math.min(x, cols) - from }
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

/** The parts of `rows` between lines `top` and `bottom` that show `range` of their joined text, within the screen's `cols`. */
function coversOf(buffer: IBuffer, rows: readonly Row[], range: Range, view: { top: number; bottom: number; cols: number; words: string }): Cover[] {
  const covers: Cover[] = []
  for (const { line, start, text } of rows) {
    const part = { start: Math.max(range.start - start, 0), end: Math.min(range.end - start, text.length) }
    if (line >= view.top && line < view.bottom && part.start < part.end) {
      covers.push({ line, ...cellsOf(buffer.getLine(line), part, view.cols), words: view.words })
    }
  }
  return covers
}

const keyOf = (line: number, { x, width }: Pick<Cover, 'x' | 'width'>, color: string): string => `${line} ${x} ${width} ${color}`

/**
 * Shows a cover's element on the alternate screen, over the cells of `place` in the row its marker is on. xterm hides
 * the element there and no longer moves it, which leaves the cell's own colors to hide the letters: drawn in the
 * cover's color on the cover's color, they still differ from it by a level where their edges are smoothed, enough to
 * read them from a screenshot. The element is laid over `.xterm-screen`, which is as large as the rows and columns.
 */
function showOnAlternateScreen(terminal: CoveredTerminal, marker: IMarker, place: Pick<Cover, 'x' | 'width'>, element: HTMLElement): void {
  const { cols, rows, buffer } = terminal
  const row = marker.line - buffer.active.viewportY
  if (buffer.active.type !== 'alternate' || row < 0 || row >= rows) return
  element.style.display = 'block'
  element.style.top = `${(row / rows) * 100}%`
  element.style.height = `${100 / rows}%`
  element.style.left = `${(place.x / cols) * 100}%`
  element.style.width = `${(place.width / cols) * 100}%`
}

function draw(terminal: CoveredTerminal, { line, x, width }: Cover, color: string): DrawnCover {
  const { baseY, cursorY } = terminal.buffer.active
  const marker = terminal.registerMarker(line - baseY - cursorY)
  // The letters take the cover's color too: until the element is drawn over them, the cell's background alone would leave them readable.
  const decoration = terminal.registerDecoration({ marker, x, width, backgroundColor: color, foregroundColor: color, layer: 'top' })
  decoration?.onRender((element) => {
    // Over the letters and the cursor, and over an emoji, which keeps its own colors.
    element.style.backgroundColor = color
    element.style.cursor = 'pointer'
    showOnAlternateScreen(terminal, marker, { x, width }, element)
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

  /** What to cover in `rows`, at the places of their joined `text`, searching each text once. */
  private rangesIn(rows: readonly Row[], text: string, view: { shown: Run; privacy: Exclude<TerminalPrivacy, null> }): Range[] {
    const found = new Map<string, readonly Range[]>()
    const finds: Range[] = []
    for (const [first, last] of runsOf(rows, view.shown)) {
      const from = rows[first]!.start
      const part = text.slice(from, rows[last]!.start + rows[last]!.text.length)
      const ranges = found.get(part) ?? this.found.get(part) ?? privateRanges(part, view.privacy)
      found.set(part, ranges)
      for (const { start, end } of ranges) finds.push({ start: start + from, end: end + from })
    }
    this.found = found
    return merged(finds, new Set(rows.filter((row) => !row.joined).map((row) => row.start)))
  }

  private find(privacy: Exclude<TerminalPrivacy, null>): Cover[] {
    const buffer = this.terminal.buffer.active
    const { cols } = this.terminal
    const top = buffer.viewportY
    const bottom = Math.min(top + this.terminal.rows, buffer.length)
    const rows = rowsNear(buffer, cols, [top, bottom])
    const text = rows.map((row) => row.text).join('')
    const covers: Cover[] = []
    this.revealedShown = false
    for (const range of this.rangesIn(rows, text, { shown: [top - rows[0]!.line, bottom - 1 - rows[0]!.line], privacy })) {
      const words = text.slice(range.start, range.end)
      const parts = coversOf(buffer, rows, range, { top, bottom, cols, words })
      if (!this.revealed.has(words)) covers.push(...parts)
      else if (parts.length > 0) this.revealedShown = true
    }
    return covers
  }

  private coverAt(line: number, column: number): Cover | undefined {
    return this.covers.find(({ line: at, x, width }) => at === line && column >= x && column < x + width)
  }

  /** Reveals the detail covered at a cell; false when none is. */
  reveal(line: number, column: number): boolean {
    const cover = this.coverAt(line, column)
    if (cover === undefined) return false
    this.revealed.add(cover.words)
    return true
  }

  /** Whether the cursor is on a covered cell; past the last column, xterm draws it on the last. */
  cursorCovered(): boolean {
    const { baseY, cursorY, cursorX } = this.terminal.buffer.active
    return this.coverAt(baseY + cursorY, Math.min(cursorX, this.terminal.cols - 1)) !== undefined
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

/**
 * The press that reveals the detail under the pointer, then calls `revealed`. It is heard before xterm hears of it: the
 * click that reveals is no selection, and never the CLI's.
 */
function revealOnPress(terminal: CoveredTerminal, host: HTMLElement, covers: Covers, revealed: () => void): (event: MouseEvent) => void {
  return (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey) return
    const cell = cellAt(terminal, host, event)
    if (cell === null || !covers.reveal(...cell)) return
    event.preventDefault()
    event.stopPropagation()
    revealed()
    terminal.focus()
  }
}

/**
 * Covers private details in `terminal`, mounted in `host`, with the color `color` answers, while `setPrivate` has them
 * covered. `cursorCovered` hears when the cursor comes onto a covered cell and when it leaves one: a block cursor draws
 * its cell's character in the cursor's own colors, whatever covers the cell.
 */
export function createTerminalCovers(
  terminal: CoveredTerminal,
  host: HTMLElement,
  color: () => string,
  cursorCovered: (covered: boolean) => void = () => undefined
): TerminalCovers {
  const covers = new Covers(terminal, color)
  let privacy: TerminalPrivacy = null
  let subscriptions: IDisposable[] = []
  let queued = false
  let onCover = false
  const sweep = (): void => {
    queued = false
    if (privacy !== null) covers.sweep(privacy)
    const now = privacy !== null && covers.cursorCovered()
    if (now !== onCover) cursorCovered((onCover = now))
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
  const onMouseDown = revealOnPress(terminal, host, covers, sweep)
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
