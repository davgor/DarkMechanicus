/**
 * The finder is linear: 1 MB built to make a pattern start, or read a run again, at every character stays under 100 ms.
 * The fastest of three samples counts, as the others also time whatever else the machine was running.
 */
import { expect, it } from 'vitest'
import { findPrivateDetails } from './privateDetails'

const CONTEXT = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }
const MEGABYTE = 1024 * 1024
const filled = (piece: string) => piece.repeat(Math.ceil(MEGABYTE / piece.length)).slice(0, MEGABYTE)

it.each([
  ['a:/', filled('a:/')],
  ['a base64 word', filled('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODkrLw')],
  ['a hex word', filled('0123456789abcdef')],
  ['hex groups', filled('ab12:')],
  ['JWT starts', filled('eyJhbGci-')],
  ['dotted labels after an @', `a@${filled('a1.')}`],
  ['backslashes', filled('\\')],
  ['color starts', filled('\u001b[1;')],
  ['one long path', `/Users/sam/${filled('a/')}`],
  ['names', filled('sam ')],
  ['one claim token start', `at_0123456789abcdefghjkmnpqrs.${filled('a')}`]
])('reads 1 MB of %s in under 100 ms', (_name, text) => {
  const samples = [1, 2, 3].map(() => {
    const started = performance.now()
    findPrivateDetails(text, CONTEXT)
    return performance.now() - started
  })
  expect(Math.min(...samples)).toBeLessThan(100)
})
