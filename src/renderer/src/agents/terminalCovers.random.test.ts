// @vitest-environment jsdom
/**
 * The covers against xterm itself under random output: overwrites, erased lines and screens, wraps, line feeds and
 * cursor moves onto wrapped rows, resizes and scrolling. The details are emails, a key, names and home paths, some with
 * wide characters, which leave a blank at a row's edge when they go to the next row. After every step the screen is
 * read here cell by cell, without the covers' code and without any wrap flag, and only in the columns the screen shows:
 * what the cells of up to eight rows in a row spell, each but the last full to its last cell, must be covered wherever
 * it is a detail. Each run is the same every time: its seed decides it.
 */
import { Terminal, type IBufferLine } from '@xterm/xterm'
import { afterEach, describe, expect, it } from 'vitest'
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import { createTerminalCovers } from './terminalCovers'

/** An account named in wide characters, with a home folder of another name and a full name kept as "Last, First". */
const PERSON: PrivacyContext = { homeDir: '/Users/sam', userName: '山田太郎', fullName: 'Vimes, Sam' }
const COLOR = '#797165'
const KEY = `ghp_${'a1B2c3D4'.repeat(3)}`
const EMAILS = ['sam@ex.com', 'mail7@ex.com', 'bob名@ex.com']
const NAMES = ['山田太郎', 'Sam Vimes', 'Vimes, Sam']
const PATHS = ['/Users/sam/code', '/Users/sam/名前/src', '/Users/山田太郎/src', '/Users/sam']
const DETAILS = [...EMAILS, KEY, ...NAMES, ...PATHS]
const WORDS = ['made by', 'token', 'ls -la', 'status: ok', '名前', '| box |', '----', 'samples']
/** The rows a detail may take and still be found whatever the flags say, as the covers promise. */
const ROWS = 8
/** The details above as this file knows them; the covers' own search knows more kinds. */
const PATTERNS = [
  /[\p{L}\p{N}]+@ex\.com/gu,
  /(?<![\p{L}\p{N}_])ghp_[A-Za-z0-9]{16,}/gu,
  /(?<![\p{L}\p{N}_])(?:山田太郎|sam vimes|vimes, sam)(?![\p{L}\p{N}_])/giu,
  // A home folder, whose name ends where another's would go on, and the folders in it.
  /\/Users\/(?:sam|山田太郎)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])(?:\/[\p{L}\p{N}]+)*/giu
]

interface HeldDecoration {
  isDisposed: boolean
  options: { backgroundColor?: string }
}

interface DecorationService {
  decorations: IterableIterator<HeldDecoration>
  getDecorationsAtCell(x: number, line: number, layer: 'top'): IterableIterator<HeldDecoration>
}

interface Dice {
  below(count: number): number
  pick<T>(items: readonly T[]): T
}

type Step = { write: string } | { resize: [cols: number, rows: number] } | { scroll: number }

/** A row as its cells show it: its text up to the last cell that holds anything, and the column of each character. */
interface Read {
  line: number
  text: string
  columns: number[]
  /** Full to its last cell, or up to a wide character that went to the next row: it may go on there. */
  full: boolean
}

let opened: { terminal: Terminal; dispose(): void }[] = []

afterEach(() => {
  for (const { terminal, dispose } of opened) {
    dispose()
    terminal.dispose()
  }
  opened = []
})

function open(): Terminal {
  const terminal = new Terminal({ cols: 40, rows: 10, scrollback: 60, allowProposedApi: true })
  const covers = createTerminalCovers(terminal, document.createElement('div'), () => COLOR)
  covers.setPrivate(PERSON)
  opened.push({ terminal, dispose: covers.dispose })
  return terminal
}

/** Numbers that `seed` decides (mulberry32). */
function diceOf(seed: number): Dice {
  let state = seed >>> 0
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  const below = (count: number): number => Math.floor(next() * count)
  return { below, pick: (items) => items[below(items.length)]! }
}

function piece(dice: Dice, cols: number): string {
  const kind = dice.below(10)
  if (kind < 4) return dice.pick(DETAILS)
  if (kind < 7) return dice.pick(WORDS)
  return dice.pick(['x', '=', 'y']).repeat(1 + dice.below(cols + 8))
}

const text = (dice: Dice, cols: number): string => Array.from({ length: 1 + dice.below(4) }, () => piece(dice, cols)).join(dice.pick(['', ' ', ' ']))
const at = (dice: Dice, { rows, cols }: Terminal): string => `\x1b[${1 + dice.below(rows)};${1 + dice.below(cols)}H`
const atRow = (dice: Dice, { rows }: Terminal): string => `\x1b[${1 + dice.below(rows)};1H`
/** Where a detail printed next wraps onto the row below. */
const atRowEnd = (dice: Dice, { rows, cols }: Terminal): string => `\x1b[${1 + dice.below(rows)};${Math.max(cols - dice.below(12), 1)}H`

/**
 * Another size for the pane. The alternate screen keeps its height: after changes of it xterm 6.0.0 was seen to hold
 * fewer lines than the screen has rows (12 for 14), and its own `print` then throws on a row that is not there, with
 * no covers on the terminal. `terminalCovers.test.ts` changes the alternate screen's height in a fixed order.
 */
function resized(dice: Dice, terminal: Terminal): Step {
  const [cols, rows] = [20 + dice.below(41), 5 + dice.below(10)]
  return { resize: [cols, terminal.buffer.active.type === 'alternate' ? terminal.rows : rows] }
}

/** What a CLI may do next, each with how often it is chosen. */
const STEPS: [weight: number, make: (dice: Dice, terminal: Terminal) => Step][] = [
  [6, (dice, terminal) => ({ write: text(dice, terminal.cols) })],
  [4, (dice, terminal) => ({ write: at(dice, terminal) + text(dice, terminal.cols) })],
  [3, (dice, terminal) => ({ write: `${atRow(dice, terminal)}${text(dice, terminal.cols)}\x1b[K` })],
  [3, (dice, terminal) => ({ write: atRowEnd(dice, terminal) + dice.pick(DETAILS) })],
  [2, (dice, terminal) => ({ write: atRow(dice, terminal) + dice.pick(['-', 'x']).repeat(terminal.cols) })],
  [3, (dice, terminal) => ({ write: `${at(dice, terminal)}\x1b[${dice.below(3)}K` })],
  [1, (dice, terminal) => ({ write: `${at(dice, terminal)}\x1b[${dice.below(3)}J` })],
  [4, (dice) => ({ write: dice.pick(['\r\n', '\n', '\r', '\r\n\r\n']) })],
  // Onto a row that may be wrapped, and on from it: a line feed, a return, index and reverse index, up and down.
  [5, (dice, terminal) => ({ write: atRow(dice, terminal) + dice.pick(['\n', '\r', '\n\n', '\x1bM', '\x1b[A', '\x1b[B', '\x1bD', '\x1bE']) })],
  [1, (dice, terminal) => ({ write: `${at(dice, terminal)}\x1b[${1 + dice.below(3)}${dice.pick(['L', 'M', 'S', 'T'])}` })],
  [1, resized],
  [1, (dice) => ({ scroll: dice.pick([-5, -2, -1, 1, 3, 1000]) })],
  [1, (dice) => ({ write: dice.pick(['\x1b[?1049h', '\x1b[?1049l']) })]
]
const WEIGHTS = STEPS.reduce((sum, [weight]) => sum + weight, 0)

function next(dice: Dice, terminal: Terminal): Step {
  let left = dice.below(WEIGHTS)
  const chosen = STEPS.find(([weight]) => (left -= weight) < 0)!
  return chosen[1](dice, terminal)
}

/** Does `step` and waits until the screen shows it and has been swept. */
async function take(terminal: Terminal, step: Step): Promise<void> {
  if ('resize' in step) terminal.resize(...step.resize)
  else if ('scroll' in step) terminal.scrollLines(step.scroll)
  else await new Promise<void>((done) => terminal.write(step.write, done))
  await new Promise((done) => setTimeout(done, 0))
}

function goesOn(above: IBufferLine, below: IBufferLine | undefined, cols: number): boolean {
  const last = above.getCell(cols - 1)!
  return last.getChars() !== '' || last.getWidth() === 0 || below?.getCell(0)?.getWidth() === 2
}

function read(terminal: Terminal, line: number): Read {
  const buffer = terminal.buffer.active
  const cells = buffer.getLine(line)!
  const columns: number[] = []
  let text = ''
  let end = 0
  for (let x = 0; x < terminal.cols; x++) {
    const cell = cells.getCell(x)!
    if (cell.getWidth() === 0) continue
    const chars = cell.getChars() || ' '
    text += chars
    columns.push(...Array.from(chars, () => x))
    if (cell.getChars() !== '') end = columns.length
  }
  return { line, text: text.slice(0, end), columns: columns.slice(0, end), full: goesOn(cells, buffer.getLine(line + 1), terminal.cols) }
}

/** Adds the cells, as `line:column`, of each detail in the text that `rows` spell together. */
function mark(rows: readonly Read[], cells: Set<string>): void {
  const spelled = rows.map((row) => row.text).join('')
  const places = rows.flatMap((row) => row.columns.map((column) => `${row.line}:${column}`))
  for (const pattern of PATTERNS) {
    for (const match of spelled.matchAll(pattern)) {
      for (let index = match.index; index < match.index + match[0].length; index++) cells.add(places[index]!)
    }
  }
}

/** The cells of every detail that rows on or near the visible ones spell, on their own or up to ROWS of them together. */
function privateCells(terminal: Terminal): Set<string> {
  const { viewportY, length } = terminal.buffer.active
  const from = Math.max(viewportY - ROWS + 1, 0)
  const rows = Array.from({ length: Math.min(viewportY + terminal.rows + ROWS - 1, length) - from }, (_, index) => read(terminal, from + index))
  const cells = new Set<string>()
  for (let first = 0; first < rows.length; first++) {
    for (let last = first; last < Math.min(first + ROWS, rows.length); last++) {
      if (last > first && !rows[last - 1]!.full) break
      mark(rows.slice(first, last + 1), cells)
    }
  }
  return cells
}

const serviceOf = (terminal: Terminal): DecorationService =>
  (terminal as unknown as { _core: { _decorationService: DecorationService } })._core._decorationService

/** What of the screen is wrong: a detail's cell left readable, a cell under two covers, a dead decoration xterm holds. */
function faults(terminal: Terminal, expected: ReadonlySet<string>): string[] {
  const service = serviceOf(terminal)
  const { viewportY, length } = terminal.buffer.active
  const found: string[] = []
  for (let line = viewportY; line < Math.min(viewportY + terminal.rows, length); line++) {
    for (let x = 0; x < terminal.cols; x++) {
      const covers = [...service.getDecorationsAtCell(x, line, 'top')].filter(({ isDisposed, options }) => !isDisposed && options.backgroundColor === COLOR)
      if (covers.length > 1) found.push(`covered twice ${line}:${x}`)
      else if (covers.length === 0 && expected.has(`${line}:${x}`)) found.push(`readable ${line}:${x}`)
    }
  }
  return [...found, ...[...service.decorations].filter(({ isDisposed }) => isDisposed).map(() => 'dead decoration')]
}

/** Whether a visible row's flag is wrong now: set below a row that is not full, or not set below one whose detail goes on in it. */
function wrongFlags(terminal: Terminal, expected: ReadonlySet<string>): { set: boolean; cleared: boolean } {
  const { viewportY, length } = terminal.buffer.active
  const seen = { set: false, cleared: false }
  for (let line = Math.max(viewportY, 1); line < Math.min(viewportY + terminal.rows, length); line++) {
    const flagged = terminal.buffer.active.getLine(line)!.isWrapped
    const above = read(terminal, line - 1)
    if (flagged && !above.full) seen.set = true
    if (!flagged && above.full && expected.has(`${line - 1}:${terminal.cols - 1}`) && expected.has(`${line}:0`)) seen.cleared = true
  }
  return seen
}

/** Takes `steps` random steps and checks the screen after each; answers how much there was to get wrong. */
async function run(seed: number, steps: number): Promise<{ cells: number; set: number; cleared: number }> {
  const dice = diceOf(seed)
  const terminal = open()
  const met = { cells: 0, set: 0, cleared: 0 }
  for (let step = 0; step < steps; step++) {
    const taken = next(dice, terminal)
    await take(terminal, taken)
    const expected = privateCells(terminal)
    expect({ seed, step, taken, faults: faults(terminal, expected) }).toEqual({ seed, step, taken, faults: [] })
    const flags = wrongFlags(terminal, expected)
    met.cells += expected.size
    met.set += Number(flags.set)
    met.cleared += Number(flags.cleared)
  }
  return met
}

describe('terminal covers in xterm under random output', () => {
  it.each([1, 2, 3, 4, 5, 6])('leaves no detail readable, no cell under two covers and no dead decoration, seed %i', async (seed) => {
    const met = await run(seed, 400)
    expect(met.cells).toBeGreaterThan(2000)
    // Both kinds of wrong flag came up: one still set below a row that ended its line, one cleared under a detail that wraps.
    expect(met.set).toBeGreaterThan(0)
    expect(met.cleared).toBeGreaterThan(0)
  })
})
