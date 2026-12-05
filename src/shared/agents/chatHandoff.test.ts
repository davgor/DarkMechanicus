import { describe, expect, it } from 'vitest'
import type { ChatItem } from './chat'
import { buildHandoff } from './chatHandoff'

const AT = '2026-01-01T00:00:00.000Z'

function message(index: number, text: string): ChatItem {
  return index % 2 === 0
    ? { id: `it_${index}`, at: AT, kind: 'user_message', text }
    : { id: `it_${index}`, at: AT, kind: 'assistant_text', text }
}

describe('buildHandoff', () => {
  it('keeps the newest messages within the budget, oldest first, and says how many were left out', () => {
    const items = Array.from({ length: 400 }, (_, index) => message(index, `m${index} ${'x'.repeat(400)}`))
    const text = buildHandoff(items, { budgetChars: 48_000 })
    expect(text).not.toBeNull()
    expect(text!.length).toBeLessThanOrEqual(48_000)
    const lines = text!.split('\n')
    const omitted = /\[(\d+) earlier messages left out\]/.exec(lines[0])
    expect(omitted).not.toBeNull()
    const kept = Number(omitted![1])
    expect(kept).toBeGreaterThan(0)
    expect(lines[1]).toMatch(new RegExp(`^(User|Assistant): m${kept} `))
    expect(text!).toContain('m399 ')
    const order = lines.slice(1).map((line) => Number(/m(\d+) /.exec(line)![1]))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order.at(-1)).toBe(399)
  })

  it('represents only the items after afterItemId, and returns null when nothing follows', () => {
    const items = Array.from({ length: 8 }, (_, index) => message(index, `m${index}`))
    const delta = buildHandoff(items, { afterItemId: 'it_2' })!
    expect(delta).toContain('m3')
    expect(delta).toContain('m7')
    expect(delta).not.toContain('m2')
    expect(buildHandoff(items, { afterItemId: 'it_7' })).toBeNull()
  })

  it('cuts tool lines to 160 characters and leaves out thread items, thinking and approvals', () => {
    const long = `echo ${'y'.repeat(400)}`
    const items: ChatItem[] = [
      { id: 'a', at: AT, kind: 'tool_call', name: 'Bash', input: { command: long }, status: 'completed', resultSummary: null },
      { id: 'b', at: AT, kind: 'assistant_text', text: 'inside', threadId: 'th_1' },
      { id: 'c', at: AT, kind: 'thread', parentItemId: null, label: 'sub', state: 'running' },
      { id: 'd', at: AT, kind: 'approval_request', requestId: 'r', category: 'command', tool: 'Bash', summary: 'approve me' }
    ]
    const text = buildHandoff(items)!
    const toolLine = text.split('\n').find((line) => line.startsWith('Tool Bash'))!
    expect(toolLine.length).toBeLessThanOrEqual(160)
    expect(text).not.toContain('inside')
    expect(text).not.toContain('approve me')
    expect(text).not.toContain('sub')
  })

})

describe('buildHandoff determinism and summaries', () => {
  it('gives identical text for identical input and never shows a secret token', () => {
    const items: ChatItem[] = [
      { id: 'a', at: AT, kind: 'user_message', text: 'token dmg_0123456789abcdef0123 here' },
      { id: 'b', at: AT, kind: 'assistant_text', text: 'ok' }
    ]
    const first = buildHandoff(items, { fromLabel: 'Skitarii' })
    expect(buildHandoff(items, { fromLabel: 'Skitarii' })).toBe(first)
    expect(first).not.toContain('dmg_0123456789abcdef0123')
  })

  it('lists changed files and the open to-dos', () => {
    const items: ChatItem[] = [
      { id: 'a', at: AT, kind: 'tool_call', name: 'Write', input: { file_path: '/repo/src/x.ts' }, status: 'completed', resultSummary: null },
      { id: 'b', at: AT, kind: 'tool_call', name: 'TodoWrite', input: { todos: [{ content: 'write docs', status: 'pending' }, { content: 'ship', status: 'completed' }] }, status: 'completed', resultSummary: null }
    ]
    const text = buildHandoff(items)!
    expect(text).toContain('Changed files:\n- /repo/src/x.ts')
    expect(text).toContain('Open to-dos:\n- write docs')
    expect(text).not.toContain('- ship')
  })
})

describe('buildHandoff edges', () => {
  it('starts from the whole transcript for an unknown id, and names no-target tools by their name only', () => {
    const items: ChatItem[] = [
      { id: 'a', at: AT, kind: 'tool_call', name: 'Glob', input: {}, status: 'completed', resultSummary: null },
      { id: 'b', at: AT, kind: 'user_message', text: 'hello' }
    ]
    const text = buildHandoff(items, { afterItemId: 'missing', fromLabel: 'Omp' })!
    expect(text.startsWith('Handoff from Omp.\nTool Glob\nUser: hello')).toBe(true)
  })

  it('cuts changed files and to-dos that exceed the footer share, and skips malformed to-dos', () => {
    const writes: ChatItem[] = Array.from({ length: 60 }, (_, index) => ({ id: `w${index}`, at: AT, kind: 'tool_call', name: 'Write', input: { file_path: `/repo/f${index}-${'p'.repeat(60)}.ts` }, status: 'completed', resultSummary: null }) as ChatItem)
    const todos: ChatItem = { id: 't', at: AT, kind: 'tool_call', name: 'todo', input: { todos: [null, { status: 'pending' }, { content: 'real', status: 'in_progress' }, { content: 'skip', status: 'abandoned' }] }, status: 'completed', resultSummary: null }
    const text = buildHandoff([...writes, { id: 'm', at: AT, kind: 'assistant_text', text: 'done' }, todos], { budgetChars: 2_000 })!
    expect(text.length).toBeLessThanOrEqual(2_000)
    expect(text).toContain('more lines')
    expect(text).not.toContain('- skip')
  })
})

describe('buildHandoff targets and to-do shapes', () => {
  it('names a tool by its name when its target is blank, and reads to-dos without status or content', () => {
    const items: ChatItem[] = [
      { id: 'a', at: AT, kind: 'tool_call', name: 'Bash', input: { command: '   ' }, status: 'completed', resultSummary: null },
      { id: 'b', at: AT, kind: 'tool_call', name: 'TodoWrite', input: { todos: [{ content: 'no status' }, { content: 5 }, 'bare'] }, status: 'completed', resultSummary: null }
    ]
    const text = buildHandoff(items)!
    expect(text).toContain('Tool Bash\n')
    expect(text).toContain('Open to-dos:\n- no status')
    expect(text).not.toContain('bare')
  })
})
