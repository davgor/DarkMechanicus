import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseHostSessions } from '../../shared/agents/hostSessions'
import { removeScratch } from '../../test/removeScratch'
import { ompFilePaths } from '../terminals/ompSession'
import { antigravityTranscriptPath, buildHostSessions, writeHostSessions } from './hostSessions'

const scratches: string[] = []
afterEach(() => {
  for (const folder of scratches.splice(0)) removeScratch(folder)
})
const scratch = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'dm-host-sessions-'))
  scratches.push(folder)
  return folder
}
const chat = (id: string, sessionId: string | null, title = id) => ({ id, sessionId, title })

describe('the session manifest of a chat (DM-1241)', () => {
  it('names an Antigravity transcript by the brain path rule and refuses an id that is not a plain folder name', () => {
    expect(antigravityTranscriptPath('/home/u', 'abc-123')?.replaceAll('\\', '/')).toBe('/home/u/.gemini/antigravity-cli/brain/abc-123/.system_generated/logs/transcript.jsonl')
    for (const id of ['', '..', '.', '../x', 'a/b', 'a\\b']) expect(antigravityTranscriptPath('/home/u', id)).toBeNull()
  })

  it('names an OMP chat\'s newest session file, and none while its folder holds no session', () => {
    const userData = scratch(), input = { userData, home: userData, self: { chat: chat('ch_omp', null), host: 'omp' as const }, children: [] }
    expect(buildHostSessions(input, null).self).toBeNull()
    const { sessionDir } = ompFilePaths(userData, 'ch_omp')
    mkdirSync(sessionDir, { recursive: true })
    for (const name of ['2026-01-01T00-00-00Z_01a1e0dd-c6d6-7423-927a-00d64802c690.jsonl', '2026-01-02T00-00-00Z_01a1e0dd-c6d6-7423-927a-00d64802c691.jsonl', 'notes.txt']) writeFileSync(join(sessionDir, name), '')
    expect(buildHostSessions(input, null).self).toEqual({ host: 'omp', sessionFile: join(sessionDir, '2026-01-02T00-00-00Z_01a1e0dd-c6d6-7423-927a-00d64802c691.jsonl') })
  })

  it('keeps a child already listed when it is no longer live or its session is not known now, and updates the ones that are', () => {
    const userData = scratch()
    const held = parseHostSessions(JSON.stringify({
      version: 1, self: null,
      children: [
        { chatId: 'ch_old', host: 'omp', sessionFile: '/sessions/old.jsonl', label: 'old' },
        { chatId: 'ch_live', host: 'antigravity', sessionFile: '/sessions/live.jsonl', label: 'live' }
      ]
    }))
    const built = buildHostSessions({
      userData, home: '/home/u', self: { chat: chat('ch_parent', 'p1'), host: 'antigravity' },
      children: [{ chat: chat('ch_live', null, 'live again'), host: 'antigravity' }, { chat: chat('ch_new', 's2', 'new'), host: 'antigravity' }]
    }, held)
    expect(built.children.map((child) => [child.chatId, child.label])).toEqual([['ch_old', 'old'], ['ch_live', 'live again'], ['ch_new', 'new']])
    expect(built.children[1]?.sessionFile).toBe('/sessions/live.jsonl')
    expect(built.children[2]?.sessionFile?.replaceAll('\\', '/')).toMatch(/\/brain\/s2\/\.system_generated\/logs\/transcript\.jsonl$/)
    expect(built.self?.sessionFile.replaceAll('\\', '/')).toMatch(/\/brain\/p1\//)
  })

  it('writes a manifest `dm usage` can parse in the chat\'s agent folder, over an unparsable earlier one', async () => {
    const userData = scratch()
    const path = await writeHostSessions({ userData, home: '/home/u', self: { chat: chat('ch_agy', 'sess'), host: 'antigravity' }, children: [{ chat: chat('ch_kid', null, 'a'.repeat(300)), host: 'omp' }] })
    expect(path).toBe(join(userData, 'agents', 'antigravity', 'ch_agy', 'host-sessions.json'))
    writeFileSync(path, 'not json')
    await writeHostSessions({ userData, home: '/home/u', self: { chat: chat('ch_agy', 'sess'), host: 'antigravity' }, children: [{ chat: chat('ch_kid', null, 'a'.repeat(300)), host: 'omp' }] })
    const parsed = parseHostSessions(readFileSync(path, 'utf8'))
    expect(parsed?.children).toEqual([{ chatId: 'ch_kid', host: 'omp', sessionFile: null, label: 'a'.repeat(120) }])
  })
})
