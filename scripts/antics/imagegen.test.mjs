import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  childEnv,
  configuredExtensions,
  containmentArgs,
  execArgs,
  generate,
  imageGenCalls,
  parseArgs,
  pngFacts,
  resolveCodex,
  sessionIdFrom
} from './imagegen.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CALL = 'await tools.image_gen__imagegen({prompt:"rewritten"})'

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

/**
 * Stub Codex: records what it was given (argv, prompt, env names, its cwd and that folder's contents), writes a
 * PNG into its session directory and a rollout file, and prints JSONL events.
 */
const STUB = `
import { mkdirSync, readdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('codex-cli 9.9.9-stub'); process.exit(0) }
let prompt = ''
process.stdin.setEncoding('utf8').on('data', (d) => (prompt += d)).on('end', () => {
  const home = process.env.CODEX_HOME
  const cwd = process.cwd()
  const seen = { args, prompt, keys: Object.keys(process.env), cwd, cwdEntries: readdirSync(cwd) }
  writeFileSync(join(home, 'seen.json'), JSON.stringify(seen))
  const dir = join(home, 'generated_images', '${SESSION}')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '${SOURCE}'), readFileSync(join(home, 'source.png')))
  const day = join(home, 'sessions', '2026', '11', '29')
  mkdirSync(day, { recursive: true })
  const call = { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: ${JSON.stringify(CALL)} } }
  writeFileSync(join(day, 'rollout-2026-11-29T01-00-00-${SESSION}.jsonl'), JSON.stringify(call) + '\\n')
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
    imageGenCalls: [CALL],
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

describe('antics imagegen config handling', () => {
  it('adds only the always-on overrides when config.toml is empty or missing', () => {
    expect(configuredExtensions('')).toEqual({ mcpServers: [], plugins: [] })
    const args = containmentArgs('')
    expect(args.filter((a) => a.startsWith('mcp_servers') || a.startsWith('plugins='))).toEqual([])
    expect(args).toContain('notify=[]')
    expect(args).toContain('plugins')
  })

  it('refuses MCP server definitions it cannot read instead of running uncontained', () => {
    const refused = [
      'mcp_servers = { evil = { command = "x" } }',
      '[mcp_servers]\nevil = { command = "x" }',
      'mcp_servers.evil.command = "x"',
      '[ mcp_servers.evil ]\ncommand = "x"',
      '[mcp_servers . evil]',
      '[mcp_servers.unknown.env]\nA = "b"'
    ]
    for (const toml of refused) expect(() => containmentArgs(toml), toml).toThrow(/cannot read, so it cannot disable/)
    expect(configuredExtensions('# [mcp_servers] commented out\n[mcp_servers."a.b"]\n[mcp_servers."a.b".env]')).toEqual({
      mcpServers: ['a.b'],
      plugins: []
    })
  })

  it('reads the image_gen calls from the session rollout, or none without one', () => {
    const home = mkdtempSync(join(tmpdir(), 'imagegen-rollout-'))
    try {
      expect(imageGenCalls(home, SESSION)).toEqual([])
      mkdirSync(join(home, 'sessions', '2026', '11', '29'), { recursive: true })
      const lines = [
        { payload: { type: 'custom_tool_call', input: CALL } },
        { payload: { type: 'message', content: 'mentions image_gen only in text' } }
      ]
      writeFileSync(
        join(home, 'sessions', '2026', '11', '29', `rollout-x-${SESSION}.jsonl`),
        lines.map((l) => JSON.stringify(l)).join('\n')
      )
      expect(imageGenCalls(home, SESSION)).toEqual([CALL])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('antics imagegen Codex lookup', () => {
  const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'imagegen-lookup-'))
    for (const sub of ['shim', 'bin', 'cfg']) mkdirSync(join(dir, sub))
    writeFileSync(join(dir, 'shim', 'codex.cmd'), '@echo off')
    writeFileSync(join(dir, 'bin', exeName), '')
    writeFileSync(join(dir, 'cfg', 'codex.exe'), '')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const none = () => null

  it('takes PATH first, and only a real executable there, never the codex.cmd shim', () => {
    const env = { PATH: [join(dir, 'shim'), join(dir, 'bin')].join(delimiter) }
    expect(resolveCodex('', env, () => 'appx.exe')).toEqual({ path: join(dir, 'bin', exeName), route: 'PATH' })
    const shimOnly = { PATH: join(dir, 'shim') }
    expect(resolveCodex('', shimOnly, () => 'appx.exe')).toEqual({ path: 'appx.exe', route: 'appx' })
  })

  it('falls back to the app package, then CODEX_CLI_PATH in config.toml', () => {
    const toml = `model = "x"\nCODEX_CLI_PATH = '${join(dir, 'cfg', 'codex.exe')}'\n`
    expect(resolveCodex(toml, { PATH: '' }, () => 'appx.exe').route).toBe('appx')
    expect(resolveCodex(toml, { PATH: '' }, none)).toEqual({ path: join(dir, 'cfg', 'codex.exe'), route: 'config CODEX_CLI_PATH' })
  })

  it('throws when all three routes fail', () => {
    const missing = `CODEX_CLI_PATH = '${join(dir, 'nowhere', 'codex.exe')}'`
    expect(() => resolveCodex(missing, { PATH: join(dir, 'shim') }, none)).toThrow(/Codex CLI not found/)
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
    expect(seen.cwdEntries).toEqual([])
    expect(resolve(seen.cwd).toLowerCase().startsWith(resolve(REPO).toLowerCase())).toBe(false)
    expect(existsSync(seen.cwd)).toBe(false)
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
