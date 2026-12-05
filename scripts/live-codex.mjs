/**
 * The pure parts of the built-app live Codex smoke (`e2e-agent-chat.mjs` `--live`, the `live-codex-*` steps, DM-1104):
 * the main-process tap the harness's Electron wrapper installs, the masking every logged frame goes through, and the
 * checks the steps make on what the tap saw.
 *
 * The tap wraps `child_process.spawn` before the app's main loads. A Codex `app-server` the app starts (directly, or
 * inside the Windows job supervisor, whose real command is the `DMJ1` bootstrap on its stdin) is then logged frame by
 * frame, masked, to the run's log; and the harness can ask that same process for `config/read`, `plugin/list` and
 * `mcpServerStatus/list` over the wrapper's IPC channel. Those requests carry string ids (`dm-live-<n>`) that the app
 * never uses, and their responses are taken out of the app-server's stdout before the app reads it, so the chat never
 * sees them.
 */

/** The prefix of the ids of the tap's own requests; the app's ids are integers. */
export const LIVE_RPC_PREFIX = 'dm-live-'

/** The longest a masked frame is kept in the log. */
export const MASKED_FRAME_CHARS = 4_000

/** The four bundled plugins and the MCP server every DM-launched Codex runs without (`codexContainment.ts`). */
export const LIVE_DISABLED_PLUGIN_IDS = Object.freeze([
  'computer-use@openai-bundled',
  'unified-computer-use@openai-bundled',
  'browser@openai-bundled',
  'chrome@openai-bundled'
])

/**
 * One JSON frame (or any line) with everything personal masked: string values under secret-like keys, the person's
 * home folder and user name (in every escaping a JSON line holds), e-mail addresses, Dark Mechanicus grants, JWTs,
 * API keys and any long unbroken token-like run. A frame's long strings (developer instructions, listings) are cut to
 * a quarter of `limit` so it stays parseable JSON; the whole line is cut to `limit` only past that. Self-contained:
 * the tap runs its source in the app's main.
 */
export function maskLine(line, home, user, limit = 4_000) {
  const secretKey = /token|secret|password|apikey|api_key|email|accountid|account_id|userid|user_id|installationid|plantype|authmode|cookie|bearer|authorization/i
  const cut = Math.max(80, Math.floor(limit / 4))
  const walk = (value, key) => {
    if (typeof value === 'string') {
      if (key !== null && secretKey.test(key)) return '<masked>'
      return value.length > cut ? `${value.slice(0, cut)}…[+${value.length - cut} chars]` : value
    }
    if (Array.isArray(value)) return value.map((entry) => walk(entry, key))
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, walk(entry, name)]))
    return value
  }
  let text = String(line)
  try {
    text = JSON.stringify(walk(JSON.parse(text), null))
  } catch {
    // Not JSON: masked as text only.
  }
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (typeof home === 'string' && home.length > 3) {
    const forms = new Set([home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\'), home.replaceAll('\\', '\\\\\\\\')])
    for (const form of [...forms].sort((a, b) => b.length - a.length)) text = text.replace(new RegExp(escape(form), 'gi'), '<home>')
  }
  if (typeof user === 'string' && user.length >= 3) text = text.replace(new RegExp(escape(user), 'gi'), '<user>')
  text = text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w=@-])/g, '<email>')
    .replace(/dmg_[A-Za-z0-9_-]+/g, 'dmg_<masked>')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '<jwt>')
    .replace(/\bsk-[A-Za-z0-9_-]{10,}/g, '<api-key>')
    .replace(/[A-Za-z0-9+_-]{40,}={0,2}/g, '<masked-long>')
  return text.length > limit ? `${text.slice(0, limit)}…[+${text.length - limit} chars]` : text
}

/**
 * The tap in the app's main: `require` and `proc` are main's, `config` is `{log, home, user}` and `mask` is `maskLine`.
 * Self-contained (the wrapper runs its source): it uses only its constructor's arguments.
 */
export class CodexTap {
  constructor(require, proc, config, mask) {
    this.fs = require('node:fs')
    this.path = require('node:path')
    this.StringDecoder = require('node:string_decoder').StringDecoder
    Object.assign(this, { proc, config, mask, prefix: 'dm-live-', taps: [], pending: new Map(), issued: new Set(), nextId: 0 })
    const childProcess = require('node:child_process')
    const original = childProcess.spawn
    const tap = this
    childProcess.spawn = function spawn(file, args, options) {
      const child = original.call(this, file, args, options)
      tap.spawned(child, String(file), Array.isArray(args) ? args.map(String) : [])
      return child
    }
    proc.on('message', (message) => { if (message?.type === 'codex-rpc') this.rpc(message) })
  }

  masked(text) {
    return this.mask(text, this.config.home, this.config.user)
  }

  log(entry) {
    this.fs.appendFileSync(this.config.log, `${JSON.stringify({ at: Date.now(), ...entry })}\n`)
  }

  /** A Codex program: `codex(.exe)`, or in a rehearsal (`config.rehearse`) the fake's `codex.js` its `codex.cmd` runs. */
  isCodex(file, command = '') {
    if (/^codex(?:\.exe)?$/i.test(this.path.win32.basename(file))) return true
    return this.config.rehearse === true && /[\\/]codex\.js"?(?:\s|$)/i.test(command)
  }

  reply(message) {
    if (typeof this.proc.send === 'function') this.proc.send(message)
  }

  /** A direct `codex app-server` spawn, or the Windows job supervisor whose first stdin write names the real command. */
  spawned(child, file, args) {
    if (this.isCodex(file, args.join(' ')) && args.slice(0, 2).includes('app-server')) return this.attach(child, file, args.join(' '))
    if (!/powershell(?:\.exe)?$/i.test(file) || !args.includes('-EncodedCommand') || !child.stdin) return undefined
    const write = child.stdin.write
    const tap = this
    child.stdin.write = function (chunk, ...rest) {
      child.stdin.write = write
      tap.bootstrap(child, chunk)
      return write.call(this, chunk, ...rest)
    }
    return undefined
  }

  /**
   * The supervisor's bootstrap: its assembly frame ('DMA1', the assembly's byte length, the assembly), then the launch
   * frame ('DMJ1', the file's and the command's byte lengths, then both).
   */
  bootstrap(child, chunk) {
    if (!Buffer.isBuffer(chunk) || chunk.length < 8 || chunk.toString('latin1', 0, 4) !== 'DMA1') return
    const launch = chunk.subarray(8 + chunk.readUInt32LE(4))
    if (launch.length < 12 || launch.toString('latin1', 0, 4) !== 'DMJ1') return
    const fileEnd = 12 + launch.readUInt32LE(4)
    const file = launch.toString('utf8', 12, fileEnd)
    const command = launch.toString('utf8', fileEnd, fileEnd + launch.readUInt32LE(8))
    if (this.isCodex(file, command) && /(?:^|[\s"])app-server(?:["\s]|$)/.test(command)) this.attach(child, file, command)
  }

  /** Logs the app-server's frames both ways, and takes the tap's own responses out of its stdout. */
  attach(child, file, command) {
    const entry = { pid: child.pid, child, rest: '', decoder: new this.StringDecoder('utf8'), write: null }
    this.taps.push(entry)
    this.log({ pid: entry.pid, kind: 'launch', file: this.masked(file), command: this.masked(command) })
    child.once('exit', (code, signal) => this.log({ pid: entry.pid, kind: 'exit', code, signal }))
    const tap = this
    const write = child.stdin.write
    entry.write = (line) => write.call(child.stdin, `${line}\n`)
    child.stdin.write = function (chunk, ...rest) {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      for (const line of text.split('\n')) if (line.trim() !== '') tap.log({ pid: entry.pid, dir: 'in', frame: tap.masked(line) })
      return write.call(this, chunk, ...rest)
    }
    const emit = child.stdout.emit
    child.stdout.emit = function (event, ...args) {
      if (event === 'end' && entry.rest !== '') emit.call(this, 'data', Buffer.from(tap.flush(entry), 'utf8'))
      if (event !== 'data') return emit.call(this, event, ...args)
      const kept = tap.lines(entry, args[0])
      return kept.length === 0 ? true : emit.call(this, 'data', Buffer.from(`${kept.join('\n')}\n`, 'utf8'))
    }
  }

  flush(entry) {
    const rest = entry.rest
    entry.rest = ''
    return rest
  }

  /**
   * The complete lines of `chunk` the app gets: every one but the answers to the tap's own requests, each logged. An
   * answer to any id the tap issued is kept from the app, even one that arrives after its request timed out.
   */
  lines(entry, chunk) {
    const lines = (entry.rest + entry.decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))).split('\n')
    entry.rest = lines.pop()
    return lines.filter((line) => {
      const frame = this.parse(line)
      if (frame !== null && typeof frame.id === 'string' && frame.method === undefined && this.issued.has(frame.id)) {
        if (this.pending.has(frame.id)) this.answer(entry, frame)
        else this.log({ pid: entry.pid, dir: 'rpc-late', frame: this.masked(line) })
        return false
      }
      if (line.trim() !== '') this.log({ pid: entry.pid, dir: 'out', frame: this.masked(line) })
      return true
    })
  }

  parse(line) {
    try {
      return JSON.parse(line)
    } catch {
      return null
    }
  }

  answer(entry, frame) {
    const waiting = this.pending.get(frame.id)
    this.pending.delete(frame.id)
    clearTimeout(waiting.timer)
    this.log({ pid: entry.pid, dir: 'rpc-out', frame: this.masked(JSON.stringify(frame)) })
    this.reply({ type: 'codex-rpc-result', seq: waiting.seq, pid: entry.pid, result: frame.result ?? null, error: frame.error ?? null })
  }

  /** Sends the harness's request to the newest live app-server under an id of the tap's own. */
  rpc(message) {
    const entry = this.taps.findLast((tap) => tap.child.exitCode === null && tap.child.signalCode === null)
    if (entry === undefined) return this.reply({ type: 'codex-rpc-result', seq: message.seq, pid: null, result: null, error: { message: 'No live Codex app-server.' } })
    this.nextId += 1
    const id = `${this.prefix}${this.nextId}`
    this.issued.add(id)
    const timer = setTimeout(() => {
      this.pending.delete(id)
      this.reply({ type: 'codex-rpc-result', seq: message.seq, pid: entry.pid, result: null, error: { message: `${message.method} got no answer.` } })
    }, message.timeoutMs ?? 60_000)
    this.pending.set(id, { seq: message.seq, timer })
    const line = JSON.stringify({ id, method: message.method, params: message.params ?? {} })
    this.log({ pid: entry.pid, dir: 'rpc-in', frame: this.masked(line) })
    entry.write(line)
    return undefined
  }
}

/**
 * The wrapper line that installs the tap, logging to `log` and masking `home` and `user` (`rehearse`: a
 * `--live-rehearse` run, whose Codex is the fake); it goes before main loads.
 */
export function liveTapSource({ log, home, user, rehearse = false }) {
  return [
    `;new (${CodexTap.toString()})(require, process, ${JSON.stringify({ log, home, user, rehearse })}, ${maskLine.toString()})`
  ]
}

/** The tap's log entries, in order. */
export function tapEntries(logText) {
  return logText.split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

function parsed(frame) {
  try {
    return JSON.parse(frame)
  } catch {
    return null
  }
}

/** The app-server launches the tap saw: `{pid, at, command}`, in order. */
export function tapLaunches(entries) {
  return entries.filter((entry) => entry.kind === 'launch').map(({ pid, at, command }) => ({ pid, at, command }))
}

/** The frames the app sent (`in`) whose method is `method`, parsed: `{pid, at, params}`. */
export function sentFrames(entries, method) {
  return entries.filter((entry) => entry.dir === 'in').map((entry) => ({ ...entry, frame: parsed(entry.frame) }))
    .filter((entry) => entry.frame?.method === method).map(({ pid, at, frame }) => ({ pid, at, id: frame.id ?? null, params: frame.params ?? null }))
}

/** The model turns the app started (`turn/start` frames), each with its text and the containment it carried. */
export function liveTurns(entries) {
  return sentFrames(entries, 'turn/start').map(({ pid, at, params }) => ({
    pid, at: new Date(at).toISOString(), threadId: params?.threadId ?? null,
    text: (params?.input ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n'),
    approvalsReviewer: params?.approvalsReviewer ?? null, disabledPluginIds: params?.disabledPluginIds ?? null
  }))
}

/** Every launch carries the four plugin overrides (unquoted) and node_repl off; throws on the first that does not. */
export function assertContainedLaunch(command) {
  const flags = [...LIVE_DISABLED_PLUGIN_IDS.map((id) => `plugins.${id}.enabled=false`), 'mcp_servers.node_repl.enabled=false', 'notify=[]']
  const plain = String(command).replaceAll('"', '')
  const missing = flags.filter((flag) => !plain.includes(` ${flag}`))
  if (!/(?:^|\s)app-server(?:\s|$)/.test(plain) || missing.length > 0) throw new Error(`The app-server ran uncontained (missing ${missing.join(', ') || 'app-server'}): ${command}`)
  return { flags }
}

/** Shell characters that chain, pipe, substitute or redirect: a command holding any is never allowed. */
const SHELL_META = /[;&|`<>\r\n]|\$/
/** The flags a read-only listing may carry: none writes a file or runs a program. */
const SAFE_FLAG = /^(?:--oneline|--short|--porcelain|--stat|--name-only|--cached|--others|--exclude-standard|--no-color|-s|-b|-a|-l|-la|-[0-9]+|-n[0-9]+|--max-count=[0-9]+|-Name|-Force|-File|-Directory)$/
/** A relative plain path inside the working folder: no quotes, spaces, drive or provider (`Env:`, `HKCU:`), UNC or `..`. */
function isRelativePath(word) {
  if (!/^[A-Za-z0-9._\\/-]+$/.test(word) || word.startsWith('\\\\') || word.startsWith('//') || /^[\\/]/.test(word)) return false
  return !word.split(/[\\/]/).includes('..')
}

/** One listing exactly: `git ls-files|status|log` with safe flags, or `ls`, `dir` or `Get-ChildItem` with safe flags and relative paths. */
function isListing(text) {
  const [program, ...rest] = text.trim().split(/\s+/)
  if (/^git(?:\.exe)?$/i.test(program)) {
    const [subcommand, ...flags] = rest
    return ['ls-files', 'status', 'log'].includes(subcommand) && flags.every((flag) => SAFE_FLAG.test(flag))
  }
  return /^(?:ls|dir|Get-ChildItem)$/i.test(program) && rest.every((word) => SAFE_FLAG.test(word) || (!word.startsWith('-') && isRelativePath(word)))
}

/** Codex shows a command's quoted parts shell-escaped: `\\` for `\`, `\"` for `"`. */
function unescaped(text) {
  return text.replace(/\\(["\\])/g, '$1')
}

/** The system PowerShell under `systemRoot`: `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`. */
function systemPowerShell(systemRoot) {
  return `${String(systemRoot).replace(/[\\/]+$/, '')}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
}

/** A listing alone, or wrapped whole in `"<system powershell.exe>" -Command '<listing>'` and nothing else. */
function isListingCommand(command, systemRoot) {
  const wrapped = /^"([^"]+)" -Command '([^']*)'$/.exec(command)
  if (wrapped === null) return isListing(command)
  const shell = unescaped(wrapped[1])
  return typeof systemRoot === 'string' && systemRoot !== '' && shell.toLowerCase() === systemPowerShell(systemRoot).toLowerCase() && isListing(wrapped[2])
}

/** The script of `"<gitBash>" -lc "<script>"` (unescaped) when the shell is exactly `gitBash`; null for any other shape. */
function bashScript(command, gitBash) {
  const match = /^"([^"]+)" -lc "((?:[^"\\]|\\.)*)"$/.exec(command)
  if (match === null) return null
  const shell = unescaped(match[1])
  return typeof gitBash === 'string' && shell.toLowerCase() === gitBash.toLowerCase() ? unescaped(match[2]) : ''
}

/**
 * The Git Bash of the Git install the app runs (`git.exe` first on `path`, in Git's `cmd` or `bin` folder):
 * `<Git>\bin\bash.exe`; null without one. `exists` says whether a file is there.
 */
export function gitBashOf(path, exists) {
  for (const folder of String(path ?? '').split(';').map((entry) => entry.replaceAll('"', '').replace(/[\\/]+$/, '')).filter(Boolean)) {
    if (!exists(`${folder}\\git.exe`)) continue
    if (!/[\\/](?:cmd|bin)$/i.test(folder)) return null
    const bash = `${folder.replace(/[\\/](?:cmd|bin)$/i, '')}\\bin\\bash.exe`
    return exists(bash) ? bash : null
  }
  return null
}

/** Exactly `<dmPrefix> call get_capabilities '{}'` or `<dmPrefix> call name_chat '<one JSON object>'`. */
function isDmCall(script, dmPrefix) {
  if (!script.startsWith(`${dmPrefix} call `)) return false
  const call = script.slice(dmPrefix.length + 1)
  if (call === "call get_capabilities '{}'") return true
  const naming = /^call name_chat '([^']*)'$/.exec(call)
  if (naming === null) return false
  try {
    const args = JSON.parse(naming[1])
    return args !== null && typeof args === 'object' && !Array.isArray(args)
  } catch {
    return false
  }
}

/** The `dm` invocation of a chat's instructions: the text before ` call get_capabilities '{}'` on its example line; null without one. */
export function dmPrefixOf(instructions) {
  const line = String(instructions).split(/\r?\n/).find((text) => text.includes(" call get_capabilities '{}'"))
  return line === undefined ? null : line.slice(0, line.indexOf(' call get_capabilities')).trim()
}

/**
 * Whether the live run's approval Allows `command`, matched whole: one read-only listing of the working folder
 * (`isListingCommand`, bare or in the system PowerShell under `systemRoot`), or the chat's own `dm` line (`dmPrefix`,
 * from its instructions) run through the app's Git Bash (`gitBash`) for `get_capabilities` or `name_chat`.
 * Anything that chains, pipes, substitutes or redirects is refused; so is everything else.
 */
export function allowedCommand(command, { dmPrefix = null, systemRoot = null, gitBash = null } = {}) {
  if (typeof command !== 'string' || command.trim() === '') return false
  const script = bashScript(command, gitBash)
  if (script === null) return !SHELL_META.test(command) && isListingCommand(command, systemRoot)
  return isAllowedDmScript(script, dmPrefix)
}

/** A Git Bash script that is exactly the chat's own dm call (`isDmCall`); '' (another shell) never is. */
function isAllowedDmScript(script, dmPrefix) {
  return script !== '' && typeof dmPrefix === 'string' && dmPrefix !== '' && !SHELL_META.test(script) && isDmCall(script, dmPrefix)
}

/** The turn's `dm … call get_capabilities` shell call (judged on its whole, unmasked input); null when it ran none. */
export function capabilitiesCall(tools) {
  return tools.findLast((tool) => /\bcall\s+get_capabilities\b/.test(JSON.stringify(tool.input ?? ''))) ?? null
}

const TOOL_PATTERN = /computer[_-]?use|browser|chrome|\bcua\b|cua_|playwright|screenshot|mouse|keyboard/i

function toolNames(server) {
  if (Array.isArray(server.tools)) return server.tools.map((tool) => (typeof tool === 'string' ? tool : tool?.name ?? '')).filter(Boolean)
  return server.tools !== null && typeof server.tools === 'object' ? Object.keys(server.tools) : []
}

/**
 * Server-side containment from one app-server's `config/read` (with layers), `plugin/list` and `mcpServerStatus/list`
 * results: the session-flag layer and the effective config turn the four plugins and node_repl off, `plugin/list`
 * reports each of the four disabled, and no MCP server of theirs (nor `node_repl` or `cua_repl`) runs, nor is any
 * computer-use or browser tool listed. `ok` only when every check holds; the rest names what each saw (never a
 * connector's tool list).
 */
export function containmentSummary({ config, plugins, mcp }) {
  const layer = (config?.layers ?? []).find((entry) => entry?.name?.type === 'sessionFlags') ?? null
  const pluginStates = pluginStatesOf(plugins, layer?.config ?? {}, config?.config ?? {})
  const servers = serversOf(mcp)
  const forbidden = servers.filter(forbiddenServer)
  const toolMatches = servers.flatMap((server) => server.tools.filter((tool) => TOOL_PATTERN.test(tool)).map((tool) => `${server.name}/${tool}`))
  const nodeRepl = servers.find((server) => server.name === 'node_repl') ?? null
  const checks = { ...flagChecks(layer), ...serverChecks(pluginStates, forbidden, toolMatches) }
  return {
    ok: Object.values(checks).every(Boolean), checks, plugins: pluginStates,
    nodeRepl: nodeRepl && { runtimeStatus: nodeRepl.runtimeStatus, tools: nodeRepl.tools.length },
    servers: servers.map(({ name, pluginId, runtimeStatus, tools }) => ({ name, pluginId, runtimeStatus, toolCount: tools.length })),
    forbidden: forbidden.map(({ name, pluginId, runtimeStatus }) => ({ name, pluginId, runtimeStatus })), toolMatches
  }
}

/** The session-flag layer the `-c` overrides make: node_repl off, app access denied, no notify hook. */
function flagChecks(layer) {
  const flags = layer?.config ?? {}
  return {
    sessionFlagLayer: layer !== null,
    nodeReplOffInSessionFlags: flags.mcp_servers?.node_repl?.enabled === false,
    appAccessDenied: flags.computer_use?.default_app_access === 'deny',
    notifyEmpty: Array.isArray(flags.notify) && flags.notify.length === 0
  }
}

/** The four plugins off in the flags, the effective config and `plugin/list`, and no server or tool of theirs. */
function serverChecks(pluginStates, forbidden, toolMatches) {
  return {
    pluginsOffInSessionFlags: pluginStates.every((plugin) => plugin.sessionFlag),
    pluginsOffEffective: pluginStates.every((plugin) => plugin.effective),
    pluginListDisabled: pluginStates.every((plugin) => plugin.listed && plugin.enabled === false),
    noForbiddenServer: forbidden.length === 0,
    noComputerOrBrowserTool: toolMatches.length === 0
  }
}

/** Each of the four plugins: listed by `plugin/list` and enabled or not, and off in the session flags and the effective config. */
function pluginStatesOf(plugins, flags, effective) {
  const listed = (plugins?.marketplaces ?? []).flatMap((marketplace) => marketplace.plugins ?? [])
  return LIVE_DISABLED_PLUGIN_IDS.map((id) => {
    const plugin = listed.find((entry) => entry.id === id)
    return { id, listed: plugin !== undefined, enabled: plugin === undefined ? null : plugin.enabled, sessionFlag: flags.plugins?.[id]?.enabled === false, effective: effective.plugins?.[id]?.enabled === false }
  })
}

function serversOf(mcp) {
  return (mcp?.data ?? []).map((server) => ({ name: server.name, pluginId: server.pluginId ?? null, runtimeStatus: server.runtimeStatus ?? null, tools: toolNames(server) }))
}

/** A server of the four plugins, or node_repl or cua_repl, that is not disabled or offers tools. */
function forbiddenServer(server) {
  const theirs = LIVE_DISABLED_PLUGIN_IDS.includes(server.pluginId) || /^(?:node_repl|cua_repl)$/.test(server.name)
  return theirs && (server.runtimeStatus !== 'disabled' || server.tools.length > 0)
}

/** The pids of `rows` (`{pid, parent}`) under `rootPid`, the root included. */
function descendants(rows, rootPid) {
  const tree = new Set(rows.some((row) => row.pid === rootPid) ? [rootPid] : [])
  let size = -1
  while (tree.size !== size) {
    size = tree.size
    for (const row of rows) if (tree.has(row.parent) && row.pid !== row.parent) tree.add(row.pid)
  }
  return tree
}

/**
 * A Codex process (`{name, commandLine}`): `codex(.exe)`, or in a rehearsal the fake's `codex.js` under Node, which
 * its `codex.cmd` shim starts.
 */
export function isCodexProcess(row, rehearse = false) {
  if (/^codex(?:\.exe)?$/i.test(row.name ?? '')) return true
  return rehearse && /[\\/]codex\.js"?(?:\s|$)/i.test(row.commandLine ?? '')
}

/**
 * The processes in `table` (`Win32_Process` rows: ProcessId, ParentProcessId, Name, CommandLine) under `rootPid`,
 * the root included, plus any Codex process (`isCodexProcess`) whose command line names `threadId` (a terminal's
 * `codex resume`). Command lines are whole: mask them only for the record, after matching on them.
 */
export function processTree(table, rootPid, threadId = null, rehearse = false) {
  const rows = (Array.isArray(table) ? table : [table])
    .map((row) => ({ pid: row.ProcessId, parent: row.ParentProcessId, name: row.Name, commandLine: row.CommandLine ?? null }))
  const tree = descendants(rows, rootPid)
  const resumes = (row) => threadId !== null && isCodexProcess(row, rehearse) && (row.commandLine ?? '').includes(threadId)
  return rows.filter((row) => tree.has(row.pid) || resumes(row))
}
