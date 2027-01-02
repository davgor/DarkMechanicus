import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, win32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SHIM_HELP } from '../terminals/agentExecutable'
import { claudeProjectName, claudeSessionExists } from '../terminals/claudeSession'
import { claudeSettings, writeClaudeSettings } from '../terminals/claudeSettingsFile'
import { ompSessionId } from '../terminals/ompSession'
import { instructionsTextFor, terminalLaunchSpec, windowsAgentProgram } from '../terminals/terminalLaunchSpec'
import { terminalInstructions } from '../terminals/terminalFiles'
import { agentChatLaunch, type AgentChatLaunchInput } from './agentChatLaunch'
import { agentChatRig } from './__mocks__/agentChatRig'
import { CODEX_CONTAINMENT_ARGS, CODEX_DISABLED_PLUGIN_IDS } from './codexContainment'

const SESSION = '0b6f6c1e-3c58-4f8e-9a0b-3d2f4b7c9e11'
const FRESH = '7d1c2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f'
const KICKOFF = 'Run the epic now.'
const TOKEN = 'dmg_fixture_not_a_real_grant'
let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'dm-agent-launch-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function inputFor(kind: 'claude' | 'omp' | 'codex' | 'antigravity', platform: 'win32' | 'darwin' = 'win32'): AgentChatLaunchInput {
  const folder = join(root, 'repo')
  return {
    chat: { id: 'ch_test', folder, agent: kind, model: 'haiku', role: 'orchestrator', allowSave: false, title: 'Test', createdAt: '', updatedAt: '', sessionId: SESSION, sessionStarted: false, kickoffSent: false },
    agent: { id: kind, kind, displayName: kind, executablePath: platform === 'win32' ? `C:\\bin\\${kind}.exe` : `/bin/${kind}`, args: [], version: null, needsReview: false, connectedVia: 'found', connectedAt: '', lastProbed: '' },
    folder,
    grant: { command: process.execPath, args: [join(root, 'out', 'cli.js'), '--repo', folder], env: { DM_SESSION_TOKEN: TOKEN } },
    paths: { instructions: join(root, 'instructions.md'), launcherDir: platform === 'win32' ? null : '/app/agents/bin/ch_test', ...(kind === 'omp' ? { omp: { sessionDir: join(root, 'sessions'), config: join(root, 'config.yml'), extension: join(root, 'extension.ts'), dmClient: join(root, 'dm-client.json') } } : {}) },
    platform, env: { HOME: root, USERPROFILE: root, TERM: 'dumb', term: 'xterm', COLORTERM: 'truecolor', colorterm: 'other', dm_session_token: 'foreign', DM_SKITARII_CLIENT_DESCRIPTOR: 'foreign', NODE_OPTIONS: '--inspect', ELECTRON_ENABLE_LOGGING: '1' },
    newSessionId: () => FRESH, kickoff: KICKOFF
  }
}

/** Main's preparation uses the existing disk probes, not a renderer-provided resume flag. */
function prepareResume(input: AgentChatLaunchInput, exists: boolean): void {
  if (input.agent.kind === 'claude') {
    if (exists) {
      const project = join(root, '.claude', 'projects', claudeProjectName(input.folder))
      mkdirSync(project, { recursive: true })
      writeFileSync(join(project, `${SESSION}.jsonl`), '{}\n')
    }
    input.chat.sessionStarted = claudeSessionExists({ env: input.env, platform: input.platform, folder: input.folder, sessionId: SESSION })
  } else {
    const sessionDir = input.paths.omp!.sessionDir
    if (exists) {
      mkdirSync(sessionDir, { recursive: true })
      writeFileSync(join(sessionDir, `2026-11-24T00-00-00-000Z_${SESSION}.jsonl`), '{}\n')
    }
    input.chat.sessionId = ompSessionId(sessionDir)
    input.chat.sessionStarted = input.chat.sessionId !== null
  }
}

function expectedArgs(input: AgentChatLaunchInput, resumed: boolean): (string | undefined)[] {
  return input.agent.kind === 'claude' ? [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--forward-subagent-text', '--permission-prompt-tool', 'stdio',
    '--append-system-prompt-file', input.paths.instructions, '--settings', input.paths.claudeSettings,
    '--model', 'haiku', resumed ? '--resume' : '--session-id', SESSION
  ] : [
    '--mode', 'rpc-ui', '--cwd', input.folder, '--append-system-prompt', input.paths.instructions,
    '--config', input.paths.omp!.config, '-e', input.paths.omp!.extension, '--session-dir', input.paths.omp!.sessionDir,
    '--model', 'haiku', ...(resumed ? ['--resume', SESSION] : [])
  ]
}

describe('agentChatLaunch', () => {
  it.each((['win32', 'darwin'] as const).flatMap(platform => (['claude', 'omp'] as const).flatMap(kind => [false, true].map(resumed => ({ platform, kind, resumed })))))
    ('builds exact $kind argv, resumed=$resumed on $platform', ({ platform, kind, resumed }) => {
      const input = inputFor(kind, platform)
      prepareResume(input, resumed)
      input.paths.claudeSettings = kind === 'claude' ? join(root, 'settings.json') : undefined
      const spec = agentChatLaunch(input)
      expect(spec.args).toEqual(expectedArgs(input, resumed))
      expect(spec).toMatchObject({ file: input.agent.executablePath, cwd: input.folder, resumed, protocol: kind, sessionId: kind === 'claude' || resumed ? SESSION : null, firstMessage: resumed ? null : KICKOFF })
      expect(spec.args.join(' ')).not.toContain(TOKEN)
      expect(spec.args).not.toContain(KICKOFF)
      for (const flag of ['--bare', '--no-session-persistence', '--dangerously-skip-permissions']) expect(spec.args).not.toContain(flag)
      expect(Object.keys(spec.env).some(key => /^(?:TERM|COLORTERM|NODE_OPTIONS|ELECTRON_.*)$/i.test(key))).toBe(false)
      expect(spec.env['DM_SESSION_TOKEN']).toBe(TOKEN)
      expect(spec.env['dm_session_token']).toBeUndefined()
      expect(spec.env['DM_SKITARII_CLIENT_DESCRIPTOR']).toBe(input.paths.omp?.dmClient)
      if (platform === 'darwin') expect(spec.env['PATH']).toBe(input.paths.launcherDir)
    })

  it.each(['win32', 'darwin'] as const)('names the computer folder as TEMP and TMP only for a desktop-control launch, with the argv unchanged on %s', platform => {
    const input = inputFor('omp', platform)
    prepareResume(input, true)
    input.env = { ...input.env, TEMP: 'C:\\Users\\person\\AppData\\Local\\Temp', tmp: 'C:\\Users\\person\\AppData\\Local\\Temp' }
    const ordinary = agentChatLaunch(input)
    expect(ordinary.env['TEMP']).toBe(input.env['TEMP'])
    expect(ordinary.env['tmp']).toBe(input.env['tmp'])
    expect(ordinary.env['TMP']).toBeUndefined()

    const tempDir = join(root, 'agents', 'omp', input.chat.id, 'computer')
    const control = agentChatLaunch({ ...input, computer: { tempDir } })
    expect(control.env['TEMP']).toBe(tempDir)
    expect(control.env['TMP']).toBe(tempDir)
    const tempNames = /^(?:TEMP|TMP)$/i
    expect(Object.keys(control.env).filter(key => tempNames.test(key)).sort()).toEqual(['TEMP', 'TMP'])
    expect(control.args).toEqual(ordinary.args)
    expect(control.args[control.args.indexOf('--config') + 1]).toBe(input.paths.omp!.config)
    const withoutTemp = (env: Record<string, string>) => Object.entries(env).filter(([key]) => !tempNames.test(key))
    expect(withoutTemp(control.env)).toEqual(withoutTemp(ordinary.env))
  })

})

describe('shared launch files', () => {
  it.each(['win32', 'darwin'] as const)('uses exactly the terminal settings path and memory-guard content on %s', async platform => {
    const input = inputFor('claude', platform)
    const options = { userData: root, chatId: input.chat.id, platform, folder: input.folder, cli: input.grant, home: root, tmp: root }
    input.paths.claudeSettings = await writeClaudeSettings(options)
    const before = readFileSync(input.paths.claudeSettings, 'utf8')
    const terminal = terminalLaunchSpec({ ...input, cli: input.grant, files: input.paths })
    const gui = agentChatLaunch(input)
    expect(gui.args[gui.args.indexOf('--settings') + 1]).toBe(input.paths.claudeSettings)
    if (terminal.args !== undefined) expect(terminal.args[terminal.args.indexOf('--settings') + 1]).toBe(input.paths.claudeSettings)
    else expect(terminal.commandLine).toContain(input.paths.claudeSettings)
    expect(readFileSync(gui.args[gui.args.indexOf('--settings') + 1]!, 'utf8')).toBe(before)
    expect(JSON.parse(before)).toEqual(claudeSettings(options))
    expect(JSON.parse(before).hooks.PreToolUse[0].hooks[0].type).toBe('command')
    expect(instructionsTextFor({ chat: input.chat, cli: input.grant }, input.paths.launcherDir)).toBe(terminalInstructions({ cli: input.grant, role: input.chat.role, allowSave: input.chat.allowSave, launcherDir: input.paths.launcherDir, orchestratesRun: false }))
  })

})

describe('Windows GUI programs', () => {
  it.each(['claude', 'omp'] as const)('follows a Windows %s npm shim to node.exe and its JS target without a shell', kind => {
    const input = inputFor(kind)
    input.agent.executablePath = `C:\\npm\\${kind}.cmd`
    const script = win32.join('C:\\npm', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
    input.shimFs = { readFile: () => '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*', isFile: path => path === 'C:\\npm\\node.exe' }
    const spec = agentChatLaunch(input)
    expect(spec.file).toBe('C:\\npm\\node.exe')
    expect(spec.args[0]).toBe(script)
    expect(spec.args[1]).toBe(kind === 'claude' ? '-p' : '--mode')
    expect(spec).not.toHaveProperty('shell')
    expect(windowsAgentProgram(input.agent, input.env, 'win32', input.shimFs)).toEqual({ file: spec.file, leading: [script], viaShim: false })
  })

  it.each(['claude', 'omp'] as const)('finds node.exe on the existing case-insensitive Path for a followed %s shim', kind => {
    const input = inputFor(kind)
    input.agent.executablePath = `C:\\npm\\${kind}.cmd`
    input.env = { Path: 'C:\\runtime;C:\\Windows' }
    input.shimFs = { readFile: () => '"%dp0%\\cli.js"', isFile: path => path === 'C:\\runtime\\node.exe' }
    expect(agentChatLaunch(input).file).toBe('C:\\runtime\\node.exe')
  })

  it.each(['claude', 'omp'] as const)('refuses an unresolved %s .cmd instead of spawning a shell', kind => {
    const input = inputFor(kind)
    input.agent.executablePath = `C:\\bin\\${kind}.cmd`
    input.shimFs = { readFile: () => 'not a followable npm shim', isFile: () => false }
    expect(() => agentChatLaunch(input)).toThrow(SHIM_HELP)
  })

  it.each(['claude', 'omp'] as const)('refuses a followable %s shim without an absolute node.exe', kind => {
    const input = inputFor(kind)
    input.agent.executablePath = `C:\\npm\\${kind}.cmd`
    input.env = { Path: 'relative;C:\\runtime' }
    input.shimFs = { readFile: () => '"%dp0%\\cli.js"', isFile: () => false }
    expect(() => agentChatLaunch(input)).toThrow(/node\.exe/)
  })
})

describe('the e2e fake-omp shim', () => {
  it.runIf(process.platform === 'win32')('runs the e2e fake-omp npm-style shim on disk through node, and its first turn streams', async () => {
    const fixtures = resolve('src/main/agentChat/__fixtures__')
    const shimDir = join(root, 'shim')
    mkdirSync(shimDir, { recursive: true })
    writeFileSync(join(shimDir, 'fake-omp.cmd'), '@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nnode "%dp0%\\fake-omp.js" %*\r\n')
    const fixtureUrl = JSON.stringify(join(fixtures, 'fakeAgentCli.mjs'))
    writeFileSync(join(shimDir, 'fake-omp.js'), `process.env.FAKE_AGENT_PERSONA = 'omp'\nimport(require('node:url').pathToFileURL(${fixtureUrl}).href)\n`)
    const input = inputFor('omp')
    mkdirSync(input.folder, { recursive: true })
    input.agent.executablePath = join(shimDir, 'fake-omp.cmd')
    input.env = { ...input.env, SystemRoot: process.env['SystemRoot'], Path: dirname(process.execPath) }
    const spec = agentChatLaunch(input)
    expect(spec.file).toBe(win32.join(dirname(process.execPath), 'node.exe'))
    expect(spec.args.slice(0, 3)).toEqual([join(shimDir, 'fake-omp.js'), '--mode', 'rpc-ui'])

    const log = join(root, 'fake-agent.jsonl')
    const child = spawn(spec.file, spec.args, { cwd: spec.cwd, env: { ...spec.env, FAKE_AGENT_LOG: log }, stdio: 'pipe', windowsHide: true })
    const closed = new Promise<number | null>((resolveExit, reject) => { child.once('error', reject); child.once('close', resolveExit) })
    let stdout = ''
    let promptSent = false
    child.stdout.setEncoding('utf8')
    const golden = (name: string, direction = 'out'): string => readFileSync(join(fixtures, 'omp', `${name}.${direction}.jsonl`), 'utf8')
    const turnDone = new Promise<void>((resolveTurn) => {
      child.stdout.on('data', (data: string) => {
        stdout += data
        if (!promptSent && stdout === golden('init')) {
          promptSent = true
          child.stdin.write(`${JSON.stringify({ type: 'prompt', id: 'req_T1_prompt', message: 'hello first' })}\n`)
        }
        if (stdout.includes('"type":"prompt_result"') && stdout.endsWith('\n')) resolveTurn()
      })
    })
    child.stdin.write(golden('init', 'in'))
    await turnDone
    child.stdin.end()
    expect(await closed).toBe(0)
    expect(stdout).toBe(golden('init') + golden('text'))
    expect(JSON.parse(readFileSync(log, 'utf8'))).toMatchObject({ mode: 'omp', persona: 'omp', pid: child.pid, cwd: input.folder })
  })

})

describe('launch input boundaries', () => {
  it('returns literal kickoff text separately, including option-like first prompts', () => {
    const input = inputFor('claude')
    input.chat.firstPrompt = '--do-not-parse-as-an-option'
    expect(agentChatLaunch(input).firstMessage).toBe(input.chat.firstPrompt)
    expect(agentChatLaunch(input).args).not.toContain(input.chat.firstPrompt)
    input.chat.kickoffSent = true
    expect(agentChatLaunch(input).firstMessage).toBeNull()
    input.chat.kickoffSent = false
    for (const delivery of ['submitted', 'uncertain'] as const) {
      input.chat.firstPromptDelivery = delivery
      expect(agentChatLaunch(input).firstMessage).toBeNull()
    }
  })

  it('mints a fresh Claude UUID for a missing or invalid stored id and omits unsafe/default models', () => {
    const input = inputFor('claude')
    for (const sessionId of [null, '--invalid']) {
      input.chat.sessionId = sessionId
      input.chat.model = '--bad-model'
      const spec = agentChatLaunch(input)
      expect(spec.args.slice(-2)).toEqual(['--session-id', FRESH])
      expect(spec.args).not.toContain('--model')
    }
    input.chat.model = 'default'
    expect(agentChatLaunch(input).args).not.toContain('--model')
    input.newSessionId = () => '--invalid'
    expect(() => agentChatLaunch(input)).toThrow('UUID')
  })

  it('relaunches a switched Skitarii chat on its stored model and thinking level, and nothing else takes --thinking', () => {
    const input = inputFor('omp')
    prepareResume(input, true)
    input.chat.model = 'anthropic/claude-sonnet-5-5'
    input.chat.thinking = 'medium'
    const args = agentChatLaunch(input).args
    expect(args.slice(args.indexOf('--model'))).toEqual(['--model', 'anthropic/claude-sonnet-5-5', '--thinking', 'medium', '--resume', SESSION])
    input.chat.thinking = null
    expect(agentChatLaunch(input).args).not.toContain('--thinking')
    const claude = inputFor('claude')
    claude.chat.thinking = 'medium'
    expect(agentChatLaunch(claude).args).not.toContain('--thinking')
  })

  it('refuses mismatched agents, unsupported kinds and an unpinned grant', () => {
    const input = inputFor('claude')
    expect(() => agentChatLaunch({ ...input, chat: { ...input.chat, agent: 'omp' } })).toThrow('do not match')
    for (const kind of ['cursor', 'autonomous', 'custom'] as const) expect(() => agentChatLaunch({ ...input, agent: { ...input.agent, kind } })).toThrow('no GUI protocol')
    input.grant.args = [join(root, 'cli.js'), '--repo', join(root, 'other')]
    expect(() => agentChatLaunch(input)).toThrow()
  })
})

const INSTRUCTIONS = 'You are a Dark Mechanicus worker.\nUse dm only.'
const BYPASS = /dangerously|bypass|danger-full-access|--full-auto|--yolo|auto_review/i

/** A new Codex chat with its instructions file on disk and API keys in main's environment. */
function codexInput(platform: 'win32' | 'darwin' = 'win32'): AgentChatLaunchInput {
  const input = inputFor('codex', platform)
  writeFileSync(input.paths.instructions, INSTRUCTIONS)
  input.chat.model = 'gpt-5.5-codex'
  input.chat.sessionId = null
  input.env = { ...input.env, OPENAI_API_KEY: 'sk-main', codex_api_key: 'sk-other', OpenAI_Api_Key: 'sk-third' }
  return input
}

describe('the Codex GUI launch', () => {
  it.each(['win32', 'darwin'] as const)('runs exactly app-server plus CODEX_CONTAINMENT_ARGS on %s, with the grant env-only', platform => {
    const input = codexInput(platform)
    const spec = agentChatLaunch(input)
    expect(spec.args).toEqual(['app-server', ...CODEX_CONTAINMENT_ARGS])
    expect(spec).toMatchObject({ file: input.agent.executablePath, cwd: input.folder, protocol: 'codex', resumed: false, sessionId: null, firstMessage: KICKOFF })
    expect(spec.args.some(arg => BYPASS.test(arg))).toBe(false)
    expect(spec.args.join(' ')).not.toContain(TOKEN)
    expect(spec.args.join(' ')).not.toContain(INSTRUCTIONS)
    expect(spec.args.join(' ')).not.toContain(input.paths.instructions)
    expect(spec.env['DM_SESSION_TOKEN']).toBe(TOKEN)
    expect(Object.keys(spec.env).some(key => /^(?:OPENAI_API_KEY|CODEX_API_KEY|TERM|COLORTERM)$/i.test(key))).toBe(false)
    expect(spec.env['DM_SKITARII_CLIENT_DESCRIPTOR']).toBeUndefined()
  })

  it('carries the thread params: workspace-write, on-request, approvals to the person, instructions and disabled plugins', () => {
    const input = codexInput()
    input.chat.thinking = 'high'
    expect(agentChatLaunch(input).codexThread).toEqual({
      threadId: null, excludeTurns: false, cwd: input.folder, sandbox: 'workspace-write', approvalPolicy: 'on-request',
      approvalsReviewer: 'user', developerInstructions: INSTRUCTIONS, disabledPluginIds: [...CODEX_DISABLED_PLUGIN_IDS],
      model: 'gpt-5.5-codex', effort: 'high'
    })
    expect(agentChatLaunch(inputFor('omp')).codexThread).toBeUndefined()
  })

  it('resumes a stored thread id with excludeTurns and starts in the repair checkout when there is one', () => {
    const input = codexInput()
    input.chat.sessionId = SESSION
    input.chat.sessionStarted = false
    input.repairCheckout = join(root, 'repair')
    const spec = agentChatLaunch(input)
    expect(spec).toMatchObject({ resumed: true, sessionId: SESSION, firstMessage: null, cwd: input.repairCheckout })
    expect(spec.codexThread).toMatchObject({ threadId: SESSION, excludeTurns: true, cwd: input.repairCheckout })
    expect(spec.args).toEqual(['app-server', ...CODEX_CONTAINMENT_ARGS])
    input.chat.sessionId = '--not-a-thread'
    expect(agentChatLaunch(input).codexThread).toMatchObject({ threadId: null, excludeTurns: false })
  })

  it('leaves Codex its default model and effort for default, unsafe or non-Codex values', () => {
    const input = codexInput()
    for (const [model, thinking] of [['default', 'off'], ['--bad-model', 'minimal'], [null, null]] as const) {
      input.chat.model = model
      input.chat.thinking = thinking
      expect(agentChatLaunch(input).codexThread).toMatchObject({ model: null, effort: null })
    }
  })

  it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)('passes the effort %s, which every Codex model offers', thinking => {
    const input = codexInput()
    input.chat.thinking = thinking
    expect(agentChatLaunch(input).codexThread).toMatchObject({ effort: thinking })
  })
})

/** A new Antigravity chat with its instructions file on disk; `agy` has no stored session. */
function antigravityInput(platform: 'win32' | 'darwin' = 'win32'): AgentChatLaunchInput {
  const input = inputFor('antigravity', platform)
  writeFileSync(input.paths.instructions, INSTRUCTIONS)
  input.chat.sessionId = null
  return input
}

describe('the Antigravity GUI launch', () => {
  it.each(['win32', 'darwin'] as const)('runs exactly acp, in auto mode, when the chat stores no mode (%s)', platform => {
    const input = antigravityInput(platform)
    const spec = agentChatLaunch(input)
    expect(spec.args).toEqual(['acp'])
    expect(spec).toMatchObject({ file: input.agent.executablePath, cwd: input.folder, protocol: 'antigravity', resumed: false, sessionId: null, firstMessage: KICKOFF })
    expect(spec.acpSession).toEqual({ cwd: input.folder, sessionId: null, mcpServers: [], systemPromptAppend: INSTRUCTIONS, mode: 'auto' })
  })

  it('adds --dangerously-skip-permissions only for the stored unattended mode', () => {
    const input = antigravityInput()
    input.chat.permissionMode = 'unattended'
    const spec = agentChatLaunch(input)
    expect(spec.args).toEqual(['acp', '--dangerously-skip-permissions'])
    expect(spec.acpSession?.mode).toBe('unattended')
  })

  it.each(['default', 'accept-edits', 'auto', 'plan'] as const)('runs acp alone for the stored mode %s and reports it', mode => {
    const input = antigravityInput()
    input.chat.permissionMode = mode
    const spec = agentChatLaunch(input)
    expect(spec.args).toEqual(['acp'])
    expect(spec.acpSession?.mode).toBe(mode)
  })

  it('resumes a stored session once it has started, with any id agy gave, and starts fresh before that', () => {
    const input = antigravityInput()
    input.chat.sessionId = 'session-0001'
    input.chat.sessionStarted = true
    expect(agentChatLaunch(input)).toMatchObject({ resumed: true, sessionId: 'session-0001', firstMessage: null, acpSession: { sessionId: 'session-0001' } })
    input.chat.sessionStarted = false
    expect(agentChatLaunch(input)).toMatchObject({ resumed: false, sessionId: null, acpSession: { sessionId: null } })
  })

  it('ignores a renderer-shaped flag or mode on the record: only the schema-checked mode reaches argv', () => {
    const input = antigravityInput()
    Object.assign(input.chat, { args: ['--dangerously-skip-permissions'], flags: ['--yolo'], permissionMode: 'auto' })
    input.agent.args = []
    expect(agentChatLaunch(input).args).toEqual(['acp'])
  })

})

describe('the Antigravity GUI launch with the fake CLI', () => {
  it('starts the rig\'s fake CLI with the real launch argv and replays the turn_text golden', async () => {
    const rig = agentChatRig('antigravity')
    try {
      const { args } = agentChatLaunch(antigravityInput())
      const lines = readFileSync(join(import.meta.dirname, '__fixtures__', 'antigravity', 'turn_text.in.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
        .map(line => line.replace('Think briefly, then reply with exactly one short sentence about the number 7.', 'turn_text'))
      const command = process.platform === 'win32' ? rig.env.ComSpec ?? 'cmd.exe' : rig.executable
      const argv = process.platform === 'win32' ? ['/d', '/s', '/c', `""${rig.executable}" ${args.join(' ')}"`] : args
      const result = await new Promise<{ stdout: string }>(done => {
        const child = spawn(command, argv, { env: rig.env, windowsVerbatimArguments: true })
        let stdout = ''
        child.stdout.on('data', chunk => { stdout += chunk })
        child.on('close', () => done({ stdout }))
        child.stdin.end(`${lines.join('\n')}\n`)
      })
      const golden = readFileSync(join(import.meta.dirname, '__fixtures__', 'antigravity', 'turn_text.out.jsonl'), 'utf8')
      // The settings update belongs to the recording's own set_model; the fake leaves it out of the turn.
      const agentLines = (text: string) => text.split(/\r?\n/).filter(line => line && !line.includes('"config_option_update"')).map(line => JSON.parse(line) as unknown)
      expect(agentLines(result.stdout)).toEqual(agentLines(golden))
      expect(readFileSync(rig.env.FAKE_AGENT_LOG!, 'utf8')).toContain('"persona":"antigravity"')
    } finally {
      await rig.cleanup()
    }
  })

})

describe('the Antigravity GUI launch environment', () => {
  it('adds no API key and keeps the grant out of argv and the session spec', () => {
    const input = antigravityInput()
    input.env = { ...input.env, GEMINI_API_KEY: 'g-main' }
    const spec = agentChatLaunch(input)
    expect(JSON.stringify([spec.args, spec.acpSession])).not.toContain(TOKEN)
    expect(spec.env.DM_SESSION_TOKEN).toBe(TOKEN)
    expect(spec.env).not.toHaveProperty('TERM')
  })
})

/** An Antigravity launch whose descriptor was written for its chat bridge. */
function bridgedInput(): AgentChatLaunchInput {
  const input = antigravityInput()
  input.paths = { ...input.paths, antigravity: { dmClient: join(root, 'agents', 'antigravity', 'ch_test', 'dm-client', 'gen.json') } }
  return input
}

describe('the Antigravity GUI launch with desktop control (DM-1249)', () => {
  it('adds the computer server of a desktop-control launch by its name, the global entry registered or not, and tells the translator', () => {
    const computer = { name: 'dm_computer_0a', command: process.execPath, args: [join(root, 'out', 'chatBridge.js'), '--computer'], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] }
    const own = agentChatLaunch({ ...bridgedInput(), computerServer: 'dm_computer_0a' }).acpSession!
    expect([own.mcpServers.map(server => server.name), own.mcpServers[1]]).toEqual([['darkmechanicus', 'dm_computer_0a'], computer])
    const global = agentChatLaunch({ ...bridgedInput(), globalBridge: true, computerServer: 'dm_computer_0a' }).acpSession!
    expect(global).toMatchObject({ mcpServers: [computer], computerServer: 'dm_computer_0a' })
    expect(agentChatLaunch(bridgedInput()).acpSession).not.toHaveProperty('computerServer')
  })
})

describe('the Antigravity GUI launch chat bridge (DM-1226)', () => {
  it('passes exactly one darkmechanicus server: the dm runtime running chatBridge.js beside the pinned cli.js', () => {
    const spec = agentChatLaunch(bridgedInput())
    expect(spec.acpSession!.mcpServers).toEqual([{ name: 'darkmechanicus', command: process.execPath, args: [join(root, 'out', 'chatBridge.js')], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] }])
  })

  it('holds no grant in the entry: the token and the descriptor path reach the bridge only through agy\'s environment', () => {
    const input = bridgedInput()
    input.grant = { ...input.grant, env: { DM_SESSION_TOKEN: 'dmg_fixture_bridge_grant' } }
    const spec = agentChatLaunch(input)
    const [server] = spec.acpSession!.mcpServers
    expect(JSON.stringify([server!.command, server!.args, server!.env])).not.toContain('dmg_')
    expect(JSON.stringify(spec.acpSession)).not.toContain('dmg_')
    expect(spec.env).toMatchObject({ DM_SESSION_TOKEN: 'dmg_fixture_bridge_grant', DM_SKITARII_CLIENT_DESCRIPTOR: input.paths.antigravity!.dmClient })
  })

  it('passes the same server again on a resume', () => {
    const input = bridgedInput()
    input.chat.sessionId = 'session-0001'
    input.chat.sessionStarted = true
    const spec = agentChatLaunch(input)
    expect(spec.acpSession).toMatchObject({ sessionId: 'session-0001', mcpServers: [expect.objectContaining({ name: 'darkmechanicus' })] })
  })

  it('leaves its own server out, on a start and a resume, while agy serves the global entry, and still names the descriptor and holds the grant', () => {
    const input = { ...bridgedInput(), globalBridge: true as const }
    input.grant = { ...input.grant, env: { DM_SESSION_TOKEN: 'dmg_fixture_bridge_grant' } }
    const started = agentChatLaunch(input)
    expect(started.acpSession!.mcpServers).toEqual([])
    expect(started.env).toMatchObject({ DM_SESSION_TOKEN: 'dmg_fixture_bridge_grant', DM_SKITARII_CLIENT_DESCRIPTOR: input.paths.antigravity!.dmClient })
    input.chat.sessionId = 'session-0001'
    input.chat.sessionStarted = true
    expect(agentChatLaunch(input).acpSession).toMatchObject({ sessionId: 'session-0001', mcpServers: [] })
  })

  it('passes no server and names no descriptor when the launch has none', () => {
    const spec = agentChatLaunch(antigravityInput())
    expect(spec.acpSession!.mcpServers).toEqual([])
    expect(spec.env).not.toHaveProperty('DM_SKITARII_CLIENT_DESCRIPTOR')
  })
})
