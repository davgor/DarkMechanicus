import { expect, it } from 'vitest'
import { visibleText } from './visibleText'

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, index) => from + index)

it('shows every direction, zero-width, blank and control character as its escape', () => {
  const codes = [...range(0x202a, 0x202e), ...range(0x2066, 0x2069), ...range(0x200b, 0x200f), 0x2060, 0xfeff, 0x7f, ...range(0x80, 0x9f), 0x1b, 0x2028,
    0x3164, 0x115f, 0x1160, 0xffa0, 0x2800, 0x034f, 0x061c, 0x180e]
  for (const code of codes) expect(visibleText(`a${String.fromCodePoint(code)}b`)).toBe(`a\\u${code.toString(16).toUpperCase().padStart(4, '0')}b`)
  expect(visibleText('\u{E0041}')).toBe('\\u{E0041}')
})

it('leaves ordinary text, tabs and line breaks alone, and shows a lone carriage return', () => {
  const text = 'rm -rf "dist" \t# größer 日本 🙂\r\nnext\n'
  expect(visibleText(text)).toBe(text)
  expect(visibleText('safe\rrm')).toBe('safe\\u000Drm')
})
