/**
 * agy keeps an image an MCP tool returned as a file below the person's home folder, puts `[Resource offloaded to
 * file:///…/.system_generated/steps/<n>/media_<m>.png]` in its place, and its model may open that file again
 * (docs/reports/antigravity-desktop-backend.md, K3 and K4). The note and the folder are kept out of what a chat shows
 * and stores: DM has its own copy of a screenshot.
 *
 * These run on text an agent controls, on the main process, so each does work linear in its input: the literal end of
 * such a path is found first, and its start is looked for a bounded distance back.
 */

const NOTE = '[Resource offloaded to '
/**
 * A whole note once its path is a file name, with the line break before it when nothing follows it on its line. Text that
 * only begins like one stays: an agent could hide words from the person in it.
 */
const NOTES = /\n\[Resource offloaded to media_\d{1,9}\.[a-z\d]{1,5}\](?=\n|$)|\[Resource offloaded to media_\d{1,9}\.[a-z\d]{1,5}\]/g
/** What may follow `NOTE` while the note can still become whole, or has just done so. */
const IN_NOTE = /^media_\d{1,9}(?:\.(?:[a-z\d]{1,5}\]?)?)?$/

/** The fixed end of an offloaded image's path; its groups are the slash before it and the file name. */
const IMAGE = /([\\/]{1,2})\.system_generated[\\/]{1,2}steps[\\/]{1,2}\d+[\\/]{1,2}(media_\d+\.\w+)/gi
const MAX_PATH = 1024
const MAX_NAME = 128
/** Never in a path: text before one of these belongs to something else. */
const NOT_IN_PATH = '\n"`<>|*?'
/** Where a path starts: a file URI, a drive, or a slash, `~/`, `./` or `../` that begins a word. */
const ROOT = /(?:file:)?[\\/]{0,3}(?<![a-z\d])[a-z]:[\\/]|file:[\\/]{1,3}|(?<![^\s"'`([<=:])(?:~|\.{1,2})?[\\/]/gi
const WORD_START = /[\s"'`([<=][^\s"'`([<=]*$/

/** Where a path whose folder ends at `end` starts, or would: at its root, else at its last word. Nothing before `from`, or of a note's own words, is its. */
function pathStart(text: string, from: number, end: number): number {
  let start = end, name = 0
  const near = Math.max(from, end - MAX_PATH - NOTE.length), note = text.slice(near, end).lastIndexOf(NOTE)
  const first = Math.max(from, end - MAX_PATH, note < 0 ? 0 : near + note + NOTE.length)
  while (start > first && name <= MAX_NAME && !NOT_IN_PATH.includes(text[start - 1])) {
    start--
    name = text[start] === '/' || text[start] === '\\' ? 0 : name + 1
  }
  const path = text.slice(start, end)
  const root = [...path.matchAll(ROOT)].at(-1)
  if (root) return start + root.index
  const word = WORD_START.exec(path)
  return word ? start + word.index + 1 : start
}

interface ImagePath { start: number; end: number; file: string }

function* imagePaths(text: string): Generator<ImagePath> {
  let from = 0
  for (const match of text.matchAll(IMAGE)) {
    const end = match.index + match[0].length
    yield { start: pathStart(text, from, match.index + match[1].length), end, file: match[2] }
    from = end
  }
}

function withFileNames(text: string): string {
  let shown = '', from = 0
  for (const { start, end, file } of imagePaths(text)) {
    shown += text.slice(from, start) + file
    from = end
  }
  return shown + text.slice(from)
}

/** `text` without agy's notes, and with the file name alone for an offloaded image's path. Never for a command or its title. */
export function withoutOffload(text: string): string {
  return withFileNames(text).replace(NOTES, '')
}

/** `value` when it is no more than an offloaded image's path, or `File <path>`, as the file name; anything else unchanged. */
export function offloadedFileName(value: string): string {
  const prefix = value.startsWith('File ') ? 'File ' : ''
  const [only] = imagePaths(value)
  return only?.start === prefix.length && only.end === value.length ? prefix + only.file : value
}

/** Whether `text`, which starts with `NOTE`, may still be inside a whole note, or end right behind it. */
function noteOpen(text: string): boolean {
  const named = withFileNames(text).slice(NOTE.length)
  return 'media_'.startsWith(named) || IN_NOTE.test(named)
}

/** Where a note that more text could still complete starts, its line break included; the end of `text` when there is none. */
function openNote(text: string): number {
  const note = text.lastIndexOf(NOTE), bracket = text.lastIndexOf('[')
  let start = text.length
  if (note >= 0 && noteOpen(text.slice(note))) start = note
  else if (bracket >= 0 && NOTE.startsWith(text.slice(bracket))) start = bracket
  // A whole note right before it still waits for what follows it: that decides about its own line break.
  const before = text[start - 1] === ']' ? text.lastIndexOf(NOTE, start - 1) : -1
  if (before > 0 && text[before - 1] === '\n' && noteOpen(text.slice(before, start))) start = before
  return text[start - 1] === '\n' ? start - 1 : start
}

/**
 * How much of a growing text can be shown: what follows may still turn the rest into a note or an offloaded image's path.
 * Cut only here, the pieces through `withoutOffload` are together the whole text through it.
 */
export function offloadSafeEnd(text: string): number {
  let from = 0
  // A file name at the very end may still grow.
  for (const { end } of imagePaths(text)) if (end < text.length) from = end
  return openNote(text.slice(0, pathStart(text, from, text.length)))
}
