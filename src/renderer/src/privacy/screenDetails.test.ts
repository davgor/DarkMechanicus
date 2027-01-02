import { describe, expect, it } from 'vitest'
import { findInParts, screenFinder } from './screenDetails'

const SAM = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }
const find = screenFinder(SAM)
const words = (text: string) => find(text).map(({ start, end, kind }) => `${kind}:${text.slice(start, end)}`)
/** The details of text drawn in `parts`, with a gap after each part whose index is in `gaps`. */
const inParts = (parts: string[], gaps: number[] = []) => findInParts(parts, find, (left) => gaps.includes(left))
  .map(({ start, end, kind }) => `${kind}:${parts.join('').slice(start, end)}`)

describe('long text', () => {
  it('covers all of a text the finder cannot read', () => {
    const text = `log at_0123456789abcdefghjkmnpqrs.${'a'.repeat(4 * 1024 * 1024)}`
    expect(find(text)).toEqual([{ start: 0, end: text.length, kind: 'unread' }])
  })

  it('reads in pieces without splitting a value, wherever it lies', () => {
    for (const value of ['user:Sam Vimes', 'path:/Users/sam/a\\ b\\ c/d.txt', 'email:jo@example.com', `token:ghp_${'a1'.repeat(400)}`]) {
      const text = value.slice(value.indexOf(':') + 1)
      for (let lead = 65_536 - text.length; lead <= 65_536 + 600; lead += 7) {
        expect(words(`${'x '.repeat(lead / 2)} ${text} ${'y '.repeat(40_000)}`), `${lead}`).toEqual([value])
      }
    }
  })
})

describe('text drawn in several parts', () => {
  it('finds a path whose middle is highlighted, and a name over two parts', () => {
    expect(inParts(['at /Use', 'rs/sa', 'm/notes.md now'])).toEqual(['path:/Users/sam/notes.md'])
    expect(inParts(['Sam', 'Vimes'], [0])).toEqual(['user:SamVimes'])
  })

  it('finds a detail the part beside it would hide', () => {
    expect(inParts(['by', 'sam', 'today'])).toEqual(['user:sam'])
  })

  it('does not grow a detail over a drawn gap, but still covers one that only exists across it', () => {
    expect(inParts(['/Users/sam/repo', 'Clean'], [0])).toEqual(['path:/Users/sam/repo'])
    expect(inParts(['/Users/sam/', 'repo'])).toEqual(['path:/Users/sam/repo'])
    expect(inParts(['jo@', 'example.com'], [0])).toEqual(['email:jo@example.com'])
  })
})
