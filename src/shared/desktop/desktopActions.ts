import { z } from 'zod'

/**
 * The computer operations of the desktop control pipe: what the `computer_*` tools of an Antigravity chat's computer
 * server ask of main, and what main answers (`src/main/desktopControl/desktopActions.ts`). Every argument comes from a
 * model, so each is bounded here. The acting chat comes from the caller's grant, never from the request.
 */

/** Makes the chat bridge script (`src/mcp/chatBridge.ts`) the computer server: the computer tools and nothing else. */
export const COMPUTER_SERVER_ARG = '--computer'

/** The longest edge of a whole-desktop screenshot. */
export const DESKTOP_IMAGE_MAX_EDGE = 1920
/** The most elements `computer_tree` lists. */
export const TREE_MAX_ELEMENTS = 300
const TYPE_MAX_CHARS = 4000
const SCROLL_MAX_STEPS = 50

/** A chat image is at most 10 MiB (`CHAT_IMAGE_MAX_BYTES`); its base64, with room for the reply around it. */
const IMAGE_BASE64_CHARS = Math.ceil((10 * 1024 * 1024) / 3) * 4
const IMAGE_RESPONSE_BYTES = IMAGE_BASE64_CHARS + 16 * 1024
const TREE_RESPONSE_BYTES = 512 * 1024

const MODIFIERS: Readonly<Record<string, number>> = { ctrl: 0x11, shift: 0x10, alt: 0x12, win: 0x5b }
/** The named keys, as Windows virtual-key codes; letters, digits and F1 to F24 are computed. */
const NAMED_KEYS: Readonly<Record<string, number>> = {
  ...MODIFIERS,
  enter: 0x0d, tab: 0x09, escape: 0x1b, space: 0x20, backspace: 0x08, delete: 0x2e, insert: 0x2d,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  plus: 0xbb, comma: 0xbc, minus: 0xbd, period: 0xbe, capslock: 0x14, printscreen: 0x2c, menu: 0x5d
}

function keyCode(name: string): number | undefined {
  if (/^[a-z0-9]$/.test(name)) return name.toUpperCase().charCodeAt(0)
  const fn = /^f([1-9]|1\d|2[0-4])$/.exec(name)
  if (fn) return 0x6f + Number(fn[1])
  return Object.hasOwn(NAMED_KEYS, name) ? NAMED_KEYS[name] : undefined
}

/** The virtual-key codes of `ctrl+shift+s`, in press order: modifiers, then one key. Null for anything else. */
export function keyCodes(keys: string): number[] | null {
  const names = keys.toLowerCase().split('+')
  if (new Set(names).size !== names.length || !names.slice(0, -1).every((name) => Object.hasOwn(MODIFIERS, name))) return null
  const codes = names.map(keyCode)
  return codes.every((code) => code !== undefined) ? codes : null
}

const coordinate = z.number().int().min(0).max(32_767)
const steps = z.number().int().min(-SCROLL_MAX_STEPS).max(SCROLL_MAX_STEPS)
/** Typed text: line breaks and tabs are typed as Enter and Tab, any other control character is refused. */
const typed = z.string().min(1).max(TYPE_MAX_CHARS).refine((value) => !/[^\P{Cc}\r\n\t]/u.test(value), 'Control characters cannot be typed.')

const op = <Name extends string, Args extends z.ZodType>(name: Name, args: Args) => z.strictObject({ op: z.literal(name), args })

export const COMPUTER_OPERATION_SCHEMAS = [
  op('computer_screenshot', z.strictObject({
    area: z.enum(['window', 'desktop']).optional().describe('`window` (default): the window in front, at full size. `desktop`: every monitor, scaled down.')
  })),
  op('computer_tree', z.strictObject({})),
  op('computer_click', z.strictObject({
    x: coordinate, y: coordinate,
    button: z.enum(['left', 'right', 'middle']).optional().describe('`left` by default.'),
    count: z.number().int().min(1).max(3).optional().describe('2 for a double click. 1 by default.')
  })),
  op('computer_type', z.strictObject({ text: typed.describe('A line break presses Enter and a tab presses Tab.') })),
  op('computer_key', z.strictObject({
    keys: z.string().min(1).max(40).refine((value) => keyCodes(value) !== null, 'Use ctrl, shift, alt or win, then one key, joined by +.')
      .describe('One key, or modifiers and one key: `enter`, `ctrl+s`, `alt+f4`. Keys: a-z, 0-9, f1-f24, enter, tab, escape, space, backspace, delete, insert, up, down, left, right, home, end, pageup, pagedown, plus, minus, comma, period, capslock, printscreen, menu, ctrl, shift, alt, win.')
  })),
  op('computer_scroll', z.strictObject({
    x: coordinate, y: coordinate,
    dx: steps.optional().describe('Wheel steps to the right; negative is left.'),
    dy: steps.optional().describe('Wheel steps down; negative is up.')
  }).refine(({ dx, dy }) => (dx ?? 0) !== 0 || (dy ?? 0) !== 0, 'Give dx or dy.')),
  op('computer_drag', z.strictObject({ fromX: coordinate, fromY: coordinate, toX: coordinate, toY: coordinate }))
] as const
export type ComputerOperation = z.infer<(typeof COMPUTER_OPERATION_SCHEMAS)[number]>

export function isComputerOperation<Op extends { op: string }>(operation: Op): operation is Extract<Op, ComputerOperation> {
  return COMPUTER_OPERATION_SCHEMAS.some((schema) => schema.shape.op.value === operation.op)
}

/** The window in front, so the model can see where its input went; null when there is none. */
const windowSchema = z.strictObject({ title: z.string().max(200), process: z.string().max(260) }).nullable()
const size = z.number().int().min(1)
const screenshotSchema = z.strictObject({
  image: z.string().max(IMAGE_BASE64_CHARS), width: size, height: size, shows: z.enum(['window', 'desktop']), window: windowSchema
})
const treeSchema = z.strictObject({
  elements: z.array(z.strictObject({
    name: z.string().max(120), type: z.string().max(40), x: coordinate, y: coordinate, width: size, height: size
  })).max(TREE_MAX_ELEMENTS),
  truncated: z.boolean(), window: windowSchema
})
const actedSchema = z.strictObject({ acted: z.literal(true), window: windowSchema })
export const COMPUTER_RESULT_SCHEMAS = [screenshotSchema, treeSchema, actedSchema] as const
export type ComputerScreenshot = z.infer<typeof screenshotSchema>
export type ComputerTree = z.infer<typeof treeSchema>
export type ComputerActed = z.infer<typeof actedSchema>

/** The largest reply of a computer operation; undefined for one that keeps the pipe's own bound. */
export function computerResponseBytes(name: string): number | undefined {
  if (name === 'computer_screenshot') return IMAGE_RESPONSE_BYTES
  return name === 'computer_tree' ? TREE_RESPONSE_BYTES : undefined
}

export const COMPUTER_ERROR_CODES = ['computer_off', 'no_screenshot', 'outside_image', 'no_window', 'desktop_blocked', 'computer_failed'] as const
type ComputerErrorCode = (typeof COMPUTER_ERROR_CODES)[number]
export const COMPUTER_ERROR_MESSAGES: Readonly<Record<ComputerErrorCode, string>> = {
  computer_off: 'Desktop control is not on for this chat. Only the person can turn it on.',
  no_screenshot: 'Take a computer_screenshot first: coordinates are pixels of the last one.',
  outside_image: 'Invalid input: the point is outside the last screenshot.',
  no_window: 'No window is in front. Take a computer_screenshot of the desktop.',
  desktop_blocked: 'Windows refused it: the desktop is locked or cannot be reached.',
  computer_failed: 'The desktop helper could not do it.'
}
