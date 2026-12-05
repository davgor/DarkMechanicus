import { describe, expect, it } from 'vitest'
import { childThreadName, withChildSessions } from './hostChildren'
import type { HostThread, HostTranscript } from './hostTranscripts'

const thread = (name: string, parent: string | null, patch: Partial<HostThread> = {}): HostThread => ({ name, parent, startedAt: 100, usage: [], activity: [], claims: [], runLinks: [{ at: 1, runId: 'rn_x' }], pendingUsage: false, ...patch })
const A = 'at_0000000000000000000000000a'
const B = 'at_0000000000000000000000000b'

describe('DM-1241: a child chat\'s threads in its parent\'s transcript', () => {
  const parent: HostTranscript = { host: 'antigravity', sessionId: 'p', threads: [thread('main', null)] }

  it('adds the child under its chat id: its main thread is parented on main with its opening claim alone, and its subagents keep theirs', () => {
    const child: HostTranscript = {
      host: 'omp', sessionId: 'c',
      threads: [
        thread('main', null, { openingClaim: A, claims: [{ at: 150, attemptId: B }] }),
        thread('helper', 'main', { claims: [{ at: 120, attemptId: B }] }),
        thread('nested', 'helper')
      ]
    }
    const read = withChildSessions(parent, [{ chatId: 'ch_1', transcript: child }])
    expect(read.threads.map((item) => [item.name, item.parent, item.host ?? null])).toEqual([
      ['main', null, null], ['chat-ch_1', 'main', 'omp'], ['chat-ch_1/helper', 'chat-ch_1', 'omp'], ['chat-ch_1/nested', 'chat-ch_1/helper', 'omp']
    ])
    expect(read.threads[1]?.claims).toEqual([{ at: 100, attemptId: A }])
    expect(read.threads[2]?.claims).toEqual([{ at: 120, attemptId: B }])
    expect(read.threads.every((item) => item.name === 'main' || item.runLinks.length === 0)).toBe(true)
    expect(read.threads[0]).toBe(parent.threads[0])
    expect(childThreadName('ch_1')).toBe('chat-ch_1')
  })

  it('leaves a child whose first input held no single claim token without a claim', () => {
    for (const openingClaim of [null, undefined]) {
      const child: HostTranscript = { host: 'omp', sessionId: 'c', threads: [thread('main', null, { ...(openingClaim === undefined ? {} : { openingClaim }), claims: [{ at: 150, attemptId: B }] })] }
      expect(withChildSessions(parent, [{ chatId: 'ch_2', transcript: child }]).threads[1]?.claims).toEqual([])
    }
  })
})
