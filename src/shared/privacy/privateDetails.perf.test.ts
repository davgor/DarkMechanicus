/**
 * The finder is linear: 1 MB built to make a pattern start, or read a run again, at every character takes under 100 ms on
 * a CI runner of usual speed. The fastest of three samples counts, in the processor time of the thread that searches, as
 * that is what blocks a window: waiting for a processor and the work of other threads are no part of it.
 *
 * A slower processor does stretch that time, and a runner can be several times slower than usual. So each case also times
 * a fixed reference on the same thread, and the limit grows by as much as the reference is slower than usual. The limit is
 * never under 100 ms, so a faster machine gets no tighter one. One step of Windows' clock can raise it to about 194 ms.
 * The reference uses nothing of the finder, so a slower finder hardly moves its own limit.
 */
import { expect, it } from 'vitest'
import { findPrivateDetails } from './privateDetails'

const CONTEXT = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }
const MEGABYTE = 1024 * 1024
const filled = (piece: string) => piece.repeat(Math.ceil(MEGABYTE / piece.length)).slice(0, MEGABYTE)
/** A character that may be encoded again, which has the text around it read a second time. */
const AGAIN = '%25C3%25A9'

const WORDS = filled('one two, ')
const WORD = /(?<![\p{L}\p{N}_])(?:one|two)(?![\p{L}\p{N}_])/giu
/**
 * The milliseconds the reference takes on a slow but usual CI runner. Measured on GitHub's runners in January 2027: a
 * median of 8 to 16 on three Ubuntu machines, and about 15 on three Windows ones, whose clock moves in steps of that size.
 */
const USUAL_REFERENCE = 16

/** Work like the finder's, in a pattern of its own: a Unicode word looked for in 1 MB, and its many matches kept. */
function reference(): number {
  const found: { start: number; end: number }[] = []
  WORD.lastIndex = 0
  for (let match = WORD.exec(WORDS); match !== null; match = WORD.exec(WORDS)) {
    found.push({ start: match.index, end: WORD.lastIndex })
  }
  return found.length
}

/** The fewest milliseconds of this thread's processor time that one of three searches of `text` takes, and its limit. */
function timed(text: string): { search: number; limit: number } {
  const searches: number[] = []
  const references: number[] = []
  for (let sample = 0; sample < 3; sample++) {
    const started = processorTime()
    reference()
    const between = processorTime()
    findPrivateDetails(text, CONTEXT)
    searches.push(processorTime() - between)
    references.push(between - started)
  }
  return { search: Math.min(...searches), limit: 100 * Math.max(1, Math.min(...references) / USUAL_REFERENCE) }
}

function processorTime(): number {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1000
}

it.each([
  ['a:/', filled('a:/')],
  ['a base64 word', filled('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODkrLw')],
  ['a hex word', filled('0123456789abcdef')],
  ['hex groups', filled('ab12:')],
  ['JWT starts', filled('eyJhbGci-')],
  ['dotted labels after an @', `a@${filled('a1.')}`],
  ['backslashes', filled('\\')],
  ['encoded slashes', filled('%2F')],
  ['encoded slashes after a character encoded again', `${AGAIN} ${filled('%2F')}`],
  ['encoded paths after a character encoded again', `${AGAIN} ${filled('~%2Fab longer ')}`],
  ['one percent sign encoded again and again', `%${filled('25')}`],
  ['color starts', filled('\u001b[1;')],
  ['one long path', `/Users/sam/${filled('a/')}`],
  ['names', filled('sam ')],
  ['one claim token start', `at_0123456789abcdefghjkmnpqrs.${filled('a')}`]
])('reads 1 MB of %s in under 100 ms of processor time at the usual speed', (_name, text) => {
  const { search, limit } = timed(text)
  expect(search).toBeLessThan(limit)
})
