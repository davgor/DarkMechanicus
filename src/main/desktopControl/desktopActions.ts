/**
 * The computer operations of the control pipe (`shared/desktop/desktopActions.ts`), run by the desktop helper.
 *
 * Only the chat that holds desktop control may act, and only while its control is active. The chat is the caller's own,
 * from its live grant, so a request cannot name another one. That is checked when an operation starts, again right before
 * the helper is asked (nothing is awaited in between), and once more before its answer leaves: a screenshot taken as
 * control ended is dropped. The pipe runs one chat's computer operations one at a time (`controlPipe.ts`).
 *
 * Coordinates are pixels of the chat's last screenshot; main maps them to the screen. Within that image nothing is
 * filtered: the person gave the chat the whole desktop (docs/design/desktop-control.md).
 */
import { CHAT_IMAGE_MAX_BYTES } from '../../shared/agents/chat'
import { NamingControlError } from '../../shared/agents/chatNaming'
import {
  DESKTOP_IMAGE_MAX_EDGE, isComputerOperation, keyCodes, TREE_MAX_ELEMENTS,
  type ComputerActed, type ComputerOperation, type ComputerScreenshot, type ComputerTree
} from '../../shared/desktop/desktopActions'
import type { AgentChatSessions } from '../agentChat/agentChatSessions'
import type { NamingDispatcher, NamingOperationContext } from '../naming/controlPipe'
import type { DesktopControl } from './desktopControl'
import type { DesktopHelper, ScreenRect } from './desktopHelper'

/** The chat image store takes no longer side. */
const WINDOW_MAX_EDGE = 8000
/** How long the helper may read a window's elements: a browser page can have thousands. */
const TREE_MAX_MS = 5000

interface DesktopActionsDeps {
  control: Pick<DesktopControl<unknown>, 'owner'>
  /** The running helper of the chat that holds control, one per time control is turned on; null when there is none. */
  helper: () => DesktopHelper | null
  sessions: Pick<AgentChatSessions, 'addComputerScreen'>
}

/** The chat's last screenshot: its size and the part of the screen it shows. */
interface Frame { width: number; height: number; screen: ScreenRect }

/** The screen pixel under the middle of an image pixel. */
function toScreen({ width, height, screen }: Frame, x: number, y: number): { x: number; y: number } {
  if (x >= width || y >= height) throw new NamingControlError('outside_image')
  return { x: screen.x + Math.floor((x + 0.5) * screen.width / width), y: screen.y + Math.floor((y + 0.5) * screen.height / height) }
}

/** The part of a screen rectangle the image shows, in image pixels; null when it shows none of it. */
function toImage({ width, height, screen }: Frame, rect: ScreenRect): ScreenRect | null {
  const scaleX = width / screen.width, scaleY = height / screen.height
  const x = Math.max(0, Math.floor((rect.x - screen.x) * scaleX)), y = Math.max(0, Math.floor((rect.y - screen.y) * scaleY))
  const right = Math.min(width, Math.ceil((rect.x + rect.width - screen.x) * scaleX))
  const bottom = Math.min(height, Math.ceil((rect.y + rect.height - screen.y) * scaleY))
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null
}

type Ask = DesktopHelper['request']

async function screenshot(ask: Ask, area: 'window' | 'desktop'): Promise<{ frame: Frame; reply: ComputerScreenshot }> {
  const maxEdge = area === 'desktop' ? DESKTOP_IMAGE_MAX_EDGE : WINDOW_MAX_EDGE
  const { png, width, height, screen, window } = await ask('screenshot', { area, maxEdge, maxBytes: CHAT_IMAGE_MAX_BYTES })
  return { frame: { width, height, screen }, reply: { image: png, width, height, shows: area, window } }
}

async function tree(ask: Ask, frame: Frame): Promise<ComputerTree> {
  const { elements, truncated, window } = await ask('tree', { maxElements: TREE_MAX_ELEMENTS, maxMs: TREE_MAX_MS })
  const shown = elements.flatMap(({ name, type, ...rect }) => {
    const bounds = toImage(frame, rect)
    return bounds === null ? [] : [{ name, type, ...bounds }]
  })
  return { elements: shown, truncated, window }
}

/** The mouse operations: each names points of the chat's last screenshot. */
type PointOperation = Extract<ComputerOperation, { op: 'computer_click' | 'computer_scroll' | 'computer_drag' }>

async function point(ask: Ask, frame: Frame, { op, args }: PointOperation): Promise<ComputerActed> {
  if (op === 'computer_drag') {
    const from = toScreen(frame, args.fromX, args.fromY), to = toScreen(frame, args.toX, args.toY)
    return { acted: true, ...await ask('drag', { ...from, toX: to.x, toY: to.y }) }
  }
  const at = toScreen(frame, args.x, args.y)
  if (op === 'computer_scroll') return { acted: true, ...await ask('scroll', { ...at, dx: args.dx ?? 0, dy: args.dy ?? 0 }) }
  return { acted: true, ...await ask('click', { ...at, button: args.button ?? 'left', count: args.count ?? 1 }) }
}

export function createDesktopActions({ control, helper, sessions }: DesktopActionsDeps): NamingDispatcher {
  /** By helper, so a new turn of control starts without a screenshot. */
  const frames = new WeakMap<DesktopHelper, Frame>()

  /** The caller's helper, if the caller may act now. */
  const acting = ({ binding }: NamingOperationContext): DesktopHelper => {
    const owner = control.owner(), running = helper()
    if (owner === null || owner.chatId !== binding.chatId || owner.folder !== binding.folder || owner.phase !== 'active' || running === null) {
      throw new NamingControlError('computer_off')
    }
    return running
  }

  return async (operation, context) => {
    if (!isComputerOperation(operation)) throw new NamingControlError('invalid_request')
    const turn = acting(context)
    const assertTurn = (): void => { if (acting(context) !== turn) throw new NamingControlError('computer_off') }
    /** The only way to the helper. */
    const ask: Ask = async (cmd, args) => {
      context.assertActive()
      assertTurn()
      const data = await turn.request(cmd, args)
      assertTurn()
      context.assertActive()
      return data
    }
    switch (operation.op) {
      case 'computer_screenshot': {
        const { frame, reply } = await screenshot(ask, operation.args.area ?? 'window')
        // Only an image its caller still waits for: the chat clicks by the last one it got.
        return context.publish(() => {
          assertTurn()
          frames.set(turn, frame)
          sessions.addComputerScreen(context.binding.chatId, Buffer.from(reply.image, 'base64'))
          return reply
        })
      }
      case 'computer_type': return { acted: true, ...await ask('type', { text: operation.args.text.replace(/\r\n?/g, '\n') }) }
      case 'computer_key': return { acted: true, ...await ask('key', { codes: keyCodes(operation.args.keys) ?? [] }) }
    }
    const frame = frames.get(turn)
    if (frame === undefined) throw new NamingControlError('no_screenshot')
    return operation.op === 'computer_tree' ? tree(ask, frame) : point(ask, frame, operation)
  }
}
