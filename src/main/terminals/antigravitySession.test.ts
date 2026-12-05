import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { antigravitySessionFiles } from './antigravitySession'

const logs = (home: string, id: string): string => join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')

describe('antigravitySessionFiles', () => {
  it.each([
    ['win32', { USERPROFILE: 'C:/Users/fixture', HOME: '/ignored' }, 'C:/Users/fixture'],
    ['linux', { USERPROFILE: '/ignored', HOME: '/home/fixture' }, '/home/fixture']
  ] as const)('puts the full transcript under the %s home of the default app data', (platform, env, home) => {
    expect(antigravitySessionFiles({ env, platform, sessionId: 'abc-123' })).toEqual([logs(home, 'abc-123')])
  })

  it('falls back to the OS home when the environment names none', () => {
    expect(antigravitySessionFiles({ env: {}, platform: 'linux', sessionId: 'abc' })).toEqual([logs(homedir(), 'abc')])
  })

  it.each(['', '..', '../x', 'a/b', 'a\\b', '.hidden'])('finds no file for the session id %j, which is not one path segment', sessionId => {
    expect(antigravitySessionFiles({ env: { HOME: '/h' }, platform: 'linux', sessionId })).toEqual([])
  })
})
