/**
 * Control, format (zero-width, direction) and line-separator characters, and the letters and symbols that draw as nothing:
 * the Hangul fillers, the blank Braille pattern and the grapheme joiner. A tab and a real line break stay as they are.
 */
const HIDDEN = /(?!\r?\n|\t)(?:[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]|\u034F)/gu

/** `text` with every character that shows nothing, or reorders what follows it, as a visible escape. For display only. */
export function visibleText(text: string): string {
  return text.replace(HIDDEN, (char) => {
    const code = char.codePointAt(0)!.toString(16).toUpperCase()
    return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, '0')}`
  })
}
