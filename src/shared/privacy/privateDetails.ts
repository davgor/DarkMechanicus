/**
 * The one list of private details Dark Mechanicus hides for screen sharing: emails, keys, paths in the person's home
 * folder, their account and full name, and IP addresses. The window, the terminals and the notifications all read it
 * from here. An explicit list, never a completeness claim: a key in a format not listed is not found.
 *
 * It only says what to hide on screen. What may be stored is `secretMask.ts`'s decision, which is always on; the grant
 * and claim token patterns are the ones it uses.
 *
 * Every search takes time linear in the text. A pattern starts at a literal or at a run's first character, so a run
 * is never read again from each of its characters, and a path's end is found by a loop that never backtracks.
 */
import { CLAIM_TOKEN } from '../../core/claimTokenMask'
import { GRANT_TOKEN } from '../../core/storedSecrets'

export type PrivateDetailKind = 'email' | 'token' | 'path' | 'user' | 'ip'

/** `text.slice(start, end)` is private. */
interface PrivateDetail {
  start: number
  end: number
  kind: PrivateDetailKind
}

/** Whose details they are, as main reads them from the system. An empty or missing value finds nothing of its own. */
export interface PrivacyContext {
  readonly homeDir: string
  readonly userName: string
  readonly fullName?: string
}

/** The kind of finds that overlap is the strongest one's. */
const STRENGTH: Record<PrivateDetailKind, number> = { token: 4, email: 3, path: 2, ip: 1, user: 0 }

/** The words drawn in place of a detail nothing can cover. */
export const PLACEHOLDERS: Record<PrivateDetailKind, string> = {
  email: '[hidden email]',
  token: '[hidden key]',
  path: '[hidden path]',
  user: '[hidden user name]',
  ip: '[hidden address]'
}

const WORD = String.raw`[\p{L}\p{N}_]`
/** Right after a line break or tab written out as code writes it (`\n`), whose letter is no part of the next word. */
const AFTER_BREAK = String.raw`(?<=\\[nrt])`
/** Where a word may start. */
const WORD_START = `(?:(?<!${WORD})|${AFTER_BREAK})`

/**
 * A terminal's color or style code: its escape character as it is, written out (`\u001b[90m`) or lost (`[90m`). Its
 * last letter would read as part of the word after it, so a search reads each code as `COLOR`s of the same length.
 */
const ESCAPE = '\u001b'
const TERMINAL_CODE = new RegExp(String.raw`(?:[${ESCAPE}\u241b]|\\(?:u001b|x1b|0?33|e))\[[\d;:?]*[a-z]|\[\d[\d;:]*m`, 'gi')
const COLOR = '\0'

/** The one byte of a character, and the bytes of a longer one, each after the first with its own percent sign. */
const ONE_BYTE = '[0-7][0-9A-Fa-f]'
const MORE_BYTES = `(?:${['[CDcd][0-9A-Fa-f]', '[Ee][0-9A-Fa-f]', '[Ff][0-4]']
  .map((first, more) => `${first}(?:%(?:25)*[89ABab][0-9A-Fa-f]){${more + 1}}`).join('|')})`
/**
 * Several one-byte characters in a row, read in one step; a `%25` may belong to what follows it. Bounded, as a pattern
 * that repeats a group millions of times runs out of stack.
 */
const RUN = `(?:%(?!25)${ONE_BYTE}){5,1000}`
/** One character takes no more than this, unless its percent signs are encoded again; a `RUN` takes more. */
const LONGEST_CHARACTER = '%F0%9F%98%80'.length
const IN_CODE = String.raw`\\{1,4}(?:u[0-9A-Fa-f]{4}|x[0-9A-Fa-f]{2})`

/**
 * One character written as an address (`%2F`, again encoded `%252F`, or the bytes of a longer one, `%C3%A9`) or as code
 * (`\u003c`, `\x3d`, with the backslash itself escaped or not) writes it. The `%25` of `%25C3%25A9` is a percent sign.
 */
const ENCODED = new RegExp(`${RUN}|%(?:25)*${ONE_BYTE}|%${MORE_BYTES}|${IN_CODE}`, 'g')
/** The same, but `%25C3%25A9` is the longer character encoded again. */
const ENCODED_AGAIN = new RegExp(`${RUN}|%(?:25)*(?:${MORE_BYTES}|${ONE_BYTE})|${IN_CODE}`, 'g')
/** Where the two read a text differently. */
const LONGER_AGAIN = new RegExp(`%(?:25)+${MORE_BYTES}`, 'g')
/** A space that was written encoded: part of the path or name around it, as `%20` is, yet no part of a word. */
const ENCODED_SPACE = '\uE020'

/** Each format is known by its own prefix; a run that starts with none is left at its first character. */
const KEY_FORMATS = new RegExp(
  `${WORD_START}(?:${[
    // GitHub: personal, OAuth, app and refresh tokens. An app's newer token ends in a JWT, dots included.
    String.raw`gh[oprsu]_[A-Za-z0-9_]{16,}(?:\.[A-Za-z0-9_-]{16,}){0,2}`,
    'github_pat_[A-Za-z0-9_]{16,}',
    // Anthropic and OpenAI. The bare prefix needs a longer rest, as `sk-folding-cube` is a style's name.
    'sk-(?:ant|proj)-[A-Za-z0-9_-]{6,}',
    'sk-[A-Za-z0-9_-]{16,}',
    'xox[abprs]-[A-Za-z0-9-]{10,}',
    '(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])',
    'AIza[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])',
    // A JWT. Never after a hyphen, which its parts hold: `eyJ…-eyJ…` is one run, read once.
    String.raw`(?<!-)eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{10,}`
  ].join('|')})`,
  'gu'
)

/** Read from its `@`: the name before it is captured, the domain after it ends in a label that starts with a letter. */
const EMAIL = /@(?<=([\p{L}\p{N}._%+-]+)@)(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]*[\p{L}\p{N}]/gu

const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|[01]?\d?\d)`
/** Four numbers and no more: `1.2.3.4.5` and `v1.2.3.4` are versions. */
const IPV4 = new RegExp(String.raw`(?:(?<![\p{L}\p{N}_.])|${AFTER_BREAK})${OCTET}(?:\.${OCTET}){3}(?!${WORD}|\.\d)`, 'gu')
/** A whole run of hex digits and colons, which `ipv6In` then checks. Read from its first colon; the digits before are captured. */
const HEX_RUN = /:(?<=(?<![0-9a-f:])([0-9a-f]*):)[0-9a-f:]+/gi
/** Eight groups of four and the seven colons between them. */
const LONGEST_IPV6 = 39

/** What no path holds unquoted, or what ends one in a sentence, a list or code. */
const PATH_END = String.raw`\s\p{Cc}"'\x60<>|:;,*?(){}\[\]`
/** A color code beside a separator, as tools print a folder and its file in two colors. */
const COLOR_IN_PATH = String.raw`\0{1,64}(?:(?=[\\/])|(?<=[\\/]\0{1,64})(?=[^${PATH_END}]))`

/**
 * The next piece of a path written with slashes, read one after another. A slash may be written `\/`, as JSON does; any
 * other backslash but a shell's `\ ` ends the path.
 */
const SLASHES = new RegExp(String.raw`[^${PATH_END}\\]+|\\{1,4}/|\\ |${COLOR_IN_PATH}`, 'uy')
/** The next piece of a Windows path, which may mix both slashes. */
const BACKSLASHES = new RegExp(String.raw`[^${PATH_END}]+|${COLOR_IN_PATH}`, 'uy')

const SLASH = String.raw`\\{0,4}/{1,3}`
/** The same where a path starts, read from its first `/`: the backslashes before it, after `before`, are captured. */
const firstSlash = (before = ''): string => String.raw`/(?<=(${before}\\{0,4})/)/{0,2}`
const EITHER_SLASH = String.raw`[\\/]{1,4}`
/** A home folder's name ends here: `/Users/sam-old` and `/Users/sam.old` are someone else's. */
const NAME_END = String.raw`(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])`
const DRIVE = `${WORD_START}[a-z]:`

/** The start of a path in the home folder, less the backslashes it captures before it, and the pieces the rest is made of. */
interface PathStart {
  pattern: RegExp
  piece: RegExp
}

const TILDE = String.raw`(?:(?<![\p{L}\p{N}_.~/\\%+-])|${AFTER_BREAK})~`
const TILDE_PATHS: readonly PathStart[] = [
  { pattern: new RegExp(String.raw`${TILDE}${SLASH}(?=[^${PATH_END}\\/])`, 'gu'), piece: SLASHES },
  { pattern: new RegExp(String.raw`${TILDE}\\{1,4}(?=[^${PATH_END}\\/])`, 'gu'), piece: BACKSLASHES }
]

/** What is searched for one person. */
interface PersonPatterns {
  paths: readonly PathStart[]
  names: RegExp | null
  gap: RegExp
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`)
}

/** `name` as a path holds it: a space may be a shell's `\ ` or an address's `%20`. */
function folderName(name: string): string {
  return escaped(name).replaceAll(' ', String.raw`(?:\\? |%20|${ENCODED_SPACE})`)
}

/** The short name Windows gives a folder whose name is no 8.3 one, as its temp folder's path holds it: `DAVIDG~1`. */
function shortNames(name: string): string[] {
  return /^[^ .]{1,8}$/.test(name) ? [] : [String.raw`${escaped(name.replace(/[ .]/g, '').slice(0, 6))}~\d`]
}

/** The folders systems keep home folders in, with any of `names` in them. */
function usualHomes(names: readonly string[]): PathStart[] {
  if (names.length === 0) return []
  const spelled = names.map(folderName).join('|')
  const windows = [spelled, ...names.flatMap(shortNames)].join('|')
  return [
    { pattern: new RegExp(`${firstSlash()}(?:Users|home)${SLASH}(?:${spelled})${NAME_END}`, 'giu'), piece: SLASHES },
    {
      pattern: new RegExp(
        String.raw`(?:${DRIVE}${EITHER_SLASH}|\\{1,4})(?:Users|Documents and Settings)${EITHER_SLASH}(?:${windows})${NAME_END}`,
        'giu'
      ),
      piece: BACKSLASHES
    }
  ]
}

/** A home folder kept anywhere else, such as `/root` or `D:\Profiles\sam`, as it is. */
function homeElsewhere(folders: readonly string[], posix: boolean): PathStart {
  const before = String.raw`(?:(?<![\p{L}\p{N}_.~-])|${AFTER_BREAK})`
  const start = posix ? firstSlash(before) : before
  const spelled = folders.map(folderName).join(posix ? SLASH : EITHER_SLASH)
  return { pattern: new RegExp(`${start}${spelled}${NAME_END}`, 'giu'), piece: posix ? SLASHES : BACKSLASHES }
}

function homePaths({ homeDir, userName }: PrivacyContext): PathStart[] {
  const posix = homeDir.startsWith('/')
  const folders = homeDir.split(/[\\/]+/).filter((folder) => folder !== '')
  // A bare drive names no one.
  const own = posix || folders.length > 1 ? folders.at(-1) : undefined
  const usual = usualHomes([...new Set([userName.trim(), own ?? ''])].filter((name) => name !== ''))
  if (own === undefined || /^(?:Users|home)$/i.test(folders.at(-2) ?? '')) return usual
  return [...usual, homeElsewhere(folders, posix)]
}

function personNames({ userName, fullName = '' }: PrivacyContext): RegExp | null {
  // A Windows domain may keep the full name as `Vimes, Sam`.
  const [last = '', first = ''] = fullName.split(',').map((part) => part.trim())
  const inOrder = first === '' ? '' : `${first} ${last}`.trim()
  const names = [fullName.trim(), inOrder, userName.trim()].filter((name) => name !== '').sort((a, b) => b.length - a.length)
  if (names.length === 0) return null
  const spelled = names.map((name) => name.split(/\s+/).map(escaped).join(String.raw`[\s${ENCODED_SPACE}]{1,4}`)).join('|')
  return new RegExp(`${WORD_START}(?:${spelled})(?!${WORD})`, 'giu')
}

/**
 * A space that no find reaches across, however the text is read, so what is on one side never changes what is found on
 * the other. Only a shell's `\ `, a name and a folder's name hold a space. So it is none after a backslash, written as it
 * is or encoded (`%5C`, `\x5c`), nor before what may start a later word of a name: one of its first letters, more space or
 * an encoded character.
 */
function gapBetweenFinds({ homeDir, userName, fullName = '' }: PrivacyContext): RegExp {
  // Each word of a name, as another order of them is a name too; of a folder, what follows its spaces.
  const names = [userName.trim(), fullName.trim()].filter((name) => name !== '').map((name) => ` ${name}`)
  const starts = [...names, homeDir, 'Documents and Settings'].flatMap((text) => [...text.matchAll(/\s+([^\s\\/]?)/gu)])
    // A folder's name that ends in a space goes on with anything.
    .map(([, start]) => (start === '' ? String.raw`\s\S` : String.raw`\u{${start!.codePointAt(0)!.toString(16)}}`))
  return new RegExp(String.raw` (?<![\\c] )(?=[^\s%\\${ENCODED_SPACE}${starts.join('')}])`, 'iuy')
}

/** A context's patterns, built once: one context serves every text of a window. */
const personPatterns = new WeakMap<PrivacyContext, PersonPatterns>()

function patternsOf(context: PrivacyContext): PersonPatterns {
  let patterns = personPatterns.get(context)
  if (patterns === undefined) {
    patterns = { paths: [...homePaths(context), ...TILDE_PATHS], names: personNames(context), gap: gapBetweenFinds(context) }
    personPatterns.set(context, patterns)
  }
  return patterns
}

function addMatches(finds: PrivateDetail[], text: string, kind: PrivateDetailKind, pattern: RegExp): void {
  pattern.lastIndex = 0
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    finds.push({ start: match.index, end: pattern.lastIndex, kind })
  }
}

function addEmails(finds: PrivateDetail[], text: string): void {
  for (const match of text.matchAll(EMAIL)) {
    const name = match[1]!
    const start = match.index - name.length
    // In `\nsam@example.com` the `n` is the line break's.
    const written = name.length > 1 && text[start - 1] === '\\' && /^[nrt]/.test(name)
    finds.push({ start: written ? start + 1 : start, end: match.index + match[0].length, kind: 'email' })
  }
}

/** Where the path that is known up to `from` ends; a sentence's last sign and a closing quote's backslash stay out. */
function pathEnd(text: string, from: number, piece: RegExp): number {
  let end = from
  piece.lastIndex = end
  while (piece.test(text)) end = piece.lastIndex
  while (end > from && '.!\\'.includes(text[end - 1]!)) end--
  return end
}

function addPaths(finds: PrivateDetail[], text: string, { pattern, piece }: PathStart): void {
  pattern.lastIndex = 0
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const end = pathEnd(text, pattern.lastIndex, piece)
    const before = match[1]
    finds.push({ start: before === undefined ? match.index : match.index - before.length, end, kind: 'path' })
    pattern.lastIndex = end
  }
}

const ENDS_IN_WORD = new RegExp(`${WORD}$`, 'u')
const STARTS_WITH_WORD = new RegExp(`^${WORD}`, 'u')

/** Eight groups, or fewer around the one `::` that leaves zeros out. */
function isIpv6(text: string): boolean {
  if (text.length > LONGEST_IPV6) return false
  const halves = text.split('::')
  const groups = halves.flatMap((half) => (half === '' ? [] : half.split(':')))
  const counted = halves.length === 1 ? groups.length === 8 : halves.length === 2 && groups.length > 0 && groups.length < 8
  return counted && groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))
}

/**
 * How much of `run` is a label's end, as in `addr:fe80::1` and `interface:fe80::1`, whose last letters are hex ones.
 * Null for code such as `std::add`: two colons after a word lead no address.
 */
function labelLength(run: string, before: string): number | null {
  const touched = ENDS_IN_WORD.test(before) && !/^\\[nrt]$/.test(before)
  if (!touched && !run.startsWith(':')) return 0
  const label = /^[0-9a-f]*:(?!:)/i.exec(run)
  if (label !== null) return label[0].length
  return touched ? null : 0
}

/** The IPv6 address a `HEX_RUN` is, without a label before it or a clause's colon after it (`on fe80::1: done`). */
function ipv6In(text: string, run: string, at: number): PrivateDetail | null {
  const label = labelLength(run, text.slice(Math.max(0, at - 2), at))
  const after = at + run.length
  if (label === null || STARTS_WITH_WORD.test(text.slice(after, after + 2))) return null
  const start = at + label
  const end = /(?<!:):$/.test(run) ? after - 1 : after
  return isIpv6(text.slice(start, end)) ? { start, end, kind: 'ip' } : null
}

function addAddresses(finds: PrivateDetail[], text: string): void {
  addMatches(finds, text, 'ip', IPV4)
  for (const match of text.matchAll(HEX_RUN)) {
    const digits = match[1]!
    const found = ipv6In(text, digits + match[0], match.index - digits.length)
    if (found !== null) finds.push(found)
  }
}

/** Whether each find ends before the next one starts. */
function areApart(finds: readonly PrivateDetail[]): boolean {
  let end = 0
  let apart = 0
  while (apart < finds.length && finds[apart]!.start >= end) end = finds[apart++]!.end
  return apart === finds.length
}

/**
 * `finds` in text order, those that overlap as one that covers them all and has the strongest one's kind. A text can hold
 * hundreds of thousands, most often one kind in order, which one comparison each then tells.
 */
function merged(finds: PrivateDetail[]): PrivateDetail[] {
  if (areApart(finds)) return finds
  const result: PrivateDetail[] = []
  let last: PrivateDetail | undefined
  for (const find of finds.sort((a, b) => a.start - b.start)) {
    if (last === undefined || find.start >= last.end) {
      last = find
      result.push(find)
      continue
    }
    last.end = Math.max(last.end, find.end)
    if (STRENGTH[find.kind] > STRENGTH[last.kind]) last.kind = find.kind
  }
  return result
}

/** The byte whose two hex digits end before `end`. */
function byteBefore(written: string, end: number): number {
  const high = written.charCodeAt(end - 2)
  const low = written.charCodeAt(end - 1)
  // The low four bits of a digit are its value, and of a letter of either case nine less.
  return (((high & 15) + (high > 57 ? 9 : 0)) << 4) | ((low & 15) + (low > 57 ? 9 : 0))
}

/** The first character that takes two, three and four bytes; one written in more than it takes is none. */
const FIRST_OF_LENGTH = [0x80, 0x800, 0x10000]

/** The character whose bytes an address writes, each after its own `%`, or null for bytes that are none. */
function characterOfBytes(written: string): string | null {
  let code = byteBefore(written, written.length)
  if (code < 0x80) return String.fromCharCode(code)
  code &= 0x3f
  let more = 0
  for (let sign = written.lastIndexOf('%'); sign > 0; sign = written.lastIndexOf('%', sign - 1)) {
    more += 1
    const byte = byteBefore(written, sign)
    code |= (byte & (byte < 0xc0 ? 0x3f : 0x3f >> more)) << (6 * more)
  }
  if (code < FIRST_OF_LENGTH[more - 1]! || code > 0x10ffff || (code >= 0xd800 && code < 0xe000)) return null
  return String.fromCodePoint(code)
}

/** The one character a match of `ENCODED` or `ENCODED_AGAIN` stands for, or null for bytes that are none. */
function character(written: string): string | null {
  if (!written.startsWith('\\')) return characterOfBytes(written)
  const { length } = written
  const low = byteBefore(written, length)
  return String.fromCharCode(written[length - 3] === 'x' ? low : (byteBefore(written, length - 2) << 8) | low)
}

/** Whether a match longer than one character's is a `RUN`, whose every third character is a percent sign. */
function isRun(written: string): boolean {
  return written[3] === '%' && written[1]! < '8'
}

/** What a match reads as: itself when its bytes are no character. */
function readOnce(written: string): string {
  const read = written.length > LONGEST_CHARACTER && isRun(written) ? decodeURIComponent(written) : character(written) ?? written
  return read.replaceAll(' ', ENCODED_SPACE)
}

/**
 * A text with its encoded characters as they read, in parts: each starts at `starts` in it and at `written` in the text it
 * was read from, where each of the part's characters takes `steps`. A start past every text ends them.
 */
interface Decoded {
  text: string
  starts: Uint32Array
  written: Uint32Array
  steps: Uint8Array
}

/**
 * `text` with the characters `encoded` matches as they read; null without any. A page can hold hundreds of thousands, and
 * a coverage run counts each call and branch here, so a run is read in one step, and each writing once for a text.
 */
function decoded(text: string, encoded: RegExp): Decoded | null {
  if (text.search(encoded) === -1) return null
  // The shortest writing takes three characters and adds one part; a run takes fifteen or more and adds two.
  const most = Math.ceil(text.length / 3) + 2
  const starts = new Uint32Array(most)
  const written = new Uint32Array(most)
  const steps = new Uint8Array(most).fill(1)
  const known = new Map<string, string>()
  let count = 1
  let saved = 0
  const result = text.replace(encoded, (match, index: number) => {
    let read = known.get(match)
    if (read === undefined) {
      read = readOnce(match)
      known.set(match, read)
    }
    if (match.length > LONGEST_CHARACTER && isRun(match)) {
      starts[count] = index - saved
      written[count] = index
      steps[count++] = 3
    }
    const end = index + match.length
    saved += match.length - read.length
    starts[count] = end - saved
    written[count++] = end
    return read
  })
  if (saved === 0) return null
  starts[count] = 0xffffffff
  return { text: result, starts, written, steps }
}

/**
 * Moves the finds after the first `from` from the decoded text to the one it was read from. Each pattern's are nearly in
 * order, so the next part is near.
 */
function moveToWritten(finds: readonly PrivateDetail[], from: number, { starts, written, steps }: Decoded): void {
  let part = 0
  for (let index = from; index < finds.length; index++) {
    const find = finds[index]!
    const { start, end } = find
    while (starts[part]! > start) part--
    while (starts[part + 1]! <= start) part++
    find.start = written[part]! + (start - starts[part]!) * steps[part]!
    while (starts[part + 1]! <= end) part++
    find.end = written[part]! + (end - starts[part]!) * steps[part]!
  }
}

/** Adds what each pattern finds in `text` to `finds`. */
function search(finds: PrivateDetail[], text: string, context: PrivacyContext): void {
  const { paths, names } = patternsOf(context)
  for (const pattern of [GRANT_TOKEN, CLAIM_TOKEN, KEY_FORMATS]) addMatches(finds, text, 'token', pattern)
  addEmails(finds, text)
  for (const start of paths) addPaths(finds, text, start)
  if (names !== null) addMatches(finds, text, 'user', names)
  addAddresses(finds, text)
}

function isGap(text: string, gap: RegExp, at: number): boolean {
  gap.lastIndex = at
  return gap.test(text)
}

/**
 * `text` up to the last character that may be encoded again, with spaces in place of all that no such character shares
 * the text between two gaps with: both readings find the same there. Null when there is no such character.
 */
function readAgain(text: string, gap: RegExp): string | null {
  let result = ''
  let end = 0
  LONGER_AGAIN.lastIndex = 0
  for (let match = LONGER_AGAIN.exec(text); match !== null; match = LONGER_AGAIN.exec(text)) {
    let start = text.lastIndexOf(' ', match.index)
    while (start > end && !isGap(text, gap, start)) start = text.lastIndexOf(' ', start - 1)
    start = Math.max(start, end)
    let next = text.indexOf(' ', LONGER_AGAIN.lastIndex)
    while (next !== -1 && !isGap(text, gap, next)) next = text.indexOf(' ', next + 1)
    if (next === -1) next = text.length
    result += ' '.repeat(start - end) + text.slice(start, next)
    end = next
    LONGER_AGAIN.lastIndex = end
  }
  if (end === 0) return null
  // With the gap itself, as a token may be one cut short where a text ends.
  return end < text.length ? `${result} ` : result
}

/**
 * Every private detail in `text`, in order and none overlapping. Text with encoded characters is read as it is and
 * decoded, and in both ways where a longer character may be encoded again, as either can hold a detail the other breaks.
 */
export function findPrivateDetails(text: string, context: PrivacyContext): PrivateDetail[] {
  // Every terminal code holds a `[`, and looking for one is far cheaper than trying the pattern at each character.
  const read = text.includes('[') ? text.replace(TERMINAL_CODE, (code) => COLOR.repeat(code.length)) : text
  const finds: PrivateDetail[] = []
  search(finds, read, context)
  const again = readAgain(read, patternsOf(context).gap)
  for (const plain of [decoded(read, ENCODED), again === null ? null : decoded(again, ENCODED_AGAIN)]) {
    if (plain === null) continue
    const from = finds.length
    search(finds, plain.text, context)
    moveToWritten(finds, from, plain)
  }
  return merged(finds)
}

/** `text` with words in place of every private detail, for where nothing can cover it, such as a notification. */
export function withoutPrivateDetails(text: string, context: PrivacyContext): string {
  let result = ''
  let at = 0
  for (const { start, end, kind } of findPrivateDetails(text, context)) {
    result += text.slice(at, start) + PLACEHOLDERS[kind]
    at = end
  }
  return result + text.slice(at)
}
