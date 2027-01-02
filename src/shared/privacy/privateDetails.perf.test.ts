/**
 * The finder is linear: 1 MB built to make a pattern start, or read a run again, at every character stays under 100 ms.
 * The fastest of three samples counts, in the processor time of the thread that searches, as that is what blocks a window.
 * Waiting for a processor and the work of other threads, such as the garbage collector's, are no part of it. A slower
 * processor does stretch it.
 */
import { expect, it } from 'vitest'
import { findPrivateDetails } from './privateDetails'

const CONTEXT = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }
const MEGABYTE = 1024 * 1024
const filled = (piece: string) => piece.repeat(Math.ceil(MEGABYTE / piece.length)).slice(0, MEGABYTE)
/** A character that may be encoded again, which has the text around it read a second time. */
const AGAIN = '%25C3%25A9'

/** The fewest milliseconds of this thread's processor time that one of three searches of `text` takes. */
function fastest(text: string): number {
  return Math.min(...[1, 2, 3].map(() => {
    const started = processorTime()
    findPrivateDetails(text, CONTEXT)
    return processorTime() - started
  }))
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
])('reads 1 MB of %s in under 100 ms of processor time', (_name, text) => {
  expect(fastest(text)).toBeLessThan(100)
})
