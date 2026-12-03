/**
 * DM-1144 throwaway probe: do the Skitarii extension's cult mechanisms work when a member runs as a GUI chat
 * (`omp --mode rpc-ui`, launched with the arguments `src/main/agentChat/agentChatLaunch.ts` builds) instead of a PTY?
 *
 *   node scripts/spike/cult-rpc-ui-probe.mjs [--model <provider/id>] [--omp <path>] [--out <dir>] [--keep]
 *
 * It makes one unique temp root and writes in it, for each launch, what main writes for a cult member: a client
 * descriptor carrying `cultRole`, instructions carrying cult rules, the OMP overlay and, as the probe goes,
 * `cult-control.json` and `cult-wake.json`. The descriptor pins a fake `dm` CLI (`<root>/dm/cli.js`, run by this Node)
 * that answers the mailbox and `cult_status` commands from `<root>/inbox.json`, so no real workspace or grant is
 * touched. Each launch runs this worktree's extension (`resources/skitarii/extension/index.ts`) under omp rpc-ui and
 * observes the eight mechanisms of the ticket. The timeline and the observations go to `--out` (default
 * `docs/reports/cult-gui-probe`); the temp root is removed at the end unless `--keep`. Only the processes this script
 * started are ever signalled, by their own pid or process group. Imported by no product code.
 */
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const EXTENSION = join(REPO, 'resources', 'skitarii', 'extension', 'index.ts')
/** `cultTools.ts`: the tools each role gets. */
const MAGOS_TOOLS = [
  'cult_status', 'cult_summon_acolyte', 'cult_dismiss_acolyte', 'cult_list_acolytes', 'cult_petition', 'cult_order_all',
  'cult_conclude_run', 'cult_create_worker_type', 'cult_list_worker_types', 'cult_retire_worker_type', 'cult_record_synthesis',
  'cult_shrine', 'cult_withdraw_job', 'cult_list_jobs'
]
const ACOLYTE_TOOLS = [
  'cult_status', 'cult_conclude_service', 'cult_shrine', 'cult_record_job', 'cult_record_verdict', 'cult_record_resume',
  'cult_record_fact_check', 'cult_list_jobs'
]
const RULES_MARKER = 'CULT-PROBE-RULES-MARKER-DM1144'
/** Parts of the fixed texts in `cultWake.ts` and `cultControl.ts`. */
const WAKE_TEXT = 'New Skitarii mail from a member of your cult run is waiting'
const PAUSED_TEXT = 'paused this cult'
const PEER_MARKER = 'PROBE-PEER-BODY-DM1144'
const SLEEP_PROMPT = 'Use the bash tool to run exactly `sleep 25` (nothing else), then reply with the single word done.'
/** Not a grant: the fake CLI accepts anything, and the real CLI is never run. */
const TOKEN = 'probe-not-a-grant'
const OVERALL_LIMIT_MS = 15 * 60_000
const SCRUBBED = /^(?:DM_|DARKMECHANICUS_|PI_|OMP_|ELECTRON_|NODE_OPTIONS$|TERM$|COLORTERM$)/i

function option(name, fallback) {
  const at = process.argv.indexOf(name)
  return at === -1 ? fallback : process.argv[at + 1]
}

const OPTIONS = {
  omp: option('--omp', join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'omp.exe' : 'omp')),
  model: option('--model', 'anthropic/claude-haiku-5-5'),
  out: resolve(option('--out', join(REPO, 'docs', 'reports', 'cult-gui-probe'))),
  keep: process.argv.includes('--keep')
}

/** The fake `dm` CLI: `<runtime> cli.js --repo <folder> call <name> -`, JSON in on stdin, one envelope out. */
const FAKE_CLI = String.raw`'use strict'
const fs = require('node:fs')
const path = require('node:path')
const root = path.dirname(__dirname)
const name = process.argv[5]
const inbox = () => { try { return JSON.parse(fs.readFileSync(path.join(root, 'inbox.json'), 'utf8')) } catch { return [] } }
const meta = ({ body, ...rest }) => rest
const page = (messages, all) => {
  const high = all.reduce((max, m) => Math.max(max, m.seq), 0)
  return { snapshotHighWater: high, nextCursor: high, hasMore: false, messages }
}
const answers = {
  get_agent_mail_status: (input, all) => ({ ...page(all.filter((m) => m.seq > (input.afterSeq || 0)).map(meta), all), pendingCount: all.length }),
  read_agent_inbox: (input, all) => page(all.filter((m) => m.seq > (input.afterSeq || 0) && m.seq <= (input.throughSeq || Infinity)), all),
  get_agent_identity: () => ({ endpointId: 'ep_probe_member', name: 'Probe member', role: 'orchestrator', boundAt: new Date(0).toISOString() }),
  acknowledge_agent_messages: () => ({ acknowledged: [] }),
  cult_status: () => ({ probe: true, state: 'running', note: 'fake dm CLI of scripts/spike/cult-rpc-ui-probe.mjs' })
}
let input = ''
process.stdin.on('data', (chunk) => { input += chunk })
process.stdin.on('end', () => {
  fs.appendFileSync(path.join(root, 'dm-calls.log'), Date.now() + ' ' + name + '\n')
  const answer = answers[name]
  const out = answer === undefined
    ? { ok: false, error: { code: 'probe_unsupported', message: 'The probe CLI does not serve ' + name + '.' } }
    : { ok: true, data: answer(JSON.parse(input || '{}'), inbox()) }
  process.stdout.write(JSON.stringify(out), () => process.exit(answer === undefined ? 1 : 0))
})
`

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

function writeJson(path, value) {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, path)
}

function rulesText(role) {
  return [
    '# Cult rules (DM-1144 probe)',
    `${RULES_MARKER}: you are the ${role} of a probe cult run. Follow the person's instructions exactly and keep replies to one word.`,
    ''
  ].join('\n')
}

/** What main writes for one member launch (`writeTerminalFiles`, `writeOmpFiles`, `writeDmClientDescriptor`). */
function chatFiles(root, name, role) {
  const chatId = `chat_probe-${name}`
  const dir = join(root, 'omp', chatId)
  const generation = randomUUID()
  const descriptor = join(dir, 'dm-client', `${generation}.json`)
  const work = join(root, 'work')
  mkdirSync(join(dir, 'dm-client'), { recursive: true, mode: 0o700 })
  mkdirSync(join(dir, 'sessions'), { recursive: true, mode: 0o700 })
  writeJson(descriptor, {
    version: 1, chatId, generation, folder: work, command: process.execPath, args: [join(root, 'dm', 'cli.js'), '--repo', work],
    cwd: work, env: {}, inherit: ['PATH', 'HOME', 'TMPDIR'], cultRole: role
  })
  const config = join(dir, 'config.yml')
  writeFileSync(config, 'setupVersion: 3\nstartup:\n  quiet: true\n', { mode: 0o600 })
  const instructions = join(root, 'instructions', `${chatId}.md`)
  writeFileSync(instructions, rulesText(role), { mode: 0o600 })
  return { name, role, chatId, dir, generation, descriptor, work, instructions, config, sessionDir: join(dir, 'sessions') }
}

/** `ompArgs` in `agentChatLaunch.ts`, with the probe's model and thinking level. */
function launchArgs(chat) {
  return [
    '--mode', 'rpc-ui', '--cwd', chat.work, '--append-system-prompt', chat.instructions,
    '--config', chat.config, '-e', EXTENSION, '--session-dir', chat.sessionDir,
    '--model', OPTIONS.model, '--thinking', 'low'
  ]
}

/** Headless `terminalEnv`: this shell's own grant, descriptor and OMP session variables never pass on. */
function launchEnv(chat) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !SCRUBBED.test(name)))
  return { ...env, DM_SKITARII_CLIENT_DESCRIPTOR: chat.descriptor, DM_SESSION_TOKEN: TOKEN }
}

function control(chat, actions) {
  writeJson(join(chat.dir, 'cult-control.json'), { version: 1, chatId: chat.chatId, epoch: chat.generation, actions })
}

function armWake(chat, wake) {
  writeJson(join(chat.dir, 'cult-wake.json'), { version: 1, chatId: chat.chatId, epoch: chat.generation, wake })
}

function cultStatus(chat) {
  try {
    return JSON.parse(readFileSync(join(chat.dir, 'cult-status.json'), 'utf8')).state
  } catch {
    return 'absent'
  }
}

function writeInbox(root, messages) {
  writeJson(join(root, 'inbox.json'), messages)
}

function peerMessage(seq) {
  const body = `${PEER_MARKER}: probe peer mail. Reply with the single word received and use no tools.`
  return {
    id: `msg_probe_${seq}`, seq, from: { endpointId: 'ep_probe_acolyte', name: 'Probe acolyte', deleted: false }, inReplyTo: null,
    bodyBytes: Buffer.byteLength(body), acceptedAt: new Date().toISOString(), acknowledgedAt: null, expiresAt: null, body
  }
}

function textOf(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.filter((block) => block?.type === 'text').map((block) => block.text).join('\n') : ''
}

const clip = (value, size = 160) => String(value ?? '').replace(/\s+/g, ' ').slice(0, size)

function messageLine(frame) {
  const { role, customType } = frame.message ?? {}
  return `${role}${customType ? `/${customType}` : ''} ${clip(textOf(frame.message))}`
}

function uiLine(frame) {
  const { type: _type, id: _id, method, ...rest } = frame
  return `${method} ${clip(JSON.stringify(rest))}`
}

/** One timeline line per frame kind worth reading; `message_update` deltas are skipped. */
const DESCRIBE = {
  ready: (frame) => `protocols=${JSON.stringify(frame.supportedProtocolVersions ?? [])}`,
  response: (frame) => `${frame.command} ${frame.success ? 'ok' : `failed: ${clip(frame.error)}`}`,
  message_start: messageLine,
  message_end: messageLine,
  tool_execution_start: (frame) => `${frame.toolName} ${clip(JSON.stringify(frame.args ?? {}), 120)}`,
  tool_execution_end: (frame) => `${frame.toolName} isError=${frame.isError === true}`,
  extension_ui_request: uiLine,
  extension_error: (frame) => `${frame.event}: ${clip(frame.error, 300)}`,
  prompt_result: (frame) => `status=${frame.status} agentInvoked=${frame.agentInvoked}`,
  agent_start: () => '',
  agent_end: (frame) => `yielded=${frame.yielded}`,
  session_settled: () => '',
  notice: (frame) => clip(JSON.stringify(frame))
}

const UI_ANSWERS = {
  select: (frame) => ({ value: (frame.options ?? []).find((label) => /approve|allow|yes/i.test(label)) ?? frame.options?.[0] }),
  confirm: () => ({ confirmed: true }),
  input: () => ({ cancelled: true }),
  editor: () => ({ cancelled: true }),
  ask: () => ({ cancelled: true }),
  form: () => ({ cancelled: true })
}

const CHILDREN = []

/** One omp rpc-ui child: JSONL out (with v2 chunk reassembly), commands in, a timeline of what happened. */
class OmpChild {
  constructor(chat) {
    this.chat = chat
    this.t0 = Date.now()
    this.timeline = []
    this.frames = []
    this.waiters = new Set()
    this.chunks = new Map()
    this.nextId = 0
    this.stderr = ''
    this.exited = null
    this.child = spawn(OPTIONS.omp, launchArgs(chat), {
      cwd: chat.work, env: launchEnv(chat), stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true
    })
    this.pid = this.child.pid
    this.exit = new Promise((done) => this.child.once('exit', (code, signal) => done(this.#ended(code, signal))))
    createInterface({ input: this.child.stdout }).on('line', (line) => this.#line(line))
    this.child.stderr.on('data', (chunk) => { this.stderr = `${this.stderr}${chunk}`.slice(-4000) })
    this.child.stdin.on('error', () => {})
    CHILDREN.push(this)
    this.note('spawn', `pid=${this.pid} ${OPTIONS.omp} ${launchArgs(chat).join(' ')}`)
  }

  ms() { return Date.now() - this.t0 }

  note(kind, detail = '') { this.timeline.push({ t: this.ms(), kind, detail }) }

  #ended(code, signal) {
    this.exited = { code, signal, at: this.ms() }
    this.note('exit', `code=${code} signal=${signal}`)
    return this.exited
  }

  #line(line) {
    let frame
    try { frame = JSON.parse(line) } catch { this.note('stdout-text', clip(line)); return }
    this.#frame(frame)
  }

  #frame(frame) {
    if (frame.type === 'rpc_chunk') { this.#chunk(frame); return }
    const t = this.ms()
    if (frame.type !== 'message_update') this.frames.push({ t, frame })
    const describe = DESCRIBE[frame.type]
    if (describe !== undefined) this.note(frame.type, describe(frame))
    if (frame.type === 'extension_ui_request') this.#answerUi(frame)
    // A waiter removes itself when it matches, so iterate over a copy.
    for (const waiter of Array.from(this.waiters)) waiter({ t, frame })
  }

  #chunk(frame) {
    const parts = this.chunks.get(frame.chunkId) ?? []
    parts[frame.index] = frame.data
    this.chunks.set(frame.chunkId, parts)
    if (parts.filter((part) => part !== undefined).length < frame.count) return
    this.chunks.delete(frame.chunkId)
    this.#frame(JSON.parse(Buffer.concat(parts.map((part) => Buffer.from(part, 'base64'))).toString('utf8')))
  }

  #answerUi(frame) {
    const answer = UI_ANSWERS[frame.method]
    if (answer === undefined) return
    const reply = { type: 'extension_ui_response', id: frame.id, ...answer(frame) }
    this.child.stdin.write(`${JSON.stringify(reply)}\n`)
    this.note('ui-answer', clip(JSON.stringify(reply)))
  }

  send(command) {
    this.nextId += 1
    const id = `probe-${this.nextId}`
    this.child.stdin.write(`${JSON.stringify({ ...command, id })}\n`)
    this.note('sent', clip(JSON.stringify(command), 120))
    return id
  }

  /** Resolves `{ t, frame }` with the first later frame `match` accepts, or null after `ms`. */
  waitFor(match, ms) {
    return new Promise((done) => {
      const check = (seen) => {
        if (!match(seen.frame)) return
        clearTimeout(timer)
        this.waiters.delete(check)
        done(seen)
      }
      const timer = setTimeout(() => { this.waiters.delete(check); done(null) }, ms)
      this.waiters.add(check)
    })
  }

  request(command, ms = 15_000) {
    const id = `probe-${this.nextId + 1}`
    const answered = this.waitFor((frame) => frame.type === 'response' && frame.id === id, ms)
    this.send(command)
    return answered
  }

  endInput() {
    this.note('probe', 'stdin end')
    this.child.stdin.end()
  }

  exitWithin(ms) {
    return Promise.race([this.exit, sleep(ms).then(() => null)])
  }

  find(match) {
    return this.frames.find(({ frame }) => match(frame)) ?? null
  }

  /** Kills this child's own group (or, on Windows, its tree), only if it still runs. */
  kill() {
    if (this.exited !== null || this.pid === undefined) return
    this.note('probe-kill', 'SIGKILL to the probe child group')
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(this.pid), '/t', '/f'], { stdio: 'ignore' })
    else process.kill(-this.pid, 'SIGKILL')
  }
}

function initCommands(ready) {
  const commands = (ready.supportedProtocolVersions ?? []).includes(2) ? [{ type: 'negotiate_protocol', protocolVersion: 2 }] : []
  return [
    ...commands,
    { type: 'set_ask_dialog', enabled: true },
    { type: 'set_subagent_subscription', level: 'progress' },
    { type: 'set_event_filter', events: null, messageUpdates: 'delta' }
  ]
}

const results = { observations: [], launches: {}, costs: [], errors: [] }

function observe(mechanism, launch, pass, detail) {
  results.observations.push({ mechanism, launch, pass, detail })
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${mechanism} (${launch}): ${detail}`)
}

/** Starts a member launch the way the GUI does, sends main's init frames and returns its first `get_state`. */
async function start(root, name, role) {
  const chat = chatFiles(root, name, role)
  const omp = new OmpChild(chat)
  const ready = await omp.waitFor((frame) => frame.type === 'ready', 60_000)
  if (ready === null) throw new Error(`${name}: no ready frame; stderr: ${omp.stderr}`)
  omp.note('probe', `ready after ${ready.t} ms`)
  for (const command of initCommands(ready.frame)) omp.send(command)
  const state = await omp.request({ type: 'get_state' }, 60_000)
  omp.note('probe', `get_state answered after ${state?.t} ms (extension session_start done)`)
  return { chat, omp, state: state?.frame.data ?? null }
}

function commandLine(pid) {
  if (process.platform === 'win32') {
    return execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' }).trim()
  }
  return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
}

/** The live members of process group `pgid` (macOS/Linux): what a tree kill of the member would end. */
function groupMembers(pgid) {
  if (process.platform === 'win32') return []
  const rows = execFileSync('ps', ['-axo', 'pid=,pgid=,command='], { encoding: 'utf8' }).split('\n')
  return rows.map((row) => row.trim().split(/\s+/)).filter((cols) => cols[1] === String(pgid)).map((cols) => `${cols[0]} ${clip(cols.slice(2).join(' '), 80)}`)
}

function observeStart(ctx, launch) {
  const { chat, omp, state } = ctx
  const tools = (state?.dumpTools ?? []).map((tool) => tool.name)
  const expected = chat.role === 'magos' ? MAGOS_TOOLS : ACOLYTE_TOOLS
  const missing = expected.filter((name) => !tools.includes(name))
  const unexpected = tools.filter((name) => name.startsWith('cult_') && !expected.includes(name))
  observe('1-tools', launch, missing.length === 0 && unexpected.length === 0,
    `${chat.role}: ${expected.length - missing.length}/${expected.length} role tools in get_state.dumpTools; missing [${missing}]; unexpected [${unexpected}]; dm/cult tools: ${tools.filter((name) => /^(dm_|cult_)/.test(name)).join(', ')}`)
  const prompt = [state?.systemPrompt ?? []].flat().join('\n')
  const at = prompt.indexOf(RULES_MARKER)
  observe('6-rules', launch, at >= 0, `rules marker in get_state.systemPrompt: ${at >= 0 ? `yes, at offset ${at} of ${prompt.length} chars` : `no (${prompt.length} chars)`}; line: "${clip(prompt.slice(Math.max(at, 0), Math.max(at, 0) + 120))}"`)
  observe('5-status', launch, cultStatus(chat) === 'idle', `after session_start (get_state answered): cult-status.json = ${cultStatus(chat)}`)
  const line = commandLine(omp.pid)
  observe('8-pid', launch, omp.pid !== undefined && line.includes(chat.sessionDir),
    `spawn pid=${omp.pid}; its command line names the chat's --session-dir (cultLedger marker): ${line.includes(chat.sessionDir)}; group members: ${groupMembers(omp.pid).length}`)
}

/** Waits for a running bash tool of a fresh prompt; null when the model ran none. */
async function busyTurn(omp, prompt = SLEEP_PROMPT) {
  const started = omp.waitFor((frame) => frame.type === 'agent_start', 60_000)
  const tool = omp.waitFor((frame) => frame.type === 'tool_execution_start' && frame.toolName === 'bash', 90_000)
  omp.send({ type: 'prompt', message: prompt })
  return { started: await started, tool: await tool }
}

async function sessionCost(omp, label) {
  const stats = await omp.request({ type: 'get_session_stats' }, 10_000)
  const data = stats?.frame.data ?? null
  results.costs.push({ launch: omp.chat.name, label, stats: data })
  return data
}

function interruptLine(omp, written, end, result) {
  const paused = omp.find((frame) => frame.type === 'message_end' && textOf(frame.message).includes(PAUSED_TEXT))
  const toolEnd = omp.find((frame) => frame.type === 'tool_execution_end' && frame.toolName === 'bash')
  const tookMs = end === null ? null : end.t - written
  const detail = `interrupt written at +${written} ms during \`sleep 25\`; agent_end ${tookMs} ms later; bash ended at +${toolEnd?.t} ms isError=${toolEnd?.frame.isError}; prompt_result status=${result?.frame.status}; paused aside: ${describeMessage(paused)}`
  return { pass: tookMs !== null && tookMs < 5_000 && toolEnd !== null && toolEnd.frame.isError === true, detail }
}

async function observeInterrupt(ctx) {
  const { chat, omp } = ctx
  const ended = omp.waitFor((frame) => frame.type === 'agent_end', 120_000)
  const settled = omp.waitFor((frame) => frame.type === 'prompt_result', 120_000)
  const { started, tool } = await busyTurn(omp)
  const atStart = cultStatus(chat)
  observe('5-status', 'A', atStart === 'working', `on agent_start (+${started?.t} ms): cult-status.json = ${atStart}`)
  const atTool = cultStatus(chat)
  const written = omp.ms()
  control(chat, [{ seq: 1, action: 'interrupt' }])
  omp.note('probe', `wrote cult-control.json [interrupt seq 1] while bash ran (tool started: ${tool !== null}; status ${atTool})`)
  const end = await ended
  const result = await settled
  await sleep(1_000)
  const { pass, detail } = interruptLine(omp, written, end, result)
  observe('2-interrupt', 'A', tool !== null && pass, detail)
  observe('5-status', 'A', cultStatus(chat) === 'idle', `1 s after the aborted turn's agent_end: cult-status.json = ${cultStatus(chat)}`)
}

/** The standing wake on a session no abort has touched: unarmed mail must not start a turn, an armed wake must. */
async function observeWake(ctx, root) {
  const { chat, omp } = ctx
  writeInbox(root, [peerMessage(1)])
  omp.note('probe', 'peer mail queued in the fake inbox; no wake armed')
  const unarmed = await omp.waitFor((frame) => frame.type === 'agent_start', 8_000)
  const started = omp.waitFor((frame) => frame.type === 'agent_start', 30_000)
  const reminder = omp.waitFor((frame) => frame.type === 'message_end' && textOf(frame.message).includes(WAKE_TEXT), 30_000)
  const ended = omp.waitFor((frame) => frame.type === 'agent_end', 120_000)
  const armed = omp.ms()
  armWake(chat, 1)
  omp.note('probe', 'armed cult-wake.json wake=1')
  const [turn, reminded, end] = [await started, await reminder, await ended]
  const body = omp.find((frame) => frame.type === 'message_end' && textOf(frame.message).includes(PEER_MARKER))
  const reply = omp.frames.filter(({ frame }) => frame.type === 'message_end' && frame.message?.role === 'assistant').at(-1)
  observe('4-wake', 'A', unarmed === null && turn !== null && reminded !== null,
    `unarmed mail started a turn within 8 s: ${unarmed !== null}; armed at +${armed} ms; agent_start ${turn === null ? 'never' : `${turn.t - armed} ms later`}; reminder: ${describeMessage(reminded)}; peer body: ${describeMessage(body)}; reply "${clip(textOf(reply?.frame.message), 40)}"; turn ended: ${end !== null}`)
  writeInbox(root, [])
  armWake(chat, null)
}

function describeMessage(seen) {
  return seen === null ? 'not seen' : `${seen.frame.message.role}/${seen.frame.message.customType ?? '-'} at +${seen.t} ms`
}

/** After the pause: does `resume` (an aside with triggerTurn) start a turn, and does a wake armed after it? */
async function observeResume(ctx, root) {
  const { chat, omp } = ctx
  const started = omp.waitFor((frame) => frame.type === 'agent_start', 10_000)
  const resumed = omp.waitFor((frame) => frame.type === 'message_end' && textOf(frame.message).includes('resumed this cult'), 10_000)
  const written = omp.ms()
  control(chat, [{ seq: 1, action: 'interrupt' }, { seq: 2, action: 'resume' }])
  omp.note('probe', 'wrote cult-control.json [resume seq 2] after the pause')
  const [turn, message] = [await started, await resumed]
  observe('2-interrupt', 'A', turn !== null,
    `resume after the pause: message ${describeMessage(message)}; agent_start ${turn === null ? 'not within 10 s' : `${turn.t - written} ms after the write`}`)
  if (turn !== null) await omp.waitFor((frame) => frame.type === 'agent_end', 90_000)
  if (turn !== null) return
  writeInbox(root, [peerMessage(2)])
  await sleep(3_000)
  const woken = omp.waitFor((frame) => frame.type === 'agent_start', 10_000)
  armWake(chat, 2)
  const wake = await woken
  observe('4-wake', 'A', wake !== null, `wake armed after pause+resume (no prompt in between): agent_start ${wake === null ? 'not within 10 s' : `at +${wake.t} ms`}`)
  if (wake !== null) await omp.waitFor((frame) => frame.type === 'agent_end', 90_000)
  writeInbox(root, [])
}

/** Exit on its own within 5 s, else after one host command (rpc mode runs a requested shutdown after a command). */
async function shutdownExit(omp, written) {
  const own = await omp.exitWithin(5_000)
  if (own !== null) return `exited on its own ${own.at - written} ms after the write, code=${own.code} signal=${own.signal}`
  const nudge = omp.ms()
  omp.send({ type: 'get_state' })
  const nudged = await omp.exitWithin(10_000)
  return `no exit within 5 s of the write; after a get_state sent at +${nudge - written} ms: ${endLine(nudged, nudge, 10_000)}`
}

async function observeBusyShutdown(ctx) {
  const { chat, omp } = ctx
  const { tool } = await busyTurn(omp)
  await sessionCost(omp, 'before shutdown')
  const written = omp.ms()
  control(chat, [{ seq: 1, action: 'interrupt' }, { seq: 2, action: 'resume' }, { seq: 3, action: 'shutdown' }])
  omp.note('probe', `wrote cult-control.json [shutdown seq 3] while bash ran (tool started: ${tool !== null})`)
  const detail = await shutdownExit(omp, written)
  observe('3-shutdown', 'A', detail.startsWith('exited on its own'), `busy (\`sleep 25\` running: ${tool !== null}): ${detail}`)
  await sleep(500)
  observe('8-pid', 'A', groupMembers(omp.pid).length === 0, `after exit, live members of group ${omp.pid}: [${groupMembers(omp.pid).join('; ')}]`)
}

async function launchA(root) {
  const ctx = await start(root, 'a-magos', 'magos')
  observeStart(ctx, 'A')
  const commands = await ctx.omp.request({ type: 'get_available_commands' })
  const names = (commands?.frame.data?.commands ?? []).flatMap((command) => [command.name, ...(command.aliases ?? [])])
  results.launches.A = { exitCommands: names.filter((name) => /^\/?(exit|quit)$/.test(name)), commandCount: names.length }
  await observeWake(ctx, root)
  await observeInterrupt(ctx)
  await observeResume(ctx, root)
  await observeBusyShutdown(ctx)
  return ctx.omp
}

async function launchB(root) {
  const ctx = await start(root, 'b-acolyte', 'acolyte')
  observeStart(ctx, 'B')
  await sleep(1_500)
  const written = ctx.omp.ms()
  control(ctx.chat, [{ seq: 1, action: 'shutdown' }])
  ctx.omp.note('probe', 'wrote cult-control.json [shutdown seq 1] while idle')
  const detail = await shutdownExit(ctx.omp, written)
  observe('3-shutdown', 'B', detail.startsWith('exited on its own'), `idle: ${detail}`)
  return ctx.omp
}

/** Pauses a fresh member through the control file; returns once the aborted turn ended. */
async function pausedMember(root, name) {
  const ctx = await start(root, name, 'magos')
  const ended = ctx.omp.waitFor((frame) => frame.type === 'agent_end', 90_000)
  await busyTurn(ctx.omp)
  control(ctx.chat, [{ seq: 1, action: 'interrupt' }])
  await ended
  await sleep(500)
  return ctx
}

/** The host-side repair candidate: after the control file's resume, the host sends rpc `resume`; then a wake. */
async function launchG(root) {
  const { chat, omp } = await pausedMember(root, 'g-host-resume')
  control(chat, [{ seq: 1, action: 'interrupt' }, { seq: 2, action: 'resume' }])
  await omp.waitFor((frame) => frame.type === 'message_end' && textOf(frame.message).includes('resumed this cult'), 5_000)
  const started = omp.waitFor((frame) => frame.type === 'agent_start', 15_000)
  const ended = omp.waitFor((frame) => frame.type === 'agent_end', 90_000)
  const since = omp.ms()
  const answer = await omp.request({ type: 'resume' }, 15_000)
  const turn = await started
  observe('2-interrupt', 'G', turn !== null, `after the control-file resume, rpc resume answered ${answer?.frame.success ? 'ok' : clip(answer?.frame.error)}; agent_start ${turn === null ? 'not within 15 s' : `${turn.t - since} ms later`}`)
  if (turn !== null) await ended
  writeInbox(root, [peerMessage(3)])
  await sleep(3_000)
  const woken = omp.waitFor((frame) => frame.type === 'agent_start', 15_000)
  armWake(chat, 1)
  const wake = await woken
  observe('4-wake', 'G', wake !== null, `wake armed after pause, control resume and rpc resume: agent_start ${wake === null ? 'not within 15 s' : `at +${wake.t} ms`}`)
  if (wake !== null) await omp.waitFor((frame) => frame.type === 'agent_end', 90_000)
  writeInbox(root, [])
  await sessionCost(omp, 'end of G')
  omp.endInput()
  return omp
}

/** Does a person's ordinary prompt after the pause also clear it, so the next wake starts a turn? */
async function launchH(root) {
  const { chat, omp } = await pausedMember(root, 'h-prompt-after-pause')
  const ended = omp.waitFor((frame) => frame.type === 'agent_end', 90_000)
  omp.send({ type: 'prompt', message: 'Reply with the single word ok and use no tools.' })
  await ended
  writeInbox(root, [peerMessage(4)])
  await sleep(3_000)
  const woken = omp.waitFor((frame) => frame.type === 'agent_start', 15_000)
  armWake(chat, 1)
  const wake = await woken
  observe('4-wake', 'H', wake !== null, `wake armed after pause then a person prompt: agent_start ${wake === null ? 'not within 15 s' : `at +${wake.t} ms`}`)
  if (wake !== null) await omp.waitFor((frame) => frame.type === 'agent_end', 90_000)
  writeInbox(root, [])
  await sessionCost(omp, 'end of H')
  omp.endInput()
  return omp
}

function endLine(exit, since, limitMs) {
  return exit === null ? `no exit within ${limitMs / 1_000} s` : `exited ${exit.at - since} ms later, code=${exit.code} signal=${exit.signal}`
}

async function launchC(root) {
  const { omp } = await start(root, 'c-eof-idle', 'magos')
  await sleep(1_000)
  const since = omp.ms()
  omp.endInput()
  const exit = await omp.exitWithin(15_000)
  observe('7-graceful-end', 'C', exit !== null && exit.code === 0, `idle, stdin closed: ${endLine(exit, since, 15_000)}`)
  return omp
}

async function launchD(root) {
  const { omp } = await start(root, 'd-eof-busy', 'magos')
  const { tool } = await busyTurn(omp)
  await sessionCost(omp, 'before stdin end')
  const since = omp.ms()
  omp.endInput()
  const exit = await omp.exitWithin(45_000)
  const toolEnd = omp.find((frame) => frame.type === 'tool_execution_end' && frame.toolName === 'bash')
  observe('7-graceful-end', 'D', exit !== null && exit.at - since < 5_000,
    `busy (\`sleep 25\` running, tool started: ${tool !== null}), stdin closed: ${endLine(exit, since, 45_000)}; bash ended at ${toolEnd === null ? 'never' : `+${toolEnd.t - since} ms isError=${toolEnd.frame.isError}`}`)
  return omp
}

async function launchE(root) {
  const { omp } = await start(root, 'e-abort-eof-busy', 'magos')
  const { tool } = await busyTurn(omp)
  await sessionCost(omp, 'before abort')
  const since = omp.ms()
  const aborted = await omp.request({ type: 'abort' }, 15_000)
  omp.endInput()
  const exit = await omp.exitWithin(15_000)
  observe('7-graceful-end', 'E', exit !== null && exit.code === 0 && exit.at - since < 5_000,
    `busy (tool started: ${tool !== null}), rpc abort answered after ${aborted === null ? 'never' : `${aborted.t - since} ms`}, then stdin closed: ${endLine(exit, since, 15_000)}`)
  return omp
}

/** Only when the rpc catalogue lists an exit command: does a `prompt` of it end the process? */
async function launchF(root) {
  const name = results.launches.A?.exitCommands?.[0]
  if (name === undefined) {
    observe('7-graceful-end', 'F', false, 'get_available_commands lists no exit or quit command: there is no rpc exit command to send')
    return null
  }
  const { omp } = await start(root, 'f-exit-command', 'magos')
  const since = omp.ms()
  const answered = await omp.request({ type: 'prompt', message: name.startsWith('/') ? name : `/${name}` }, 15_000)
  const exit = await omp.exitWithin(8_000)
  observe('7-graceful-end', 'F', exit !== null, `prompt "/${name.replace(/^\//, '')}" answered ${clip(JSON.stringify(answered?.frame.data ?? answered?.frame.error ?? null), 80)}; ${endLine(exit, since, 8_000)}`)
  if (exit === null) omp.endInput()
  return omp
}

async function runLaunch(label, run, root) {
  try {
    const omp = await run(root)
    if (omp !== null && (await omp.exitWithin(20_000)) === null) omp.kill()
  } catch (error) {
    results.errors.push(`${label}: ${error instanceof Error ? error.stack : String(error)}`)
    console.error(`${label} failed:`, error)
  }
}

function dmCalls(root) {
  try {
    const counts = {}
    for (const line of readFileSync(join(root, 'dm-calls.log'), 'utf8').split('\n').filter(Boolean)) {
      const name = line.split(' ')[1]
      counts[name] = (counts[name] ?? 0) + 1
    }
    return counts
  } catch {
    return {}
  }
}

function prepareRoot(root) {
  for (const dir of ['dm', 'work', 'instructions']) mkdirSync(join(root, dir), { recursive: true, mode: 0o700 })
  writeFileSync(join(root, 'dm', 'cli.js'), FAKE_CLI, { mode: 0o600 })
  writeInbox(root, [])
}

function writeOutputs() {
  mkdirSync(OPTIONS.out, { recursive: true })
  const lines = CHILDREN.flatMap((child) => [
    `=== launch ${child.chat.name} (role ${child.chat.role}, pid ${child.pid})`,
    ...child.timeline.map((entry) => `+${String(entry.t).padStart(6)} ms  ${entry.kind.padEnd(22)} ${entry.detail}`),
    ...(child.stderr.trim() === '' ? [] : [`stderr tail: ${clip(child.stderr, 1_000)}`])
  ])
  writeFileSync(join(OPTIONS.out, 'timeline.txt'), `${lines.join('\n')}\n`)
  writeFileSync(join(OPTIONS.out, 'results.json'), `${JSON.stringify(results, null, 2)}\n`)
  console.log(`timeline and results written to ${OPTIONS.out}`)
}

function versions() {
  return {
    omp: execFileSync(OPTIONS.omp, ['--version'], { encoding: 'utf8' }).trim(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    revision: execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    model: OPTIONS.model
  }
}

async function main() {
  const began = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'dm-cult-rpc-ui-probe-'))
  const limit = setTimeout(() => { for (const child of CHILDREN) child.kill() }, OVERALL_LIMIT_MS)
  Object.assign(results, { startedAt: new Date(began).toISOString(), root, versions: versions() })
  try {
    prepareRoot(root)
    for (const [label, run] of [['A', launchA], ['B', launchB], ['C', launchC], ['D', launchD], ['E', launchE], ['F', launchF], ['G', launchG], ['H', launchH]]) await runLaunch(label, run, root)
  } finally {
    clearTimeout(limit)
    for (const child of CHILDREN) child.kill()
    results.dmCalls = dmCalls(root)
    if (!OPTIONS.keep) rmSync(root, { recursive: true, force: true })
    results.tempRootRemoved = !existsSync(root)
    results.elapsedMs = Date.now() - began
    writeOutputs()
  }
}

await main()
