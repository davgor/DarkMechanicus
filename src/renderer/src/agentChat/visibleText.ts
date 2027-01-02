/** Control, format (zero-width, direction) and line-separator characters; a tab and a real line break stay as they are. */
const HIDDEN = /(?!\r?\n|\t)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

/** `text` with every character that shows nothing, or reorders what follows it, as a visible escape. For display only. */
export function visibleText(text: string): string {
  return text.replace(HIDDEN, (char) => {
    const code = char.codePointAt(0)!.toString(16).toUpperCase()
    return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, '0')}`
  })
}
