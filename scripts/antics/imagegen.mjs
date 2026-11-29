/**
 * Development-time art wrapper: drives the person's signed-in Codex CLI built-in ImageGen unattended and
 * copies the generated PNGs into the repository with a provenance record. The app never calls this.
 * Proven by docs/reports/antics-imagegen-probe.md.
 *
 *   node scripts/antics/imagegen.mjs --prompt-file <file> --out <dir> [--ref <png>]... [--name <base>]
 *        [--provenance <json>] [--log <file>] [--codex <exe>]
 *
 * Every run is contained: `codex exec --json --skip-git-repo-check --sandbox read-only`, started in a fresh empty
 * temp folder (so no repository's `.codex/config.toml` loads), every MCP server and plugin named in
 * ~/.codex/config.toml disabled by `-c` override (an MCP definition this script cannot read refuses the run), the
 * `notify` hook emptied, the plugin, app, browser and computer-use features off, and OPENAI_API_KEY /
 * CODEX_API_KEY deleted from the child environment. The person's config file is only read, never written.
 * Outputs are picked from the run's own session directory ($CODEX_HOME/generated_images/<session id>/), never by
 * modification time.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Child-environment variables that would let Codex bill an API key instead of the signed-in subscription. */
export const API_KEY_VARS = ['OPENAI_API_KEY', 'CODEX_API_KEY']

/** Features turned off on every run, so an unattended run never loads browser or computer use on the desktop. */
const DISABLED_FEATURES = [
  'plugins',
  'remote_plugin',
  'apps',
  'computer_use',
  'browser_use',
  'browser_use_external',
  'in_app_browser'
]

const USAGE =
  'usage: node scripts/antics/imagegen.mjs --prompt-file <file> --out <dir> [--ref <png>]... [--name <base>] [--provenance <json>] [--log <file>] [--codex <exe>]'

export function parseArgs(argv) {
  const opts = { refs: [] }
  const single = {
    '--prompt-file': 'promptFile',
    '--out': 'out',
    '--name': 'name',
    '--provenance': 'provenance',
    '--log': 'log',
    '--codex': 'codex'
  }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (flag !== '--ref' && !single[flag]) throw new Error(`unknown argument ${flag}\n${USAGE}`)
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value\n${USAGE}`)
    if (flag === '--ref') opts.refs.push(value)
    else opts[single[flag]] = value
    i++
  }
  if (!opts.promptFile || !opts.out) throw new Error(`--prompt-file and --out are required\n${USAGE}`)
  opts.provenance ??= join(opts.out, 'provenance.json')
  return opts
}

export function codexHome(env = process.env) {
  return env.CODEX_HOME || join(homedir(), '.codex')
}

const KEY = String.raw`("[^"]+"|[A-Za-z0-9_-]+)`
const MCP_SERVER_HEADER = new RegExp(String.raw`^\s*\[mcp_servers\.${KEY}\]\s*(#.*)?$`)
const MCP_SUBTABLE_HEADER = new RegExp(String.raw`^\s*\[mcp_servers\.${KEY}\.[A-Za-z0-9_-]+\]\s*(#.*)?$`)
const PLUGIN_HEADER = new RegExp(String.raw`^\s*\[plugins\.${KEY}\]\s*(#.*)?$`)
const unquote = (key) => key.replace(/^"(.*)"$/, '$1')

/**
 * Every line that mentions `mcp_servers` must be a `[mcp_servers.<name>]` header or a sub-table of a server
 * already named that way; anything else (inline tables, dotted keys, `[mcp_servers]`, spaced headers) could hide
 * a server the overrides would miss, so the run is refused.
 */
function mcpServerName(line, known) {
  if (/^\s*#/.test(line) || !line.includes('mcp_servers')) return null
  const server = MCP_SERVER_HEADER.exec(line)
  if (server) return unquote(server[1])
  const sub = MCP_SUBTABLE_HEADER.exec(line)
  if (sub && known.has(unquote(sub[1]))) return null
  throw new Error(
    `config.toml defines MCP servers in a form this wrapper cannot read, so it cannot disable them: "${line.trim()}". ` +
      'Write each server as a [mcp_servers.<name>] table, or run Codex yourself.'
  )
}

/** Names of the top-level `[mcp_servers.<name>]` and `[plugins."<id>"]` tables of a Codex config.toml. */
export function configuredExtensions(toml) {
  const mcpServers = new Set()
  const plugins = new Set()
  for (const line of toml.split(/\r?\n/)) {
    const server = mcpServerName(line, mcpServers)
    if (server) mcpServers.add(server)
    const plugin = PLUGIN_HEADER.exec(line)
    if (plugin) plugins.add(unquote(plugin[1]))
  }
  return { mcpServers: [...mcpServers], plugins: [...plugins] }
}

/**
 * `-c table={"<name>"={enabled=false},…}`. Codex merges an inline table into the configured one, and quoted
 * keys survive here; a dotted `-c plugins."a@b".enabled=false` path would create a literal `"a@b"` key instead.
 */
function disableAll(table, names) {
  return `${table}={${names.map((n) => `${JSON.stringify(n)}={enabled=false}`).join(',')}}`
}

/** The `-c` / `--disable` containment overrides for the given config.toml text. */
export function containmentArgs(toml) {
  const { mcpServers, plugins } = configuredExtensions(toml)
  const args = []
  if (mcpServers.length) args.push('-c', disableAll('mcp_servers', mcpServers))
  if (plugins.length) args.push('-c', disableAll('plugins', plugins))
  args.push('-c', 'notify=[]')
  for (const feature of DISABLED_FEATURES) args.push('--disable', feature)
  return args
}

/** Full `codex exec` argv. The prompt comes on stdin (`-`); references go last so `--image` takes nothing else. */
export function execArgs(toml, refs) {
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--color',
    'never',
    ...containmentArgs(toml),
    '-',
    ...refs.flatMap((ref) => ['--image', ref])
  ]
}

/** A copy of `env` with every API-key variable removed (case-insensitively: Windows env names are). */
export function childEnv(env = process.env) {
  const out = { ...env }
  for (const key of Object.keys(out)) {
    if (API_KEY_VARS.includes(key.toUpperCase())) delete out[key]
  }
  return out
}

/** Only a real executable: a `codex.cmd` npm shim cannot be spawned without a shell (EINVAL on Windows). */
function onPath(env) {
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
  for (const dir of (env.PATH || env.Path || '').split(delimiter)) {
    if (dir && existsSync(join(dir, name))) return join(dir, name)
  }
  return null
}

function fromAppx() {
  if (process.platform !== 'win32') return null
  const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage OpenAI.Codex).InstallLocation'], {
    encoding: 'utf8',
    windowsHide: true
  })
  const location = (res.stdout || '').trim().split(/\r?\n/)[0]
  const exe = location && join(location, 'app', 'resources', 'codex.exe')
  return exe && existsSync(exe) ? exe : null
}

function fromConfig(toml) {
  const m = /^\s*CODEX_CLI_PATH\s*=\s*(?:'([^']+)'|"([^"]+)")/m.exec(toml)
  const exe = m && (m[1] ?? m[2])
  return exe && existsSync(exe) ? exe : null
}

/**
 * Resolve Codex the same way on every run: PATH, then the MSIX Desktop app, then CODEX_CLI_PATH in config.
 * `appx` is the package lookup (tests replace it).
 */
export function resolveCodex(toml, env = process.env, appx = fromAppx) {
  const routes = [
    ['PATH', () => onPath(env)],
    ['appx', appx],
    ['config CODEX_CLI_PATH', () => fromConfig(toml)]
  ]
  for (const [route, find] of routes) {
    const path = find()
    if (path) return { path, route }
  }
  throw new Error('Codex CLI not found on PATH, in the OpenAI.Codex app package or as CODEX_CLI_PATH in config.toml')
}

/** A script stub (tests) runs under this Node; a real Codex binary runs directly. */
function commandFor(exe, args) {
  return /\.[cm]?js$/i.test(exe) ? [process.execPath, [exe, ...args]] : [exe, args]
}

/** The parseable JSON events of `codex exec --json` stdout. */
function events(jsonl) {
  const out = []
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // Not an event line.
    }
  }
  return out
}

/** The run's session id from `codex exec --json` events, or null. */
export function sessionIdFrom(jsonl) {
  return events(jsonl).find((e) => e.type === 'thread.started' && e.thread_id)?.thread_id ?? null
}

/** Usage, rate-limit and error lines worth keeping from the run's events and stderr. */
function usageNotes(jsonl, stderr) {
  const notes = []
  for (const event of events(jsonl)) {
    if (event.type === 'turn.completed' && event.usage) notes.push({ usage: event.usage })
    if (event.type === 'turn.failed' || event.type === 'error')
      notes.push({ error: event.error?.message ?? event.message })
  }
  for (const line of stderr.split(/\r?\n/))
    if (/rate.?limit|usage limit|quota/i.test(line)) notes.push({ stderr: line.trim() })
  return notes
}

/** IHDR facts and whether a C2PA manifest (`caBX` chunk) is present. */
export function pngFacts(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  const facts = {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    colorType: buf[25],
    c2pa: false
  }
  for (let pos = 8; pos + 8 <= buf.length;) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('latin1', pos + 4, pos + 8)
    if (type === 'caBX') facts.c2pa = true
    if (type === 'IEND') break
    pos += 12 + len
  }
  return facts
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

function codexVersion(exe, env) {
  const [command, args] = commandFor(exe, ['--version'])
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    env,
    windowsHide: true
  })
  return (res.stdout || '').trim() || null
}

/**
 * Runs Codex in a fresh empty temp folder, removed afterwards, so a trusted repository's `.codex/config.toml`
 * (with its own MCP servers) can never load into an unattended run.
 */
async function runCodex(exe, args, prompt, env) {
  const [command, fullArgs] = commandFor(exe, args)
  const cwd = mkdtempSync(join(tmpdir(), 'imagegen-'))
  try {
    return await new Promise((resolveRun, reject) => {
      const child = spawn(command, fullArgs, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d))
      child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))
      child.on('error', reject)
      child.on('close', (code) => resolveRun({ code, stdout, stderr }))
      child.stdin.end(prompt)
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

/**
 * The code of each tool call that invoked `image_gen` in the session's rollout
 * ($CODEX_HOME/sessions/…/rollout-…-<session id>.jsonl). The model rewrites the prompt before it reaches ImageGen,
 * so this is what ImageGen was actually asked. Empty when the rollout is missing.
 */
export function imageGenCalls(home, sessionId) {
  const sessions = join(home, 'sessions')
  if (!existsSync(sessions)) return []
  const rollout = readdirSync(sessions, { recursive: true }).find((f) =>
    basename(String(f)).endsWith(`-${sessionId}.jsonl`)
  )
  if (!rollout) return []
  const calls = []
  for (const line of readFileSync(join(sessions, String(rollout)), 'utf8').split(/\r?\n/)) {
    if (!line.includes('image_gen')) continue
    const payload = JSON.parse(line).payload ?? {}
    const code = payload.input ?? payload.arguments
    if (/^(custom_tool_call|function_call)$/.test(payload.type) && String(code).includes('image_gen')) calls.push(code)
  }
  return calls
}

function appendProvenance(file, records) {
  const existing = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  if (!Array.isArray(existing)) throw new Error(`${file} is not a JSON array`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify([...existing, ...records], null, 2)}\n`)
}

/** Copy one generated PNG into `opts.out` and describe it. */
function copyOut(run, source, index, count) {
  const { opts, sessionDir } = run
  const sourcePath = join(sessionDir, source)
  const sourceBuf = readFileSync(sourcePath)
  const outName = opts.name ? `${opts.name}${count > 1 ? `-${index + 1}` : ''}.png` : source
  const outPath = join(opts.out, outName)
  copyFileSync(sourcePath, outPath)
  const facts = pngFacts(sourceBuf)
  return {
    id: `${run.sessionId}/${source}`,
    sessionId: run.sessionId,
    sourceFile: source,
    sourceSha256: sha256(sourceBuf),
    outFile: outPath,
    outSha256: sha256(readFileSync(outPath)),
    width: facts.width,
    height: facts.height,
    c2pa: facts.c2pa,
    ...run.facts
  }
}

/** One contained generation: returns the provenance records it appended. */
export async function generate(opts, env = process.env) {
  const configFile = join(codexHome(env), 'config.toml')
  const toml = existsSync(configFile) ? readFileSync(configFile, 'utf8') : ''
  const codex = opts.codex ? { path: resolve(opts.codex), route: '--codex' } : resolveCodex(toml, env)
  const prompt = readFileSync(opts.promptFile, 'utf8')
  const refs = opts.refs.map((ref) => resolve(ref))
  const args = execArgs(toml, refs)
  const runEnv = childEnv(env)
  const version = codexVersion(codex.path, runEnv)

  const startedAt = new Date()
  const run = await runCodex(codex.path, args, prompt, runEnv)
  const finishedAt = new Date()
  const sessionId = sessionIdFrom(run.stdout)
  const usage = usageNotes(run.stdout, run.stderr)
  if (opts.log) writeFileSync(opts.log, `${run.stdout}\n--- stderr ---\n${run.stderr}`)
  if (run.code !== 0) throw new Error(`codex exited ${run.code}: ${JSON.stringify(usage)}\n${run.stderr.slice(-2000)}`)
  if (!sessionId) throw new Error('codex exec --json reported no thread.started session id')

  const sessionDir = join(codexHome(env), 'generated_images', sessionId)
  const sources = existsSync(sessionDir)
    ? readdirSync(sessionDir)
        .filter((f) => /\.png$/i.test(f))
        .sort()
    : []
  if (sources.length === 0) throw new Error(`no PNG in ${sessionDir}`)

  mkdirSync(opts.out, { recursive: true })
  const facts = {
    codexVersion: version,
    codexPath: codex.path,
    codexRoute: codex.route,
    argv: args,
    prompt,
    promptFile: opts.promptFile,
    imageGenCalls: imageGenCalls(codexHome(env), sessionId),
    references: refs.map((ref) => ({
      file: ref,
      sha256: sha256(readFileSync(ref))
    })),
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt - startedAt,
    usage
  }
  const records = sources.map((source, i) => copyOut({ opts, sessionDir, sessionId, facts }, source, i, sources.length))
  appendProvenance(opts.provenance, records)
  return records
}

async function main() {
  const records = await generate(parseArgs(process.argv.slice(2)))
  for (const r of records)
    console.log(`${r.outFile}  ${r.id}  ${r.width}x${r.height}  c2pa=${r.c2pa}  ${r.durationMs} ms`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message)
    process.exit(1)
  })
}
