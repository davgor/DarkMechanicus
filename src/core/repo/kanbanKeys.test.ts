import { describe, expect, it } from 'vitest'
import { createdKey, keyAfterMoves, type KeyMove } from './kanbanKeys'

function move(id: string, from: string, to: string, createdAt = '2026-12-05T10:00:00.000Z'): KeyMove {
  return { id, from, to, createdAt }
}

/** Every order of `items`. */
function orders<T>(items: T[]): T[][] {
  return items.length <= 1 ? [items] : items.flatMap((item, index) => orders(items.filter((_, other) => other !== index)).map((rest) => [item, ...rest]))
}

describe('the key a card reaches through its moves', () => {
  it('follows a chain of moves and takes, of two moves leaving one key, the first in record order', () => {
    const moves = [
      move('ke_b', 'DM-1', 'DM-9', '2026-12-05T10:00:00.000Z'),
      move('ke_a', 'DM-1', 'DM-4', '2026-12-05T10:00:00.000Z'),
      move('ke_c', 'DM-1', 'DM-2', '2026-12-05T10:00:01.000Z'),
      move('ke_d', 'DM-4', 'DM-6', '2026-12-05T11:00:00.000Z')
    ]
    for (const order of orders(moves)) {
      expect(keyAfterMoves('DM-1', order)).toBe('DM-6')
      expect(createdKey('DM-6', order)).toBe('DM-1')
    }
  })

  it('ends on records whose moves form a cycle, the same way in every order', () => {
    const moves = [move('ke_a', 'DM-1', 'DM-2'), move('ke_b', 'DM-2', 'DM-1'), move('ke_c', 'DM-1', 'DM-3')]
    for (const order of orders(moves)) {
      expect(keyAfterMoves('DM-1', order)).toBe('DM-3')
      expect(createdKey('DM-3', order)).toBe('DM-1')
    }
  })

  it('keeps the key of a card that never moved, and ignores a move that does not leave it', () => {
    expect([keyAfterMoves('DM-5', []), createdKey('DM-5', [])]).toEqual(['DM-5', 'DM-5'])
    expect(keyAfterMoves('DM-5', [move('ke_a', 'DM-7', 'DM-8')])).toBe('DM-5')
  })
})
