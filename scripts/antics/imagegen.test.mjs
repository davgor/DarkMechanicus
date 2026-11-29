import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { childEnv, configuredExtensions, execArgs, generate, parseArgs, pngFacts, sessionIdFrom } from './imagegen.mjs'

const SESSION = '01a2aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee'
const SOURCE = 'exec-11111111-2222-4333-8444-555555555555.png'

/** A 2x1 PNG header with an optional `caBX` chunk; pngFacts reads chunk framing only, so CRCs stay zero. */
function fakePng(c2pa) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length, 0)
    head.write(type, 4, 'latin1')
    return Buffer.concat([head, body, Buffer.alloc(4)])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(2, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...(c2pa ? [chunk('caBX', Buffer.from('jumb'))] : []),
    chunk('IDAT', Buffer.from([0])),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const CONFIG = `model = "x"
notify = [ "C:\\\\x\\\\notify.exe", "turn-ended" ]

[plugins."browser@openai-bundled"]
enabled = true

[plugins."computer-use@openai-bundled"]
enabled = true

[mcp_servers.node_repl]
command = 'node_repl.exe'

[mcp_servers.node_repl.env]
CODEX_HOME = 'x'
`

/** Stub Codex: records what it was given, writes a PNG into its session directory and prints JSONL events. */
const STUB = `
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('codex-cli 9.9.9-stub'); process.exit(0) }
let prompt = ''
process.stdin.setEncoding('utf8').on('data', (d) => (prompt += d)).on('end', () => {
  const home = process.env.CODEX_HOME
  writeFileSync(join(home, 'seen.json'), JSON.stringify({ args, prompt, keys: Object.keys(process.env) }))
  const dir = join(home, 'generated_images', '${SESSION}')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '${SOURCE}'), readFileSync(join(home, 'source.png')))
  console.log(JSON.stringify({ type: 'thread.started', thread_id: '${SESSION}' }))
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 2 } }))
})
`

/** A temp dir with a fake CODEX_HOME (config, generated source, a decoy session), the stub, a prompt and a ref. */
function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'imagegen-test-'))
  const home = join(dir, 'codex-home')
  mkdirSync(home)
  writeFileSync(join(home, 'config.toml'), CONFIG)
  writeFileSync(join(home, 'source.png'), fakePng(true))
  // A newer PNG in another session must never be picked up.
  mkdirSync(join(home, 'generated_images', 'other-session'), {
    recursive: true
  })
  writeFileSync(join(home, 'generated_images', 'other-session', 'exec-decoy.png'), fakePng(false))
  writeFileSync(join(dir, 'stub.mjs'), STUB)
  writeFileSync(join(dir, 'prompt.txt'), 'draw a test grid')
  writeFileSync(join(dir, 'ref.png'), fakePng(false))
  const env = {
    ...process.env,
    CODEX_HOME: home,
    OPENAI_API_KEY: 'sk-test',
    codex_api_key: 'sk-test2'
  }
  return { dir, env }
}

function expectRecord(record, dir, out) {
  expect(record).toMatchObject({
    id: `${SESSION}/${SOURCE}`,
    sessionId: SESSION,
    sourceFile: SOURCE,
    outFile: join(out, 'grid.png'),
    width: 2,
    height: 1,
    c2pa: true,
    codexVersion: 'codex-cli 9.9.9-stub',
    codexRoute: '--codex',
    prompt: 'draw a test grid',
    usage: [{ usage: { input_tokens: 10, output_tokens: 2 } }]
  })
  expect(record.sourceSha256).toMatch(/^[0-9a-f]{64}$/)
  expect(record.outSha256).toBe(record.sourceSha256)
  expect(record.references).toEqual([
    {
      file: join(dir, 'ref.png'),
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/)
    }
  ])
  expect(Date.parse(record.finishedAt)).toBeGreaterThanOrEqual(Date.parse(record.startedAt))
}

describe('antics imagegen arguments', () => {
  it('parses arguments, repeating --ref and defaulting the provenance file into --out', () => {
    expect(parseArgs(['--prompt-file', 'p.txt', '--ref', 'a.png', '--ref', 'b.png', '--out', 'o'])).toEqual({
      promptFile: 'p.txt',
      out: 'o',
      refs: ['a.png', 'b.png'],
      provenance: join('o', 'provenance.json')
    })
    expect(() => parseArgs(['--out', 'o'])).toThrow(/--prompt-file and --out are required/)
    expect(() => parseArgs(['--prompt-file', 'p', '--out'])).toThrow(/--out needs a value/)
    expect(() => parseArgs(['--prompt-file', 'p', '--out', 'o', '--yolo', 'x'])).toThrow(/unknown argument --yolo/)
  })

  it('builds a contained exec argv that disables every configured MCP server and plugin', () => {
    expect(configuredExtensions(CONFIG)).toEqual({
      mcpServers: ['node_repl'],
      plugins: ['browser@openai-bundled', 'computer-use@openai-bundled']
    })
    const args = execArgs(CONFIG, ['ref.png'])
    expect(args.slice(0, 7)).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--color',
      'never'
    ])
    expect(args).toContain('mcp_servers={"node_repl"={enabled=false}}')
    expect(args).toContain(
      'plugins={"browser@openai-bundled"={enabled=false},"computer-use@openai-bundled"={enabled=false}}'
    )
    expect(args).toContain('--disable')
    expect(args).toContain('computer_use')
    expect(args).toContain('notify=[]')
    expect(args.slice(-3)).toEqual(['-', '--image', 'ref.png'])
    expect(args.join(' ')).not.toMatch(/dangerously|full-access|approve-for-me|workspace-write/)
  })
})

describe('antics imagegen run helpers', () => {
  it('deletes API keys from the child environment whatever their case', () => {
    expect(childEnv({ PATH: 'p', OPENAI_API_KEY: 'a', Codex_Api_Key: 'b' })).toEqual({ PATH: 'p' })
  })

  it('reads the session id from exec --json events only', () => {
    expect(sessionIdFrom('noise\n{"type":"thread.started","thread_id":"abc"}\n')).toBe('abc')
    expect(sessionIdFrom('{"type":"turn.completed"}')).toBeNull()
  })

  it('reports PNG size and the C2PA caBX chunk', () => {
    expect(pngFacts(fakePng(true))).toEqual({ width: 2, height: 1, colorType: 6, c2pa: true })
    expect(pngFacts(fakePng(false)).c2pa).toBe(false)
  })
})

describe('antics imagegen against a stub Codex', () => {
  let dir
  let env
  beforeEach(() => ({ dir, env } = makeFixture()))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('copies the session PNG into --out and appends a provenance record', async () => {
    const out = join(dir, 'out')
    const provenance = join(dir, 'prov.json')
    writeFileSync(provenance, JSON.stringify([{ id: 'earlier' }]))
    const inputs = ['--prompt-file', join(dir, 'prompt.txt'), '--ref', join(dir, 'ref.png'), '--out', out]
    const naming = ['--name', 'grid', '--provenance', provenance, '--codex', join(dir, 'stub.mjs')]
    const [record] = await generate(parseArgs(inputs.concat(naming)), env)

    expect(readFileSync(join(out, 'grid.png'))).toEqual(fakePng(true))
    const seen = JSON.parse(readFileSync(join(env.CODEX_HOME, 'seen.json'), 'utf8'))
    expect(seen.prompt).toBe('draw a test grid')
    expect(seen.args).toContain('--skip-git-repo-check')
    expect(seen.keys.map((k) => k.toUpperCase())).not.toContain('OPENAI_API_KEY')
    expect(seen.keys.map((k) => k.toUpperCase())).not.toContain('CODEX_API_KEY')

    const records = JSON.parse(readFileSync(provenance, 'utf8'))
    expect(records).toHaveLength(2)
    expect(records[0]).toEqual({ id: 'earlier' })
    expect(records[1]).toEqual(record)
    expectRecord(record, dir, out)
  })

  it('fails without copying anything when the session directory has no PNG', async () => {
    writeFileSync(
      join(dir, 'stub.mjs'),
      STUB.replace(`writeFileSync(join(dir, '${SOURCE}')`, `void (join(dir, '${SOURCE}')`)
    )
    const opts = parseArgs([
      '--prompt-file',
      join(dir, 'prompt.txt'),
      '--out',
      join(dir, 'out'),
      '--codex',
      join(dir, 'stub.mjs')
    ])
    await expect(generate(opts, env)).rejects.toThrow(/no PNG in/)
    expect(existsSync(join(dir, 'out'))).toBe(false)
  })
})
