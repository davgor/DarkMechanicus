/**
 * Finds the private details in text the window draws. Text that cannot be read counts as one detail of kind `unread`,
 * which covers all of it and is never shown: nothing is drawn as if it had been checked when it was not.
 */
import { findPrivateDetails, type PrivacyContext, type PrivateDetailKind } from '../../../shared/privacy/privateDetails'

/** `cut`: the last word of a text that was shortened, which may be the start of a detail the finder no longer knows. */
export type ScreenDetailKind = PrivateDetailKind | 'cut' | 'unread'

/** `text.slice(start, end)` is covered. */
interface ScreenDetail {
  start: number
  end: number
  kind: ScreenDetailKind
}

export type FindDetails = (text: string) => ScreenDetail[]

/** Longer text is searched in pieces of about this many characters. */
const PIECE = 64 * 1024
/** How much of the piece before is read again, past the longest value that holds plain spaces: a full name or a home folder. */
const OVERLAP = 512
/** Only a shell's `\ ` continues a value, so any other space may end a piece. */
const SPACE = /(?<!\\)\s/g

/** Covers all of a text, for when nothing can say what is private in it. */
export const coverAll: FindDetails = (text) => (text.trim() === '' ? [] : [{ start: 0, end: text.length, kind: 'unread' }])

/** `finds` in order, those that overlap as one of the longest one's kind. */
function joined(finds: ScreenDetail[]): ScreenDetail[] {
  const result: ScreenDetail[] = []
  for (const find of finds.sort((a, b) => a.start - b.start)) {
    const last = result.at(-1)
    if (last === undefined || find.start >= last.end) {
      result.push({ ...find })
      continue
    }
    if (find.end - find.start > last.end - last.start) last.kind = find.kind
    last.end = Math.max(last.end, find.end)
  }
  return result
}

function spaceFrom(text: string, from: number): number {
  SPACE.lastIndex = from
  return SPACE.exec(text)?.index ?? text.length
}

function findInPieces(text: string, context: PrivacyContext): ScreenDetail[] {
  const overlap = OVERLAP + context.homeDir.length + (context.fullName?.length ?? 0)
  const finds: ScreenDetail[] = []
  let start = 0
  for (;;) {
    const end = start + PIECE + overlap >= text.length ? text.length : spaceFrom(text, start + PIECE + overlap)
    for (const find of findPrivateDetails(text.slice(start, end), context)) {
      finds.push({ start: start + find.start, end: start + find.end, kind: find.kind })
    }
    if (end === text.length) return joined(finds)
    start = spaceFrom(text, end - overlap)
  }
}

/** The shortest text the app cuts short with an ellipsis (`antics/bubbles.ts`); a label such as `Loading…` is shorter. */
const SHORTEST_CUT = 59

/** How much of the end of `before` starts `value`, when the cut fell in a value that holds spaces; 0 when none does. */
function startedLength(before: string, value: string): number {
  const end = before.trimEnd().toLowerCase()
  const whole = value.toLowerCase()
  for (let length = Math.min(whole.length, end.length); length >= whole.search(/\s/) && length > 0; length--) {
    if (end.endsWith(whole.slice(0, length)) && !/[\p{L}\p{N}_]/u.test(end.at(-length - 1) ?? '')) return length + before.length - end.length
  }
  return 0
}

/** What a shortened text may still show of a detail: the word before an ellipsis that ends a line or the text. */
function findCuts(text: string, spaced: readonly string[]): ScreenDetail[] {
  const finds: ScreenDetail[] = []
  for (let end = text.indexOf('…'); end !== -1; end = text.indexOf('…', end + 1)) {
    if (end + 1 < text.length && text[end + 1] !== '\n') continue
    let start = end
    if (end >= SHORTEST_CUT) while (start > 0 && !/\s/.test(text[start - 1]!)) start--
    const before = text.slice(Math.max(0, end - OVERLAP), end)
    start = Math.min(start, ...spaced.map((value) => end - startedLength(before, value)))
    if (start < end) finds.push({ start, end, kind: 'cut' })
  }
  return finds
}

/** The finder for one person's details. */
export function screenFinder(context: PrivacyContext): FindDetails {
  const spaced = [context.fullName?.trim() ?? '', context.homeDir].filter((value) => /\s/.test(value))
  return (text) => {
    if (text.length <= PIECE && text.trim() === '') return []
    try {
      const finds: ScreenDetail[] = text.length <= PIECE ? findPrivateDetails(text, context) : findInPieces(text, context)
      const cuts = findCuts(text, spaced)
      return cuts.length === 0 ? finds : joined([...finds, ...cuts])
    } catch {
      // The search runs out of stack on a run of several MB without a space.
      return coverAll(text)
    }
  }
}

/** The index of the last of `starts` at or before `at`. */
export function partAt(starts: readonly number[], at: number): number {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (starts[middle]! <= at) low = middle
    else high = middle - 1
  }
  return low
}

/**
 * Finds the details in text drawn in several parts, as places in the joined parts. The parts are read twice: run
 * together, for a detail that runs over several (a path with a highlighted piece), and each on its own, for a detail the
 * part beside it would hide (`Samsam@example.com`). `apart` says whether a gap is drawn between two parts: a detail found
 * on its own does not grow over one.
 */
export function findInParts(parts: readonly string[], find: FindDetails, apart: (left: number, right: number) => boolean): ScreenDetail[] {
  if (parts.length === 1) return find(parts[0]!)
  const starts: number[] = []
  let length = 0
  for (const part of parts) {
    starts.push(length)
    length += part.length
  }
  const spaced = starts.map((start, index) => start + index)
  const alone = find(parts.join('\n')).map(({ start, end, kind }) => (
    { start: start - partAt(spaced, start), end: end - partAt(spaced, end - 1), kind }
  ))
  const grown = find(parts.join('')).filter(({ start, end }) => {
    const first = partAt(starts, start)
    const last = partAt(starts, end - 1)
    if (first === last || !alone.some((other) => other.start < end && start < other.end)) return true
    for (let index = first; index < last; index++) if (apart(index, index + 1)) return false
    return true
  })
  return joined([...alone, ...grown])
}
