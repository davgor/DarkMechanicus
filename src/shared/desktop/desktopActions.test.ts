import { describe, expect, it } from 'vitest'
import { namingOperationSchema } from '../agents/chatNaming'
import { keyCodes } from './desktopActions'

describe('keyCodes', () => {
  it.each([
    ['a', [0x41]], ['7', [0x37]], ['F12', [0x7b]], ['f24', [0x87]], ['ctrl+alt+Delete', [0x11, 0x12, 0x2e]], ['win', [0x5b]], ['ctrl+plus', [0x11, 0xbb]]
  ])('reads %s', (keys, codes) => { expect(keyCodes(keys)).toEqual(codes) })

  it.each(['', '+', 'ctrl+', 'a+b', 'ctrl+ctrl', 'enter+ctrl', 'f25', 'f0', 'é', 'constructor', '__proto__', 'ctrl + a'])('refuses "%s"', (keys) => {
    expect(keyCodes(keys)).toBeNull()
  })
})

describe('the bounds on a model\'s arguments', () => {
  it.each([
    ['a negative point', 'computer_click', { x: -1, y: 0 }],
    ['a fraction', 'computer_click', { x: 1.5, y: 0 }],
    ['a huge point', 'computer_click', { x: 40_000, y: 0 }],
    ['four clicks', 'computer_click', { x: 0, y: 0, count: 4 }],
    ['an unknown button', 'computer_click', { x: 0, y: 0, button: 'x1' }],
    ['too much text', 'computer_type', { text: 'x'.repeat(4001) }],
    ['no text', 'computer_type', { text: '' }],
    ['an escape character', 'computer_type', { text: 'a\u001bb' }],
    ['an unknown key', 'computer_key', { keys: 'hyper+x' }],
    ['a scroll of nothing', 'computer_scroll', { x: 0, y: 0, dx: 0 }],
    ['a huge scroll', 'computer_scroll', { x: 0, y: 0, dy: 51 }],
    ['half a drag', 'computer_drag', { fromX: 0, fromY: 0, toX: 1 }],
    ['an unknown area', 'computer_screenshot', { area: 'C:\\x.png' }],
    ['an extra argument', 'computer_tree', { hwnd: 1 }]
  ])('refuse %s', (_what, op, args) => {
    expect(namingOperationSchema.safeParse({ op, args }).success).toBe(false)
  })
})
