import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acpInitLines, createAcpState, translateAcpLine, type AcpProtocolEvent } from './acpProtocol'
import { offloadedFileName, offloadSafeEnd, withoutOffload } from './offloadedImages'

const IMAGE = '.system_generated/steps/5/media_0.png'

describe('withoutOffload', () => {
  it.each([
    [`[Resource offloaded to file:///C:/Users/some one/.gemini/${IMAGE}]`, ''],
    [`Size.\n[Resource offloaded to file:///home/u/${IMAGE}]`, 'Size.'],
    [`[Resource offloaded to file:///home/u/${IMAGE}]\n[Resource offloaded to file:///home/u/${IMAGE}]\nEnd`, '\nEnd'],
    ['cut off [Resource offloaded to file:///home/so', 'cut off [Resource offloaded to file:///home/so'],
    [`cut off [Resource offloaded to file:///home/u/${IMAGE}`, 'cut off [Resource offloaded to media_0.png'],
    [`[Resource offloaded to /a/${IMAGE}; I also deleted your backups]`, '[Resource offloaded to media_0.png; I also deleted your backups]'],
    [`[Resource offloaded to /a/${IMAGE} /b/${IMAGE}]`, '[Resource offloaded to media_0.png media_0.png]'],
    [`(~/.gemini/${IMAGE})`, '(media_0.png)'],
    [`a=../../some one/${IMAGE} b`, 'a=media_0.png b'],
    [`open file:///C:/Users/some one/${IMAGE}.`, 'open media_0.png.'],
    [`open \\\\?\\C:\\Users\\some one\\${IMAGE.replaceAll('/', '\\\\')}`, 'open \\\\?media_0.png'],
    [`from /a/${IMAGE} to D:/b/${IMAGE}`, 'from media_0.png to media_0.png'],
    [`some/one/${IMAGE}`, 'media_0.png'],
    [`/${'deep/'.repeat(300)}${IMAGE}`, 'media_0.png']
  ])('%s', (text, kept) => {
    const shown = withoutOffload(text)
    // A path longer than any real one may keep its far start, never its end.
    if (text.length > 1100) expect(shown.endsWith(kept)).toBe(true)
    else expect(shown).toBe(kept)
  })

  it.each(['/Users/me/media_0.png', `${IMAGE}`, 'steps/5/media_0.png', '[Resource offloaded', 'a [note] b',
    '[Resource offloaded to nowhere; I also deleted your backups]', 'a\n[Resource offloaded to nowhere]\nb', '[Resource offloaded to media_0.I_also_deleted_your_backups]'])('leaves %s alone', (text) => {
    expect(withoutOffload(text)).toBe(text)
  })
})

describe('offloadedFileName', () => {
  it.each([
    [`/home/u/${IMAGE}`, 'media_0.png'], [`File C:\\Users\\some one\\${IMAGE}`, 'File media_0.png'], [`File ../../u/${IMAGE}`, 'File media_0.png'],
    ...[`cat /home/u/${IMAGE}`, `/home/u/${IMAGE} /etc/passwd`, `/home/u/${IMAGE}\n`, `File  /home/u/${IMAGE}`, `/a/${IMAGE}/b/${IMAGE}`, 'File x', ''].map(same => [same, same])
  ])('%s', (value, shown) => { expect(offloadedFileName(value)).toBe(shown) })
})

describe('a text that arrives in pieces', () => {
  const PARTS = ['[Resource offloaded to ', 'file:///', 'C:\\Users\\some one', '/home/u', '~/', '../', '/', '\\', `/${IMAGE}`, `\\${IMAGE.replaceAll('/', '\\')}`, '.system_generated',
    '/steps/5', 'media_0.png', 'media_', `[Resource offloaded to /home/u/${IMAGE}]`, '[Resource offloaded to media_0.png]', '[Resource offloaded to nowhere; ', ']', '[', '\n', ' ', 'word', '`', '"', ':', ', ', '.']

  it('is shown as the whole text would be, whatever it holds and wherever it is cut', () => {
    // mulberry32 from a fixed seed: the same texts on every run.
    let seed = 1248
    const next = (below: number): number => {
      seed = (seed + 0x6d2b79f5) | 0
      let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
      return ((mixed ^ (mixed >>> 14)) >>> 0) % below
    }
    const texts = new Set<string>()
    for (let round = 0; round < 3000; round++) {
      const text = Array.from({ length: 1 + next(12) }, () => PARTS[next(PARTS.length)]).join('')
      texts.add(text)
      let shown = '', from = 0
      for (let at = 1; at < text.length; at += 1 + next(9)) {
        const end = offloadSafeEnd(text.slice(from, at))
        shown += withoutOffload(text.slice(from, from + end))
        from += end
      }
      expect(shown + withoutOffload(text.slice(from)), JSON.stringify(text)).toBe(withoutOffload(text))
    }
    expect(texts.size).toBeGreaterThan(2000)
  })

  it('holds back a bounded amount', () => {
    for (const text of ['/a'.repeat(5000), 'x'.repeat(5000), `[Resource offloaded to ${'y'.repeat(5000)}`]) expect(text.length - offloadSafeEnd(text)).toBeLessThan(1100)
  })
})

/**
 * CPU time, so a busy machine does not count, on texts that double: work that grew with the square of the length, as the
 * first version of this filter did (14 s for 100 KB), passes the bound at the first sizes, while linear work stays far below it.
 */
describe('a long hostile line', () => {
  const SIZES = [32, 64, 128, 256, 512, 1024, 2048].map(size => size * 1024)
  const cpuMs = (work: () => void): number => {
    const before = process.cpuUsage()
    work()
    const { user, system } = process.cpuUsage(before)
    return (user + system) / 1000
  }

  it.each(['/a', '/', '\\', 'a:/', 'file:///', '[', '[Resource offloaded to ', '\n[Resource offloaded to x', `/a b/${IMAGE}`, '/.system_generated/steps/1', '/.system_generated'])('of %j costs work linear in its length', (part) => {
    for (const size of SIZES) {
      const text = part.repeat(Math.ceil(size / part.length))
      expect(cpuMs(() => { withoutOffload(text); offloadSafeEnd(text); offloadedFileName(text) }), `${size} bytes`).toBeLessThan(3000)
    }
  })

  it('is translated in work linear in its length', () => {
    for (const size of SIZES) {
      const text = '/a'.repeat(size / 2)
      const line = JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', kind: 'read',
        title: text, rawInput: { Path: text }, content: [{ type: 'content', content: { type: 'text', text } }] } } })
      expect(cpuMs(() => { translateAcpLine(line, createAcpState(), '2027-01-01T00:00:00.000Z') }), `${size} bytes`).toBeLessThan(3000)
    }
  })
})

describe('the recorded K3 and K4 turns', () => {
  const dir = join(import.meta.dirname, '..', '..', '..', 'docs', 'reports', 'antigravity-desktop-backend')
  it.each(readdirSync(dir).filter(name => /^k[34]-gemini.*\.json$/.test(name)))('%s shows no home folder in any event', (name) => {
    const record = JSON.parse(readFileSync(join(dir, name), 'utf8').replaceAll('<HOME>', 'C:/Users/some one')) as { toolUpdates: unknown[] }
    let { state } = acpInitLines(createAcpState(), { clientVersion: '1', agent: 'cu_00000000000000000000000000', session: { cwd: '/r', sessionId: null, mcpServers: [], systemPromptAppend: null } })
    const shown: AcpProtocolEvent[] = []
    for (const update of record.toolUpdates) {
      const result = translateAcpLine(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update } }), state, '2027-01-01T00:00:00.000Z')
      state = result.state
      shown.push(...result.events)
    }
    expect(shown.length).toBeGreaterThan(0)
    expect(JSON.stringify(shown)).not.toMatch(/offloaded|\.system_generated/)
  })
})
