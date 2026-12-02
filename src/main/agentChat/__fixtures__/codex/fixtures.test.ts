import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The Codex golden pairs (DM-1094) were recorded from `codex app-server` 0.171.0-alpha.13.2. Every line must be a
// JSON-RPC message by the committed schema bundle's own JSONRPCMessage.json, and none may carry a token or a real user
// path.

type Schema = {
  $ref?: string
  anyOf?: Schema[]
  type?: string | string[]
  format?: string
  properties?: Record<string, Schema | boolean>
  required?: string[]
  definitions?: Record<string, Schema>
}

const here = import.meta.dirname
const root: Schema = JSON.parse(readFileSync(join(here, 'schema', 'JSONRPCMessage.json'), 'utf8'))

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

function typeMatches(schema: Schema, value: unknown): boolean {
  if (!schema.type) return true
  const t = typeOf(value)
  const allowed = Array.isArray(schema.type) ? schema.type : [schema.type]
  return allowed.some((a) => a === t || (a === 'number' && t === 'integer'))
}

function objectMatches(schema: Schema, value: unknown): boolean {
  if (!schema.required && !schema.properties) return true
  if (typeOf(value) !== 'object') return false
  const record = value as Record<string, unknown>
  if (schema.required?.some((k) => !(k in record))) return false
  return Object.entries(schema.properties ?? {}).every(([k, s]) => !(k in record) || matches(s, record[k]))
}

/** The draft-07 subset JSONRPCMessage.json uses: $ref, anyOf, type, int64 format, properties and required. */
function matches(schema: Schema | boolean, value: unknown): boolean {
  if (typeof schema === 'boolean') return schema
  if (schema.$ref) return matches(root.definitions![schema.$ref.replace('#/definitions/', '')], value)
  if (schema.anyOf && !schema.anyOf.some((s) => matches(s, value))) return false
  if (schema.format === 'int64' && !Number.isSafeInteger(value)) return false
  return typeMatches(schema, value) && objectMatches(schema, value)
}

const goldens = readdirSync(here).filter((f) => f.endsWith('.jsonl')).sort()

describe('codex golden transcripts', () => {
  it('has an in/out pair (or a labelled synthetic out) for every required scenario', () => {
    for (const scenario of ['turn_text', 'approval_command', 'approval_file', 'question', 'plan_diff', 'interrupt', 'resume', 'models']) {
      expect(goldens, scenario).toContain(`${scenario}.in.jsonl`)
      expect(goldens.some((f) => f === `${scenario}.out.jsonl` || f === `${scenario}.synthetic.out.jsonl`), scenario).toBe(true)
    }
  })

  it('rejects what is not a JSON-RPC message', () => {
    expect(matches(root, { id: 1, result: {} })).toBe(true)
    expect(matches(root, { method: 'turn/started', params: {} })).toBe(true)
    expect(matches(root, { id: 1.5, result: {} })).toBe(false)
    expect(matches(root, { id: 1, error: { code: 'x', message: 'm' } })).toBe(false)
    expect(matches(root, { params: {} })).toBe(false)
  })

  it.each(goldens)('%s: every line is a schema-valid JSON-RPC message with no token or user path', (file) => {
    const text = readFileSync(join(here, file), 'utf8')
    expect(text).not.toMatch(/\b(dmg|at|ka)_[A-Za-z0-9]/)
    expect(text).not.toMatch(/C:\\\\Users\\\\|C:\\Users\\|C:\/Users\//i)
    const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '')
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(matches(root, JSON.parse(line)), line.slice(0, 200)).toBe(true)
  })
})
