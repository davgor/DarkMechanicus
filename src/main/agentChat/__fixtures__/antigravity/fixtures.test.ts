import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import Ajv2020 from 'ajv/dist/2020'
import { describe, expect, it } from 'vitest'

// The Antigravity golden pairs are live `agy acp` recordings (ACP v1; docs/reports/antigravity-acp.md). Only
// `auth_required` is a labelled `.synthetic.out.jsonl`: recording it needs a sign-out. Every line must be valid by the
// committed ACP schema and none may carry a token, e-mail address or real user path.

const here = import.meta.dirname
const probeUrl = pathToFileURL(join(here, '..', '..', '..', '..', '..', 'scripts', 'spike', 'antigravity', 'probe.mjs')).href
const probePath = join(here, '..', '..', '..', '..', '..', 'scripts', 'spike', 'antigravity', 'probe.mjs')
const schema = JSON.parse(readFileSync(join(here, 'schema', 'schema.json'), 'utf8'))
const provenance = JSON.parse(readFileSync(join(here, 'provenance.json'), 'utf8'))

const ajv = new Ajv2020({ strict: false, allErrors: false })
ajv.addFormat('uint64', true)
ajv.addFormat('uint32', true)
ajv.addFormat('int64', true)
ajv.addFormat('int32', true)
ajv.addFormat('uint16', true)
ajv.addSchema(schema, 'acp')
// anyOf[0] is the Agent side (what agy writes), anyOf[1] the Client side (what the host writes).
const agentSide = ajv.getSchema('acp#/anyOf/0')!
const clientSide = ajv.getSchema('acp#/anyOf/1')!

const REQUIRED = [
  'init', 'turn_text', 'tool_command', 'edit_file', 'approval_allow', 'approval_deny', 'auto_mode', 'unattended', 'question',
  'question_plain', 'plan', 'image_in', 'image_result', 'cancel', 'steer', 'resume', 'resume_unknown', 'models', 'subagent', 'error',
]
const goldens = readdirSync(here).filter((f) => f.endsWith('.jsonl')).sort()
const lines = (file: string): string[] => readFileSync(join(here, file), 'utf8').split(/\r?\n/).filter((l) => l.trim() !== '')

describe('antigravity golden transcripts', () => {
  it('has an in/out pair (or a labelled synthetic out) for every required scenario', () => {
    for (const scenario of REQUIRED) {
      expect(goldens, scenario).toContain(`${scenario}.in.jsonl`)
      expect(goldens.some((f) => f === `${scenario}.out.jsonl` || f === `${scenario}.synthetic.out.jsonl`), scenario).toBe(true)
    }
  })

  it('lists exactly the synthetic fixtures in provenance.json, each with its reason', () => {
    const onDisk = goldens.filter((f) => f.endsWith('.synthetic.out.jsonl')).map((f) => f.replace('.synthetic.out.jsonl', '')).sort()
    expect(onDisk).toEqual(['auth_required'])
    expect(Object.keys(provenance.synthetic).sort()).toEqual(onDisk)
    expect(provenance.synthetic.auth_required.basis).toMatch(/signing the person out/)
    for (const name of Object.keys(provenance.synthetic)) expect(goldens, name).not.toContain(`${name}.out.jsonl`)
  })

  it('names the recorded agy version, model, schema release with its SHA-256, and at most 30 live turns', () => {
    expect(provenance.agyVersion).toMatch(/^1\.6\.\d+$/)
    expect(provenance.model).toBeTruthy()
    expect(provenance.schema.release).toMatch(/^schema-v1\./)
    expect(createHash('sha256').update(readFileSync(join(here, 'schema', 'schema.json'))).digest('hex')).toBe(provenance.schema.sha256)
    expect(provenance.liveTurns).toBeLessThanOrEqual(30)
    expect(provenance.maxLiveTurns).toBe(30)
  })

  it('rejects what is not an ACP message', () => {
    expect(agentSide({ jsonrpc: '2.0', id: 1, result: {} })).toBe(true)
    expect(agentSide({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'usage_update', used: 0, size: 1 } } })).toBe(true)
    expect(agentSide({ id: 1, result: {} })).toBe(false)
    expect(clientSide({ jsonrpc: '1.0', id: 1, result: {} })).toBe(false)
  })

  it.each(goldens)('%s: every line is schema-valid with no token, e-mail or user path', (file) => {
    const text = readFileSync(join(here, file), 'utf8')
    expect(text).not.toMatch(/\b(dmg|at|ka)_[A-Za-z0-9]/)
    expect(text).not.toMatch(/[\\/](?:Users|home)[\\/]+(?!\.gemini)|var[\\/]folders|homebrew/i)
    expect(text).not.toMatch(/\bya29\.|\bAIza|\beyJ[A-Za-z0-9]/)
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@(?!example\.invalid)[A-Za-z0-9-]+\.[A-Za-z]{2,}/)
    const validate = file.includes('.in.') ? clientSide : agentSide
    const rows = lines(file)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const ok = validate(JSON.parse(row))
      expect(ok, `${row.slice(0, 160)} ${JSON.stringify(validate.errors?.slice(0, 2))}`).toBe(true)
    }
  })

  it('shows the account-disabled turn as a real recording', () => {
    expect(lines('account_disabled.out.jsonl').join('\n')).toContain('disabled in this account')
  })
})

describe('antigravity probe', () => {
  it('replaces the scratch path, session ids and user paths with fixed placeholders', async () => {
    const { normaliseFrames } = (await import(/* @vite-ignore */ probeUrl)) as { normaliseFrames: (f: unknown[], o: object) => unknown[] }
    const repo = 'C:\\Users\\someone\\AppData\\Local\\Temp\\dm1215-repo-AbC123'
    const frames = [
      { jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: repo, mcpServers: [] } },
      { jsonrpc: '2.0', id: 2, result: { sessionId: '5b0f2a9e-1111-4222-8333-444455556666', note: `file:///C:/Users/someone/x and ${repo.replace(/\\/g, '/')}/a.txt mail me@corp.example at 2026-03-04T05:06:07.123Z dmg_abc123` } },
    ]
    const out = JSON.stringify(normaliseFrames(frames, { repo, tmp: 'C:\\Users\\someone\\AppData\\Local\\Temp', user: 'someone' }))
    expect(out).not.toMatch(/someone|5b0f2a9e|Users|me@corp|dmg_|AbC123/)
    expect(out).toContain('C:/scratch/repo')
    expect(out).toContain('session-0001')
    expect(out).toContain('2026-01-01T00:00:00.000Z')
  })

  it('replaces POSIX home and temp paths too, whole, in a file URI, relative, and split across the chunks of one reply', async () => {
    const { normaliseFrames } = (await import(/* @vite-ignore */ probeUrl)) as { normaliseFrames: (f: unknown[], o: object) => unknown[] }
    const repo = '/private/var/folders/ab/T/dm1414-repo-AbC123'
    const chunk = (text: string) => ({ params: { update: { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text } } } })
    const out = normaliseFrames([{ uri: 'file:///Users/someone/.gemini/x.png', relative: 'File ../../../Users/someone/x', cwd: repo },
      chunk('See [a](file:///private/var/fol'), chunk('ders/ab/T/dm1414-repo-AbC'), chunk('123/a.txt) in /Users/some'), chunk('one/b')], { repo, tmp: '/private/var/folders/ab/T', user: 'someone' }) as ReturnType<typeof chunk>[]
    expect(out[0]).toEqual({ uri: 'file:///C:/fixture/home/.gemini/x.png', relative: 'File ../fixture/home/x', cwd: 'C:/scratch/repo' })
    expect(out).toHaveLength(5)
    expect(out.slice(1).map(frame => frame.params.update.content.text).join('')).toBe('See [a](file:///C:/scratch/repo/a.txt) in C:/fixture/home/b')
  })

  it('refuses a scenario that would pass 30 live turns without spawning agy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dm1215-guard-'))
    try {
      const log = join(dir, 'turns.log')
      writeFileSync(log, Array.from({ length: 30 }, (_, i) => `t #${i + 1} x`).join('\n') + '\n')
      const run = spawnSync(process.execPath, [probePath, 'error'], { env: { ...process.env, DM1215_TURNS_LOG: log, LOCALAPPDATA: dir }, encoding: 'utf8' })
      expect(run.status).toBe(1)
      expect(run.stderr).toMatch(/turn budget exhausted: 30 used \+ 1 needed > 30/)
      const { assertTurnBudget } = (await import(/* @vite-ignore */ probeUrl)) as { assertTurnBudget: (u: number, n: number) => void }
      expect(() => assertTurnBudget(29, 1)).not.toThrow()
      expect(() => assertTurnBudget(30, 1)).toThrow(/exhausted/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
