// @vitest-environment jsdom
/**
 * The covers against xterm itself: its own markers, which it disposes as lines are cleared, inserted, deleted, reflowed
 * and trimmed, and its own decoration list, which is what the renderer asks for the color of each cell.
 */
import { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it } from 'vitest'
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import { createTerminalCovers } from './terminalCovers'

const SAM: PrivacyContext = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }
const COLOR = '#797165'
const EMAIL = /[a-z]+\d*@ex\.com/g

interface HeldDecoration {
  isDisposed: boolean
  options: { backgroundColor?: string; foregroundColor?: string; marker: { line: number }; x?: number; width?: number }
}

interface DecorationService {
  decorations: IterableIterator<HeldDecoration>
  getDecorationsAtCell(x: number, line: number, layer: 'top'): IterableIterator<HeldDecoration>
}

let opened: { terminal: Terminal; dispose(): void }[] = []

afterEach(() => {
  for (const { terminal, dispose } of opened) {
    dispose()
    terminal.dispose()
  }
  opened = []
})

/** A terminal of xterm's own, never drawn, with private-details mode on for Sam, or for `person`. */
function open(options: { cols: number; rows: number; scrollback?: number }, person: PrivacyContext = SAM): Terminal {
  const terminal = new Terminal({ ...options, allowProposedApi: true })
  const covers = createTerminalCovers(terminal, document.createElement('div'), () => COLOR)
  covers.setPrivate(person)
  opened.push({ terminal, dispose: covers.dispose })
  return terminal
}

const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0))

/** Prints `data` and waits until the screen shows it and has been swept. */
async function print(terminal: Terminal, data: string): Promise<void> {
  await new Promise<void>((done) => terminal.write(data, done))
  await settled()
}

const serviceOf = (terminal: Terminal): DecorationService =>
  (terminal as unknown as { _core: { _decorationService: DecorationService } })._core._decorationService

/** The decorations xterm holds. */
const held = (terminal: Terminal): HeldDecoration[] => [...serviceOf(terminal).decorations]

/** The rows of the unwrapped line that starts at `line`, each as the columns the screen shows of it. */
function wrappedRows(terminal: Terminal, line: number): { line: number; text: string }[] {
  const buffer = terminal.buffer.active
  const shown = (at: number): string => buffer.getLine(at)!.translateToString(true, 0, terminal.cols)
  const rows = [{ line, text: shown(line) }]
  for (let at = line + 1; at < buffer.length && buffer.getLine(at)!.isWrapped; at++) rows.push({ line: at, text: shown(at) })
  return rows
}

/**
 * The cells of every email on the visible rows, as [line, column], read from the buffer alone: wrapped rows are joined,
 * and every character here takes one cell of a row that is full up to its last.
 */
function emailCells(terminal: Terminal): [number, number][] {
  const { length, viewportY } = terminal.buffer.active
  const cells: [number, number][] = []
  for (let line = 0; line < length; ) {
    const rows = wrappedRows(terminal, line)
    const starts = rows.map((_, index) => rows.slice(0, index).reduce((sum, row) => sum + row.text.length, 0))
    for (const match of rows.map((row) => row.text).join('').matchAll(EMAIL)) {
      for (let at = match.index; at < match.index + match[0].length; at++) {
        const row = starts.filter((start) => start <= at).length - 1
        cells.push([rows[row]!.line, at - starts[row]!])
      }
    }
    line += rows.length
  }
  return cells.filter(([line]) => line >= viewportY && line < viewportY + terminal.rows)
}

/** What of the screen is wrong: each email cell xterm would draw readable, and each dead decoration it holds. */
function faults(terminal: Terminal): string[] {
  const service = serviceOf(terminal)
  const covers = (x: number, line: number): boolean =>
    [...service.getDecorationsAtCell(x, line, 'top')].some(
      ({ isDisposed, options }) => !isDisposed && options.backgroundColor === COLOR && options.foregroundColor === COLOR
    )
  const readable = emailCells(terminal).filter(([line, column]) => !covers(column, line)).map(([line, column]) => `readable ${line}:${column}`)
  const dead = held(terminal).filter(({ isDisposed }) => isDisposed).map(() => 'dead decoration')
  return [...readable, ...dead]
}

/** What a screen holds: what is wrong on it, how many lines show an email, and how many decorations xterm holds. */
interface Screen {
  faults: string[]
  emails: number
  decorations: number
}

const screenOf = (terminal: Terminal): Screen => ({
  faults: faults(terminal),
  emails: new Set(emailCells(terminal).map(([line]) => line)).size,
  decorations: held(terminal).length
})

/** A screen of `emails` emails, all covered, with no decoration beyond theirs. */
const covered = (emails: number): Screen => ({ faults: [], emails, decorations: emails })

const lines = (from: number, count: number): string => Array.from({ length: count }, (_, index) => `${from + index} mail${from + index}@ex.com`).join('\r\n')

describe('terminal covers in xterm, as the CLI redraws the alternate screen', () => {
  it('covers every email after the screen was cleared from a row down and printed again', async () => {
    const terminal = open({ cols: 80, rows: 24 })
    await print(terminal, `\x1b[?1049h\x1b[H${lines(0, 10)}`)
    expect(screenOf(terminal)).toEqual(covered(10))
    await print(terminal, '\x1b[6;1H\x1b[J')
    expect(screenOf(terminal)).toEqual(covered(5))
    await print(terminal, lines(10, 4))
    expect(screenOf(terminal)).toEqual(covered(9))
  })

  it('covers every email after the whole screen was cleared and after single lines were', async () => {
    const terminal = open({ cols: 80, rows: 24 })
    await print(terminal, `\x1b[?1049h\x1b[H${lines(0, 10)}`)
    await print(terminal, `\x1b[2J\x1b[H${lines(20, 6)}`)
    expect(screenOf(terminal)).toEqual(covered(6))
    // Row 2, then rows 1 to 3 and the first cell of row 4: rows 4 to 6 keep their emails.
    await print(terminal, '\x1b[2;1H\x1b[2K\x1b[4;1H\x1b[1J')
    expect(screenOf(terminal)).toEqual(covered(3))
    await print(terminal, `\x1b[H${lines(30, 3)}`)
    expect(screenOf(terminal)).toEqual(covered(6))
  })

  it('covers every email after lines were inserted and deleted, and after a region was scrolled', async () => {
    const terminal = open({ cols: 80, rows: 24 })
    await print(terminal, `\x1b[?1049h\x1b[H${lines(0, 24)}`)
    expect(screenOf(terminal)).toEqual(covered(24))
    await print(terminal, '\x1b[3;1H\x1b[2L')
    expect(screenOf(terminal)).toEqual(covered(22))
    await print(terminal, 'new new@ex.com')
    expect(screenOf(terminal)).toEqual(covered(23))
    await print(terminal, '\x1b[6;1H\x1b[3M')
    expect(screenOf(terminal)).toEqual(covered(20))
    await print(terminal, `\x1b[2;8r\x1b[8;1H\n\n\nin in@ex.com\x1b[2;1H\x1bM\x1bMup up@ex.com\x1b[r`)
    expect(faults(terminal)).toEqual([])
    expect(held(terminal).length).toBeGreaterThan(10)
  })

  it('holds no more decorations than emails after a thousand redraws', async () => {
    const terminal = open({ cols: 80, rows: 24 })
    await print(terminal, '\x1b[?1049h')
    for (let redraw = 0; redraw < 1000; redraw++) {
      terminal.write(`\x1b[H${lines(redraw, 10)}\x1b[6;1H\x1b[J${lines(redraw + 50, 4)}`)
      if (redraw % 100 === 99) {
        await print(terminal, '')
        expect(screenOf(terminal)).toEqual(covered(9))
      }
    }
  })
})

describe('terminal covers in xterm, as the pane is resized', () => {
  it('covers every email on the normal screen as it narrows, widens, shortens and grows', async () => {
    const terminal = open({ cols: 80, rows: 24, scrollback: 100 })
    await print(terminal, `${lines(0, 60)}\r\n`)
    expect(faults(terminal)).toEqual([])
    for (const [cols, rows] of [[12, 24], [7, 9], [80, 24], [40, 40], [20, 5], [120, 30]] as const) {
      terminal.resize(cols, rows)
      await settled()
      expect([cols, rows, faults(terminal)]).toEqual([cols, rows, []])
      expect(emailCells(terminal).length).toBeGreaterThan(0)
      await print(terminal, `${lines(100 + cols, 3)}\r\n`)
      expect([cols, rows, faults(terminal)]).toEqual([cols, rows, []])
    }
    expect(held(terminal).length).toBeLessThanOrEqual(30)
  })

  it('covers every email on the alternate screen as it is resized', async () => {
    const terminal = open({ cols: 80, rows: 24 })
    await print(terminal, `\x1b[?1049h\x1b[H${lines(0, 24)}`)
    for (const [cols, rows] of [[40, 10], [80, 24], [30, 30], [100, 12]] as const) {
      terminal.resize(cols, rows)
      await settled()
      expect([cols, rows, faults(terminal)]).toEqual([cols, rows, []])
      await print(terminal, `\x1b[H${lines(cols, rows)}`)
      expect(screenOf(terminal)).toEqual(covered(rows))
    }
  })
})

describe('terminal covers in xterm, as the scrollback is trimmed', () => {
  it('covers every email while lines fall off a full scrollback, and holds no decoration of a trimmed line', async () => {
    const terminal = open({ cols: 40, rows: 10, scrollback: 50 })
    for (let chunk = 0; chunk < 40; chunk++) {
      await print(terminal, `${lines(chunk * 7, 7)}\r\n`)
      expect([chunk, faults(terminal)]).toEqual([chunk, []])
      expect(held(terminal).length).toBeLessThanOrEqual(10)
    }
    expect(terminal.buffer.active.length).toBe(60)
    expect(screenOf(terminal)).toEqual(covered(9))
  })

  it('covers every email on rows scrolled back to, while the lines above them are trimmed', async () => {
    const terminal = open({ cols: 40, rows: 10, scrollback: 50 })
    await print(terminal, `${lines(0, 80)}\r\n`)
    terminal.scrollLines(-30)
    await settled()
    expect(screenOf(terminal)).toEqual(covered(10))
    for (let chunk = 0; chunk < 12; chunk++) {
      await print(terminal, `${lines(100 + chunk * 3, 3)}\r\n`)
      expect([chunk, faults(terminal)]).toEqual([chunk, []])
      expect(held(terminal).length).toBeLessThanOrEqual(10)
    }
    terminal.scrollToBottom()
    await settled()
    expect(screenOf(terminal)).toEqual(covered(9))
  })
})

describe('terminal covers in xterm, over one line that fills the buffer', () => {
  it('covers the email at the end of a line that fills an 80x24 alternate screen twice over', async () => {
    const terminal = open({ cols: 80, rows: 24 })
    await print(terminal, `\x1b[?1049h${'x'.repeat(80 * 24 * 2 - 9)} a@ex.com`)
    const buffer = terminal.buffer.active
    expect(Array.from({ length: buffer.length }, (_, line) => buffer.getLine(line)!.isWrapped)).toEqual(Array.from({ length: 24 }, () => true))
    expect(screenOf(terminal)).toEqual(covered(1))
  })

  it('covers the email at the end of a line that fills the scrollback', async () => {
    const terminal = open({ cols: 80, rows: 24, scrollback: 50 })
    await print(terminal, `${'x'.repeat(80 * 200 - 9)} a@ex.com`)
    const buffer = terminal.buffer.active
    expect(buffer.length).toBe(74)
    expect(buffer.getLine(0)!.isWrapped).toBe(true)
    expect(screenOf(terminal)).toEqual(covered(1))
    terminal.scrollLines(-10)
    await settled()
    expect(screenOf(terminal)).toEqual(covered(0))
  })
})

const KEY = `ghp_${'a1B2c3D4'.repeat(3)}`
const SCREENS = [['normal', ''], ['alternate', '\x1b[?1049h']] as const

/** The columns from `from` on, `length` of them, that row `line` shows readable or under more than one cover. */
function wrong(terminal: Terminal, line: number, from: number, length: number): number[] {
  const service = serviceOf(terminal)
  const columns = Array.from({ length }, (_, index) => from + index)
  return columns.filter((x) => [...service.getDecorationsAtCell(x, line, 'top')].filter(({ isDisposed }) => !isDisposed).length !== 1)
}

const flags = (terminal: Terminal, count: number): boolean[] =>
  Array.from({ length: count }, (_, line) => terminal.buffer.active.getLine(line)!.isWrapped)

describe.each(SCREENS)('terminal covers in xterm on the %s screen, below a row whose wrap flag is stale', (_screen, enter) => {
  it('covers a key printed over the second row of a line that was wrapped', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(60)}\x1b[1;1Htoken\x1b[K\x1b[2;1H${KEY}\x1b[K`)
    expect(flags(terminal, 2)).toEqual([false, true])
    expect(wrong(terminal, 1, 0, KEY.length)).toEqual([])
    expect(held(terminal)).toHaveLength(1)
  })

  it('covers the user name printed below "made by"', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(60)}\x1b[1;1Hmade by\x1b[K\x1b[2;1Hsam\x1b[K`)
    expect(flags(terminal, 2)).toEqual([false, true])
    expect(wrong(terminal, 1, 0, 3)).toEqual([])
  })

  it('covers a key that wraps over three rows below a full row it is no part of', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    const long = `ghp_${'a1B2c3D4e5'.repeat(9)}`
    await print(terminal, `${enter}${'x'.repeat(100)}\x1b[1;1H${'y'.repeat(40)}\x1b[2;1H${long}\x1b[K`)
    expect(flags(terminal, 4)).toEqual([false, true, true, true])
    expect([1, 2, 3].map((line) => wrong(terminal, line, 0, line === 3 ? 14 : 40))).toEqual([[], [], []])
  })

  it('covers a name at the end of a full row, above a row that is no part of its line', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(60)}\x1b[1;1H${'-'.repeat(37)}sam\x1b[2;1Hnext\x1b[K`)
    expect(flags(terminal, 2)).toEqual([false, true])
    expect(wrong(terminal, 0, 37, 3)).toEqual([])
  })

  it('covers a key that wraps from the row above, each cell once', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(30)} ${KEY}`)
    expect(flags(terminal, 2)).toEqual([false, true])
    expect([wrong(terminal, 0, 31, 9), wrong(terminal, 1, 0, 19)]).toEqual([[], []])
    expect(held(terminal)).toHaveLength(2)
  })
})

/** The key wrapped from column 31 of the first row, and then a line feed from that row, which clears the flag below. */
const SPLIT = '\x1b[1;1H\n'

describe.each(SCREENS)('terminal covers in xterm on the %s screen, above a row whose wrap flag a line feed cleared', (_screen, enter) => {
  it('covers a key that wraps onto a row no longer flagged, each cell once', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(30)} ${KEY}${SPLIT}`)
    expect(flags(terminal, 2)).toEqual([false, false])
    expect([wrong(terminal, 0, 31, 9), wrong(terminal, 1, 0, 19)]).toEqual([[], []])
    expect(held(terminal)).toHaveLength(2)
  })

  it('covers a user name and a full name split over two rows the same way', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(38)} sam${SPLIT}\r\n\r\n${'y'.repeat(34)} Sam Vimes\x1b[4;1H\n`)
    expect(flags(terminal, 5)).toEqual([false, false, false, false, false])
    expect([wrong(terminal, 0, 39, 1), wrong(terminal, 1, 0, 2)]).toEqual([[], []])
    expect([wrong(terminal, 3, 35, 5), wrong(terminal, 4, 0, 4)]).toEqual([[], []])
    expect(held(terminal)).toHaveLength(4)
  })

  it('covers a key whose row above ends before a wide character that did not fit', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(30)} abcdefgh名@ex.com${SPLIT}`)
    expect(flags(terminal, 2)).toEqual([false, false])
    expect(terminal.buffer.active.getLine(0)!.getCell(39)!.getChars()).toBe('')
    expect([wrong(terminal, 0, 31, 8), wrong(terminal, 1, 0, 8)]).toEqual([[], []])
  })

  it('covers nothing of two full rows of ordinary words, and a key in one of them alone', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    const boxed = (words: string): string => `| ${words.padEnd(36)} |`
    await print(terminal, `${enter}${boxed('status of the build: it passed')}\r\n${boxed('made by a person, then reviewed')}`)
    expect(flags(terminal, 2)).toEqual([false, false])
    expect(held(terminal)).toEqual([])
    await print(terminal, `\r\n${boxed(`key ${KEY}`)}\r\n${boxed('nothing else to hide in here')}`)
    expect(wrong(terminal, 2, 6, KEY.length)).toEqual([])
    expect(held(terminal)).toHaveLength(1)
  })

  it('covers a key that takes eight rows, whatever the flags say', async () => {
    const terminal = open({ cols: 40, rows: 12 })
    const long = `ghp_${'a1B2c3D4e5'.repeat(31)}`
    await print(terminal, `${enter}${'x'.repeat(6)} ${long}\x1b[1;1H\n\n\n\n\n\n\n`)
    expect(flags(terminal, 8)).toEqual(Array.from({ length: 8 }, () => false))
    expect(Array.from({ length: 8 }, (_, line) => wrong(terminal, line, line === 0 ? 7 : 0, line === 0 ? 33 : line === 7 ? 1 : 40))).toEqual(Array.from({ length: 8 }, () => []))
  })
})

/** The covers xterm holds, as the buffer line, first cell and width of each, in the screen's order. */
const placed = (terminal: Terminal): (number | undefined)[][] =>
  held(terminal).map(({ options: { marker, x, width } }) => [marker.line, x, width]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!)

async function resize(terminal: Terminal, cols: number): Promise<void> {
  terminal.resize(cols, terminal.rows)
  await settled()
}

/**
 * Only the normal screen wraps its lines again at the new width, all but the one the cursor is on. A row of the
 * alternate screen keeps the cells that a narrower pane no longer shows, and shows them again when it is widened.
 */
describe.each(SCREENS)('terminal covers in xterm on the %s screen, as the pane is narrowed and widened again', (screen, enter) => {
  const reflows = screen === 'normal'

  it('covers a key that wraps at the new edge of a row that was longer', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'='.repeat(40)}`)
    await resize(terminal, 30)
    await print(terminal, `\x1b[1;24H${KEY}`)
    expect(terminal.buffer.active.getLine(0)!.length).toBe(reflows ? 30 : 40)
    expect(placed(terminal)).toEqual([[0, 23, 7], [1, 0, 21]])
  })

  it('covers an email as the columns it was cut off at come back into view, with nothing written in between', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'-'.repeat(28)} sam@ex.com\r\n`)
    expect(placed(terminal)).toEqual([[0, 29, 10]])
    await resize(terminal, 30)
    // Wrapped onto the next row, or cut off after its first letter.
    expect(placed(terminal)).toEqual(reflows ? [[0, 29, 1], [1, 0, 9]] : [])
    await resize(terminal, 40)
    expect(placed(terminal)).toEqual([[0, 29, 10]])
    expect(faults(terminal)).toEqual([])
  })

  it('ends the cover of a path at the new edge, which a wide character of it straddles', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(13)} /Users/sam/名 more\r\n`)
    expect(placed(terminal)).toEqual([[0, 14, 13]])
    await resize(terminal, 26)
    // The wide character went to the next row, or its first half is the last cell shown.
    expect(placed(terminal)).toEqual(reflows ? [[0, 14, 11], [1, 0, 2]] : [[0, 14, 12]])
  })

  it('reads a row that ends in half a wide character as full, so the email it starts is covered on both rows', async () => {
    const terminal = open({ cols: 40, rows: 10 })
    await print(terminal, `${enter}${'x'.repeat(21)} bob名\r\n@ex.com`)
    expect(placed(terminal)).toEqual([])
    await resize(terminal, 26)
    // Wrapped again, the wide character has a row of its own that is not full, and `@ex.com` alone is no email.
    expect(placed(terminal)).toEqual(reflows ? [] : [[0, 22, 4], [1, 0, 7]])
  })
})

const YAMADA: PrivacyContext = { homeDir: '/Users/山田', userName: '山田', fullName: '山田太郎' }

describe('terminal covers in xterm on the alternate screen, over a row that keeps cells the narrowed pane no longer shows', () => {
  /** 40 columns filled, the pane narrowed to 30, then row 1 drawn again: dashes, and a detail whose wide character does not fit in the last cell. */
  async function redrawn(dashes: number, detail: string): Promise<Terminal> {
    const terminal = open({ cols: 40, rows: 10 }, YAMADA)
    await print(terminal, `\x1b[?1049h${'='.repeat(40)}`)
    await resize(terminal, 30)
    await print(terminal, `\x1b[1;1H${'-'.repeat(dashes)}${detail}\x1b[K`)
    // The last cell shown is the blank the wide character left, and the ten hidden ones are still filled.
    expect(terminal.buffer.active.getLine(0)!.translateToString(false, 29, 40)).toBe(` ${'='.repeat(10)}`)
    return terminal
  }

  it('covers an email whose wide character went to the next row', async () => {
    // From the row's first cell: hyphens are letters of an address's name.
    expect(placed(await redrawn(26, 'bob名@ex.com'))).toEqual([[0, 0, 29], [1, 0, 9]])
    expect(placed(await redrawn(25, ' bob名@ex.com'))).toEqual([[0, 26, 3], [1, 0, 9]])
  })

  it('covers a full name of wide characters split the same way', async () => {
    expect(placed(await redrawn(27, '山田太郎'))).toEqual([[0, 27, 2], [1, 0, 6]])
  })

  it('covers a home path whose folder name is of wide characters', async () => {
    expect(placed(await redrawn(22, '/Users/山田/src'))).toEqual([[0, 22, 7], [1, 0, 8]])
  })
})
