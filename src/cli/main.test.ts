import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DomainError } from '../core/errors'
import { bindAgentMailEndpoint, provisionAgentMailEndpoint } from '../core/services/agentMail'
import type { LinearIssueItem, LinearTransferPacket } from '../shared/domain/transfer'
import { createStubWorkspace } from '../test/stubWorkspace'
import { createHarness, type Harness } from '../test/workspaceHarness'
import type { OpenWorkspaceOptions } from '../core/workspace'
import { skillBody } from '../mcp/skills'
import { type CliHost, resolveCommand, runCli, snakeCase } from './main'

// Resolved, as the CLI resolves them: on Windows `/work/repo` becomes `D:\work\repo`.
const CWD = resolve('/work/repo')
const TOKEN_FILE = resolve('/secrets/dm')

interface Recorded {
  host: CliHost
  stdout: string[]
  stderr: string[]
  exits: number[]
  opened: OpenWorkspaceOptions[]
  files: Record<string, string>
}

function recorder(
  argv: string[],
  options: { env?: Record<string, string | undefined>; files?: Record<string, string>; stdin?: string; openError?: Error } = {}
): Recorded {
  const stdout: string[] = []
  const stderr: string[] = []
  const exits: number[] = []
  const opened: OpenWorkspaceOptions[] = []
  const files = options.files ?? {}
  return {
    stdout,
    stderr,
    exits,
    opened,
    files,
    host: {
      argv,
      env: options.env ?? {},
      cwd: CWD,
      execPath: '/old-build/electron',
      cliPath: '/old-build/out/main/cli.js',
      open: (open) => {
        opened.push(open)
        if (options.openError !== undefined) {
          throw options.openError
        }
        return createStubWorkspace({ canned: { listEpics: [] } })
      },
      readFile: (path) => files[path] ?? '',
      readStdin: () => options.stdin ?? '',
      writeStdout: (text) => stdout.push(text),
      writeStderr: (text) => stderr.push(text),
      exit: (code) => exits.push(code)
    }
  }
}

function payload(recorded: Recorded): { ok: boolean; data?: unknown; error?: { code: string } } {
  return JSON.parse(recorded.stdout.join('')) as { ok: boolean; data?: unknown; error?: { code: string } }
}

describe('command names', () => {
  it('converts the internal spelling to the one the skills use', () => {
    expect(snakeCase('claimTicket')).toBe('claim_ticket')
    expect(snakeCase('getCapabilities')).toBe('get_capabilities')
    expect(snakeCase('read')).toBe('read')
  })

  it.each(['claim_ticket', 'claimTicket'])('accepts %s', (name) => {
    expect(resolveCommand(name)).toBe('claimTicket')
  })

  it('resolves nothing for a name that is no command', () => {
    expect(resolveCommand('frobnicate')).toBeNull()
    expect(resolveCommand('claim ticket')).toBeNull()
  })
})

describe('dm --list and --describe', () => {
  it('lists every command with the capability it needs, without opening the repository', async () => {
    const recorded = recorder(['--list'])
    await runCli(recorded.host)
    const data = payload(recorded).data as { command: string; capability: string }[]
    expect(data.find((entry) => entry.command === 'claim_ticket')?.capability).toBe('attempt.claim')
    expect(recorded.opened).toEqual([])
    expect(recorded.exits).toEqual([0])
  })

  it('describes one command and its input fields', async () => {
    const recorded = recorder(['--describe', 'create_epic'])
    await runCli(recorded.host)
    expect(payload(recorded).data).toMatchObject({ command: 'create_epic', alias: 'createEpic', mutates: true })
  })

  it('discovers the external launch capability and explicit nonempty cardIds contract', async () => {
    const listed = recorder(['--list'])
    await runCli(listed.host)
    expect(payload(listed).data).toContainEqual(expect.objectContaining({ command: 'launch_kanban_cards', capability: 'kanban.launch' }))
    const described = recorder(['--describe', 'launch_kanban_cards'])
    await runCli(described.host)
    expect(payload(described).data).toMatchObject({ command: 'launch_kanban_cards', capability: 'kanban.launch', mutates: true, input: { fields: ['cardIds'] } })
    expect(payload(described).data).toMatchObject({ input: { descriptions: { cardIds: expect.stringContaining('Explicit nonempty') } } })
    const { recorded, seen } = capturing(['call', 'launch_kanban_cards', '{"cardIds":["kc_00000000000000000000000001"]}'])
    await runCli(recorded.host)
    expect(seen).toEqual([{ cardIds: ['kc_00000000000000000000000001'] }])
    expect(recorded.exits).toEqual([0])
  })

  it('lists record_delivery with the orchestrator-only run.delivery capability', async () => {
    const listed = recorder(['--list'])
    await runCli(listed.host)
    expect(payload(listed).data).toContainEqual(expect.objectContaining({ command: 'record_delivery', capability: 'run.delivery' }))
    const described = recorder(['--describe', 'record_delivery'])
    await runCli(described.host)
    expect(payload(described).data).toMatchObject({
      command: 'record_delivery',
      alias: 'recordDelivery',
      capability: 'run.delivery',
      mutates: true,
      input: { fields: ['checks', 'commit', 'idempotencyKey', 'observedInstalledVersion', 'releaseTag', 'runId', 'sprintId'] }
    })
  })

  it('refuses an unknown name with the usage exit code and writes nothing to stdout', async () => {
    const recorded = recorder(['--describe', 'frobnicate'])
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([2])
    expect(recorded.stdout).toEqual([])
    expect(recorded.stderr.join('')).toContain('unknown command')
  })
})

describe('dm and the browser commands', () => {
  it('describes browser_navigate and lists all seven browser commands under browser.drive', async () => {
    const described = recorder(['--describe', 'browser_navigate'])
    await runCli(described.host)
    expect(payload(described).data).toMatchObject({
      command: 'browser_navigate', alias: 'browserNavigate', capability: 'browser.drive', mutates: true, input: { fields: ['as', 'url'] }
    })
    expect(described.opened).toEqual([])
    expect(described.exits).toEqual([0])
    const listed = recorder(['--list'])
    await runCli(listed.host)
    const browser = (payload(listed).data as { command: string; capability: string; mutates: boolean }[])
      .filter((entry) => entry.command.startsWith('browser_'))
    expect(browser).toEqual([
      'browser_click', 'browser_navigate', 'browser_press', 'browser_read', 'browser_screenshot', 'browser_status', 'browser_type'
    ].map((command) => expect.objectContaining({ command, capability: 'browser.drive', mutates: !['browser_status', 'browser_read'].includes(command) })))
  })

  it('sends dm call browser_navigate to the command with its arguments', async () => {
    const { recorded, seen } = capturing(['call', 'browser_navigate', '{"url":"https://example.com/"}'])
    await runCli(recorded.host)
    expect(seen).toEqual([{ url: 'https://example.com/' }])
    expect(recorded.exits).toEqual([0])
  })
})

describe('dm serverInfo', () => {
  it.each([
    ['an installed app', join('C:', 'Programs', 'x', 'resources', 'app.asar', 'out', 'main', 'cli.js'), true],
    ['a repository build', join('C:', 'repo', 'out', 'main', 'cli.js'), false]
  ])('opens a granted session with serverInfo derived from the cli path of %s', async (_label, cliPath, packaged) => {
    const recorded = recorder(['call', 'list_epics'], {
      files: { [join(dirname(cliPath), '..', '..', 'package.json')]: '{"name":"dark-mechanicus","version":"9.8.7"}' }
    })
    recorded.host.cliPath = cliPath
    await runCli(recorded.host)
    expect(recorded.opened[0]?.serverInfo).toEqual({ name: 'darkmechanicus-cli', version: '9.8.7', packaged })
  })
})

describe('dm call', () => {
  it('opens the repository as a cli session and prints the result', async () => {
    const recorded = recorder(['call', 'list_epics'])
    await runCli(recorded.host)
    expect(recorded.opened[0]).toMatchObject({ transport: 'cli', repoRoot: CWD })
    expect(payload(recorded)).toEqual({ ok: true, data: [] })
    expect(recorded.exits).toEqual([0])
  })

  it('presents no grant when neither the environment nor a file has one', async () => {
    const recorded = recorder(['call', 'list_epics'])
    await runCli(recorded.host)
    expect(recorded.opened[0]?.grantToken).toBeUndefined()
  })

  it('presents the token from the environment', async () => {
    const recorded = recorder(['call', 'list_epics'], { env: { DM_SESSION_TOKEN: 'dmg_abc' } })
    await runCli(recorded.host)
    expect(recorded.opened[0]?.grantToken).toBe('dmg_abc')
  })

  it('prefers a token file, and trims it', async () => {
    const recorded = recorder(['--token-file', TOKEN_FILE, 'call', 'list_epics'], {
      env: { DM_SESSION_TOKEN: 'dmg_env' },
      files: { [TOKEN_FILE]: 'dmg_file\n' }
    })
    await runCli(recorded.host)
    expect(recorded.opened[0]?.grantToken).toBe('dmg_file')
  })

  it('presents no token for an empty token file, even when the environment has one', async () => {
    const recorded = recorder(['--token-file', TOKEN_FILE, 'call', 'list_epics'], {
      env: { DM_SESSION_TOKEN: 'dmg_env' },
      files: { [TOKEN_FILE]: '   ' }
    })
    await runCli(recorded.host)
    expect(recorded.opened[0]?.grantToken).toBeUndefined()
  })

  it('reports a refused command as a failure, not a crash', async () => {
    const recorded = recorder(['call', 'create_epic', '{"title":"x"}'], {
      openError: new DomainError('unauthorized', 'That grant is not usable')
    })
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([1])
    expect(payload(recorded).ok).toBe(false)
  })

})

describe('dm and a newer database schema', () => {
  const message = 'Database schema v14 is newer than this build supports (v13)'

  it.each([
    ['call', 'list_epics'],
    ['transfer', 'linear', '--epic', 'ep_00000000000000000000000001']
  ])('identifies the running build and the newer database owner for %j', async (...argv) => {
    const recorded = recorder(argv, { openError: new DomainError('incompatible_schema', message) })
    await runCli(recorded.host)
    const text = [...recorded.stdout, ...recorded.stderr].join('')
    expect(text).toContain(message)
    expect(text).toContain('/old-build/electron')
    expect(text).toContain('/old-build/out/main/cli.js')
    expect(text).toContain('newer build')
    expect(text).toContain('started this chat')
    expect(recorded.exits).toEqual([1])
    if (argv[0] === 'call') {
      expect(payload(recorded)).toMatchObject({ ok: false, error: { code: 'incompatible_schema' } })
    }
  })

  it('does not add schema diagnostics to unrelated failures', async () => {
    const recorded = recorder(['call', 'list_epics'], { openError: new DomainError('invalid_state', 'not ready') })
    await runCli(recorded.host)
    expect(payload(recorded)).toEqual({ ok: false, error: { code: 'invalid_state', message: 'not ready' } })
    expect(recorded.stderr).toEqual([])
  })
})

describe('dm and the grant hint', () => {
  it('says where a role comes from when a session with no grant is refused', async () => {
    const recorded = recorder(['call', 'create_epic', '{"title":"x"}'], {
      openError: new DomainError('unauthorized', 'not permitted')
    })
    await runCli(recorded.host)
    expect(recorded.stderr.join('')).toContain('presented no grant')
    expect(recorded.stderr.join('')).toContain('Agent access')
  })

  it('does not offer that hint to a session that did present one', async () => {
    const recorded = recorder(['call', 'create_epic', '{"title":"x"}'], {
      env: { DM_SESSION_TOKEN: 'dmg_abc' },
      openError: new DomainError('unauthorized', 'not permitted')
    })
    await runCli(recorded.host)
    expect(recorded.stderr.join('')).not.toContain('presented no grant')
  })

  it('keeps the hint off stdout, so the JSON stays machine-readable', async () => {
    const recorded = recorder(['call', 'create_epic', '{"title":"x"}'], {
      openError: new DomainError('unauthorized', 'not permitted')
    })
    await runCli(recorded.host)
    expect(() => JSON.parse(recorded.stdout.join(''))).not.toThrow()
  })

  it('refuses arguments that are not JSON', async () => {
    const recorded = recorder(['call', 'list_epics', 'not json'])
    await runCli(recorded.host)
    expect(payload(recorded)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(recorded.exits).toEqual([1])
  })

  it('says how to write a Windows path and names both other sources when the JSON is bad', async () => {
    const recorded = recorder(['call', 'create_epic', '{"title":"C:\\Users"}'])
    await runCli(recorded.host)
    const text = recorded.stdout.join('')
    expect(text).toContain('doubled backslashes')
    expect(text).toContain('forward slashes')
    expect(text).toContain('--args-file <path>')
    expect(text).toContain('pass -')
    expect(recorded.exits).toEqual([1])
  })
})

/** A recorder whose workspace keeps the input each command was run with. */
function capturing(argv: string[], options: Parameters<typeof recorder>[1] = {}): { recorded: Recorded; seen: unknown[] } {
  const recorded = recorder(argv, options)
  const seen: unknown[] = []
  recorded.host.open = (open) => {
    recorded.opened.push(open)
    const workspace = createStubWorkspace({ canned: {} })
    workspace.execute = (_name, input) => {
      seen.push(input)
      return Promise.resolve([])
    }
    return workspace
  }
  return { recorded, seen }
}

describe('dm call with --args-file and stdin', () => {
  it('reads the file, strips its byte-order mark, and keeps a Windows path written with doubled backslashes', async () => {
    const path = resolve(CWD, 'args.json')
    const { recorded, seen } = capturing(['call', 'create_epic', '--args-file', 'args.json'], {
      files: { [path]: '\uFEFF{"title":"C:\\\\Users\\\\dev"}' }
    })
    await runCli(recorded.host)
    expect(seen).toEqual([{ title: 'C:\\Users\\dev' }])
    expect(recorded.exits).toEqual([0])
  })

  it('reads stdin for a lone dash, and strips a byte-order mark there too', async () => {
    const { recorded, seen } = capturing(['call', 'create_epic', '-'], { stdin: '\uFEFF{"title":"from stdin"}' })
    await runCli(recorded.host)
    expect(seen).toEqual([{ title: 'from stdin' }])
    expect(recorded.exits).toEqual([0])
  })

  it('reads inline JSON as before', async () => {
    const { recorded, seen } = capturing(['call', 'create_epic', '{"title":"inline"}'])
    await runCli(recorded.host)
    expect(seen).toEqual([{ title: 'inline' }])
  })

  it('reports an unreadable arguments file as a failed result, not a crash', async () => {
    const recorded = recorder(['call', 'create_epic', '--args-file', 'missing.json'])
    recorded.host.readFile = () => {
      throw new Error('ENOENT: no such file')
    }
    await runCli(recorded.host)
    expect(payload(recorded)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(recorded.stdout.join('')).toContain('ENOENT')
    expect(recorded.exits).toEqual([1])
  })

  it('names a non-Error failure to read the arguments file in the message', async () => {
    const recorded = recorder(['call', 'create_epic', '--args-file', 'locked.json'])
    recorded.host.readFile = () => {
      throw 'locked by another process'
    }
    await runCli(recorded.host)
    expect(payload(recorded)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(recorded.stdout.join('')).toContain('locked by another process')
  })

  it('refuses inline JSON together with --args-file before opening anything', async () => {
    const recorded = recorder(['call', 'create_epic', '{}', '--args-file', 'args.json'])
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([2])
    expect(recorded.opened).toEqual([])
    expect(recorded.stdout).toEqual([])
  })
})

describe('dm usage errors', () => {
  it('exits 2 and explains, without printing a JSON result', async () => {
    const recorded = recorder(['--role', 'orchestrator'])
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([2])
    expect(recorded.stdout).toEqual([])
    expect(recorded.stderr.join('')).toContain('Unknown option "--role"')
  })

  it('prints the help on request', async () => {
    const recorded = recorder(['--help'])
    await runCli(recorded.host)
    expect(recorded.stdout.join('')).toContain('Usage: dm')
    expect(recorded.exits).toEqual([0])
  })
})

function issue(position: number, key: string, title: string): LinearIssueItem {
  return {
    ref: `tk_${position}`,
    key,
    marker: `dm:ep_1/tk_${position}`,
    position,
    milestoneRef: 'sp_1',
    title,
    description: `Body\n\ndm:ep_1/tk_${position}`,
    priority: 3,
    labels: [],
    state: 'default',
    blockedBy: []
  }
}

const PACKET: LinearTransferPacket = {
  format: 'darkmechanicus.linear-transfer',
  version: 1,
  epicId: 'ep_1',
  revisionId: 'rv_1',
  packetHash: 'sha256:abc',
  project: { ref: 'project', marker: 'dm:ep_1/project', name: 'Linear handoff', summary: 'dm:ep_1/project', content: 'dm:ep_1/project' },
  milestones: [{ ref: 'sp_1', marker: 'dm:ep_1/sp_1', position: 1, name: 'Sprint 1: Build', description: 'dm:ep_1/sp_1' }],
  issues: [issue(1, 'DM-1', 'First ticket'), issue(2, 'DM-2', 'Second ticket')],
  relations: []
}

const EPIC = 'ep_01m6772ffwkwr2a91fsqzfz1he'
const CLAIM_TOKEN = 'at_01m44wa86sxhxz3xv76qnvza2e.gUJvQxJEDk0emfDt1HQ9H3tYGOmsf4IX'

/** A host whose workspace knows one epic (its title carries a claim token) and its transfer in `status`. */
function transferHost(
  argv: string[],
  status: string,
  options: { unknown?: boolean; env?: Record<string, string>; packet?: LinearTransferPacket | null } = {}
): Recorded {
  const recorded = recorder(argv, { env: options.env })
  recorded.host.open = (open) => {
    recorded.opened.push(open)
    const workspace = createStubWorkspace({
      canned: {
        getEpic: { id: EPIC, title: `Linear handoff ${CLAIM_TOKEN}` },
        getTransfer: { epicId: EPIC, status, packet: options.packet === undefined ? PACKET : options.packet, recorded: [], lastMismatches: [], next: [] }
      }
    })
    if (options.unknown === true) {
      workspace.getEpic = () => Promise.reject(new DomainError('not_found', 'There is no epic ep_nope.'))
    }
    return workspace
  }
  return recorded
}

describe('dm transfer linear', () => {
  it('prints the kickoff, the packet summary, the setup and the grant help as text, as a reader', async () => {
    const recorded = transferHost(['transfer', 'linear', '--epic', EPIC], 'queued', { env: { DM_SESSION_TOKEN: 'dmg_abc' } })
    await runCli(recorded.host)
    const text = recorded.stdout.join('')
    expect(recorded.exits).toEqual([0])
    expect(recorded.opened[0]).toMatchObject({ role: 'reader', transport: 'cli' })
    expect(recorded.opened[0]?.grantToken).toBeUndefined()
    expect(text.startsWith('The transfer is authorized.')).toBe(true)
    expect(text).toContain(`(${EPIC})`)
    expect(text).toContain(skillBody('linear-transfer').trimEnd())
    expect(text).not.toContain(CLAIM_TOKEN)
    expect(text).toContain('=== Packet summary ===')
    expect(text).toContain('- Sprint 1: Build: 2 issues')
    expect(text).toContain('1. DM-1 First ticket')
    expect(text).toContain('claude mcp add --transport http linear-server https://mcp.linear.app/mcp')
    expect(text).toContain('codex mcp add linear --url https://mcp.linear.app/mcp')
    expect(text).toContain('- Cursor: add https://mcp.linear.app/mcp in its MCP settings.')
    expect(text).toContain('Agent access card')
    expect(text).toContain('DM_SESSION_TOKEN')
    expect(() => JSON.parse(text) as unknown).toThrow()
  })

  it('says first when the transfer is not authorized', async () => {
    const recorded = transferHost(['transfer', 'linear', '--epic', EPIC], 'not_started')
    await runCli(recorded.host)
    expect(recorded.stdout.join('').startsWith('The transfer is not authorized yet.')).toBe(true)
    expect(recorded.exits).toEqual([0])
  })

  it('prints the packet with --json', async () => {
    const recorded = transferHost(['transfer', 'linear', '--epic', EPIC, '--json'], 'queued')
    await runCli(recorded.host)
    expect(JSON.parse(recorded.stdout.join(''))).toEqual(PACKET)
    expect(recorded.exits).toEqual([0])
  })

  it('errors for an unknown epic', async () => {
    const recorded = transferHost(['transfer', 'linear', '--epic', 'ep_nope'], 'queued', { unknown: true })
    await runCli(recorded.host)
    expect(recorded.stdout).toEqual([])
    expect(recorded.stderr.join('')).toContain('There is no epic ep_nope.')
    expect(recorded.exits).toEqual([1])
  })

  it('rejects a missing --epic as a usage mistake', async () => {
    const recorded = recorder(['transfer', 'linear'])
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([2])
    expect(recorded.opened).toEqual([])
  })
})

describe('dm transfer linear packet summary', () => {
  const LONG: LinearTransferPacket = {
    ...PACKET,
    milestones: [...PACKET.milestones, { ref: 'sp_2', marker: 'dm:ep_1/sp_2', position: 2, name: 'Sprint 2: Ship', description: 'dm:ep_1/sp_2' }],
    issues: [
      ...Array.from({ length: 11 }, (_, index): LinearIssueItem => ({ ...issue(index + 1, `DM-${index + 1}`, `Ticket ${index + 1}`), state: index === 0 ? 'completed' : 'default' })),
      { ...issue(12, 'DM-12', 'Last ticket'), milestoneRef: 'sp_2' }
    ]
  }

  it('counts a lone issue, marks completed ones and only counts the issues past the first ten', async () => {
    const recorded = transferHost(['transfer', 'linear', '--epic', EPIC], 'in_progress', { packet: LONG })
    await runCli(recorded.host)
    const text = recorded.stdout.join('')
    expect(text).toContain('- Sprint 1: Build: 11 issues')
    expect(text).toContain('- Sprint 2: Ship: 1 issue\n')
    expect(text).toContain('1. DM-1 Ticket 1 (completed)')
    expect(text).toContain('2. DM-2 Ticket 2\n')
    expect(text).toContain('… and 2 more')
    expect(text).not.toContain('DM-11 ')
  })

  it('says a verified transfer has nothing left to move', async () => {
    const recorded = transferHost(['transfer', 'linear', '--epic', EPIC], 'verified')
    await runCli(recorded.host)
    expect(recorded.stdout.join('').startsWith('This transfer is already verified; there is nothing left to move.')).toBe(true)
    expect(recorded.stdout.join('')).not.toContain('… and')
  })

  it('refuses an epic with no saved plan to transfer', async () => {
    const recorded = transferHost(['transfer', 'linear', '--epic', EPIC], 'not_started', { packet: null })
    await runCli(recorded.host)
    expect(recorded.stdout).toEqual([])
    expect(recorded.stderr.join('')).toContain('This epic has no saved plan to transfer.')
    expect(recorded.exits).toEqual([1])
  })
})

describe('dm --describe without an object shape', () => {
  it('says a command with no input takes none', async () => {
    const recorded = recorder(['--describe', 'get_project'])
    await runCli(recorded.host)
    expect(payload(recorded).data).toMatchObject({ command: 'get_project', input: null })
  })

  it('asks for a JSON object when the input is not one object shape', async () => {
    const recorded = recorder(['--describe', 'name_chat'])
    await runCli(recorded.host)
    expect(payload(recorded).data).toMatchObject({
      input: { fields: null, note: 'Pass a JSON object; the command validates it and says what is wrong.' }
    })
  })
})

describe('dm call with an unknown command', () => {
  it('exits 2 and names the command, without opening the repository', async () => {
    const recorded = recorder(['call', 'frobnicate', '{}'])
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([2])
    expect(recorded.stderr.join('')).toBe('dm: unknown command "frobnicate". Use --list to see them all.\n')
    expect(recorded.opened).toEqual([])
  })
})

describe('dm usage', () => {
  it('records an unavailable host against the run with the presented grant', async () => {
    const recorded = recorder(['usage', '--run', 'run_1', '--unavailable', 'codex', '--dry-run'], { env: { DM_SESSION_TOKEN: 'dmg_abc' } })
    recorded.host.open = (open) => {
      recorded.opened.push(open)
      return createStubWorkspace({
        canned: { getRunMetrics: { runId: 'run_1', attempts: [{ attemptId: 'at_1' }], overheadByKind: [], carriedForward: [] } }
      })
    }
    await runCli(recorded.host)
    expect(recorded.opened[0]?.grantToken).toBe('dmg_abc')
    expect(payload(recorded).data).toMatchObject({
      runId: 'run_1',
      host: 'codex',
      dryRun: true,
      created: 0,
      notes: ["Recorded as unavailable from codex: the run's orchestration bucket and 1 attempt(s) that reported nothing."]
    })
    expect(recorded.exits).toEqual([0])
  })
})

describe('dm session cleanup under SQLite contention', () => {
  it('returns a committed command result once if only closing its audit session was blocked', async () => {
    const recorded = recorder(['call', 'list_epics', '{}'])
    recorded.host.open = () => ({
      ...createStubWorkspace({ canned: { listEpics: [] } }),
      close: () => { throw Object.assign(new Error('database is locked; private storage path'), { errcode: 5 }) }
    })
    await runCli(recorded.host)
    expect(recorded.stdout).toHaveLength(1)
    expect(payload(recorded)).toEqual({ ok: true, data: [] })
    expect(recorded.exits).toEqual([0])
    expect(recorded.stderr.join('')).toMatch(/\[session_audit_busy\].+session audit/i)
    expect(recorded.stderr.join('')).not.toContain('private storage path')
  })

  it.each(['open', 'command'] as const)('reports the %s stage of SQLite contention without leaking driver details', async (stage) => {
    const busy = Object.assign(new Error('database is locked; private state.sqlite'), { errcode: 5 })
    const recorded = recorder(['call', 'list_epics', '{}'], stage === 'open' ? { openError: busy } : {})
    if (stage === 'command') recorded.host.open = () => ({
      ...createStubWorkspace(),
      execute: async () => { throw busy },
      close: () => { throw new Error('private cleanup failure') }
    })
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([1])
    expect(payload(recorded)).toEqual({ ok: false, error: {
      code: 'busy', details: { stage },
      message: `The project database is busy while ${stage === 'open' ? 'opening the command session' : 'running the command'}. Let the current write finish before trying again.`
    } })
    expect(recorded.stderr).toEqual(stage === 'open' ? [] : ['dm: Session cleanup also failed.\n'])
  })
})

describe('dm session cleanup failures', () => {
  it('keeps the original failure if only auditing the close was busy', async () => {
    const recorded = recorder(['call', 'list_epics', '{}'])
    recorded.host.open = () => ({
      ...createStubWorkspace(),
      execute: async () => { throw new Error('command failed before commit') },
      close: () => { throw Object.assign(new Error('database is locked'), { errcode: 5 }) }
    })
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([1])
    expect(recorded.stdout).toHaveLength(1)
    expect(payload(recorded)).toEqual({ ok: false, error: { code: 'internal', message: 'command failed before commit' } })
    expect(recorded.stderr.join('')).toMatch(/\[session_audit_busy\]/i)
  })

  it('does not treat an unrelated cleanup error as SQLite contention', async () => {
    const recorded = recorder(['call', 'list_epics', '{}'])
    recorded.host.open = () => ({
      ...createStubWorkspace({ canned: { listEpics: [] } }),
      close: () => { throw new Error('unrelated cleanup error') }
    })
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([1])
    expect(recorded.stdout).toHaveLength(1)
    expect(payload(recorded)).toEqual({ ok: false, error: { code: 'internal', message: 'unrelated cleanup error' } })
  })

  it('does not change the restricted poll error contract', async () => {
    const recorded = recorder(['call', 'get_agent_identity', '{}'], { openError: Object.assign(new Error('database is locked'), { errcode: 5 }) })
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([1])
    expect(payload(recorded)).toEqual({ ok: false, error: { code: 'internal', message: 'database is locked' } })
  })
})

describe('dm session modes', () => {
  const busy = () => Object.assign(new Error('database is locked'), { errcode: 5 })
  const modeOf = (open: OpenWorkspaceOptions | undefined) => ({ mailPoll: open?.mailPoll, mailRead: open?.mailRead, leaseOnly: open?.leaseOnly })

  it.each([
    ['heartbeat_attempt', { mailPoll: undefined, mailRead: undefined, leaseOnly: true }],
    ['heartbeat_kanban_card', { mailPoll: undefined, mailRead: undefined, leaseOnly: true }],
    ['list_agent_peers', { mailPoll: undefined, mailRead: true, leaseOnly: undefined }],
    ['get_agent_mail_status', { mailPoll: true, mailRead: undefined, leaseOnly: undefined }],
    ['get_agent_identity', { mailPoll: true, mailRead: undefined, leaseOnly: undefined }],
    ['list_epics', { mailPoll: undefined, mailRead: undefined, leaseOnly: undefined }]
  ] as const)('opens %s in exactly its session mode', async (command, mode) => {
    const recorded = recorder(['call', command, '{}'])
    await runCli(recorded.host)
    expect(recorded.opened).toHaveLength(1)
    expect(modeOf(recorded.opened[0])).toEqual(mode)
  })

  it('reports a peer listing that met a busy database as its own failure, like a mail poll', async () => {
    const recorded = recorder(['call', 'list_agent_peers', '{}'], { openError: busy() })
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([1])
    expect(payload(recorded)).toEqual({ ok: false, error: { code: 'internal', message: 'database is locked' } })
  })

  it('reports a heartbeat that met a busy database at the open stage, like any granted command', async () => {
    const recorded = recorder(['call', 'heartbeat_attempt', '{}'], { openError: busy() })
    await runCli(recorded.host)
    expect(recorded.exits).toEqual([1])
    expect(payload(recorded)).toMatchObject({ ok: false, error: { code: 'busy', details: { stage: 'open' } } })
  })
})

describe('dm when writing the answer fails', () => {
  it('reports the failure as JSON and exits 1', async () => {
    const recorded = recorder(['--help'])
    recorded.host.writeStdout = (text) => {
      if (recorded.stdout.length === 0 && text.startsWith('Usage')) {
        recorded.stdout.push('<lost>')
        throw new Error('write EPIPE')
      }
      recorded.stdout.push(text)
    }
    await runCli(recorded.host)
    expect(JSON.parse(recorded.stdout[1] ?? '')).toMatchObject({ ok: false, error: { code: 'internal', message: 'write EPIPE' } })
    expect(recorded.exits).toEqual([1])
  })
})

/** Mail commands, their camelCase aliases and their input fields. */
const MAIL = [
  ['get_agent_identity', 'getAgentIdentity', []],
  ['list_agent_peers', 'listAgentPeers', ['afterId', 'epicId', 'limit', 'role']],
  ['send_agent_message', 'sendAgentMessage', ['body', 'clientMessageId', 'inReplyTo', 'to']],
  ['read_agent_inbox', 'readAgentInbox', ['afterSeq', 'limit', 'throughSeq', 'unacknowledgedOnly']],
  ['acknowledge_agent_messages', 'acknowledgeAgentMessages', ['messageIds']],
  ['get_agent_mail_status', 'getAgentMailStatus', ['afterSeq', 'limit', 'throughSeq']]
] as const

/** A real repository with two desktop-bound chats; the CLI host opens real workspaces on it. */
async function mailRepo(): Promise<{ harness: Harness; a: { id: string; token: string }; b: { id: string; token: string } }> {
  const harness = createHarness()
  const desktop = harness.open('desktop')
  await desktop.initializeRepository({ name: 'CLI mail' })
  const chat = async (chatId: string): Promise<{ id: string; token: string }> => {
    const endpoint = provisionAgentMailEndpoint(desktop.ctx(), { chatId, name: `Chat ${chatId}` })
    const { grant, token } = await desktop.issueGrant({ role: 'worker', label: chatId })
    bindAgentMailEndpoint(desktop.ctx(), { endpointId: endpoint.id, grantId: grant.id })
    return { id: endpoint.id, token }
  }
  return { harness, a: await chat('chat-a'), b: await chat('chat-b') }
}

/** Runs `dm` against the real repository, presenting `token` as DM_SESSION_TOKEN. */
async function dm(harness: Harness, token: string | undefined, argv: string[], stdin?: string): Promise<Recorded> {
  const recorded = recorder(argv, { env: { DM_SESSION_TOKEN: token }, ...(stdin === undefined ? {} : { stdin }) })
  recorded.host.open = (open) => {
    recorded.opened.push(open)
    return harness.open(open.role, {
      transport: open.transport,
      ...(open.grantToken === undefined ? {} : { grantToken: open.grantToken }),
      ...(open.mailPoll === undefined ? {} : { mailPoll: open.mailPoll })
    })
  }
  await runCli(recorded.host)
  return recorded
}

it('opens the named epic draft through the documented CLI spelling without bypassing its input or grant', async () => {
  const harness = createHarness()
  try {
    const desktop = harness.open('desktop')
    await desktop.initializeRepository({})
    const { id: epicId } = await desktop.createEpic({ title: 'Restore saved plan' })
    const { token } = await desktop.issueGrant({ role: 'planner', label: 'Draft editor' })
    const args = JSON.stringify({ epicId })
    const missing = await dm(harness, token, ['call', 'open_plan_draft', '{}'])
    expect(missing.exits).toEqual([1])
    expect(payload(missing)).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('epicId') } })
    const denied = await dm(harness, undefined, ['call', 'open_plan_draft', args])
    expect(payload(denied)).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    for (const spelling of ['open_plan_draft', 'open_draft', 'openDraft']) {
      const opened = await dm(harness, token, ['call', spelling, args])
      expect(payload(opened)).toMatchObject({ ok: true, data: { epicId, view: 'draft' } })
    }
  } finally {
    harness.cleanup()
  }
})

describe('dm discovers agent mail', () => {
  it('lists all seven commands under mail.use and describes each strict input', async () => {
    const listed = recorder(['--list'])
    await runCli(listed.host)
    const entries = payload(listed).data as { command: string; capability: string }[]
    for (const [command, alias, fields] of MAIL) {
      expect(entries).toContainEqual(expect.objectContaining({ command, capability: 'mail.use' }))
      expect(resolveCommand(command)).toBe(alias)
      expect(resolveCommand(alias)).toBe(alias)
      const described = recorder(['--describe', alias])
      await runCli(described.host)
      expect(payload(described).data).toMatchObject({ command, alias, capability: 'mail.use', mutates: false, input: { fields } })
    }
    expect(listed.opened).toEqual([])
  })
})

describe('dm and agent mail on a real repository', () => {
  it('sends from stdin JSON under either spelling, replaying a retry, and reads it back', async () => {
    const { harness, a, b } = await mailRepo()
    try {
      const send = JSON.stringify({ to: b.id, clientMessageId: 'hello-1', body: 'Ready?' })
      const first = await dm(harness, a.token, ['call', 'send_agent_message', '-'], `\uFEFF${send}`)
      expect(first.exits).toEqual([0])
      expect(payload(first).data).toMatchObject({ to: b.id, clientMessageId: 'hello-1', duplicate: false })
      const retry = await dm(harness, a.token, ['call', 'sendAgentMessage', '-'], send)
      expect(payload(retry).data).toMatchObject({ messageId: (payload(first).data as { messageId: string }).messageId, duplicate: true })
      const inbox = await dm(harness, b.token, ['call', 'read_agent_inbox', '{"unacknowledgedOnly":true}'])
      expect(payload(inbox).data).toMatchObject({ messages: [{ body: 'Ready?', from: { endpointId: a.id, name: 'Chat chat-a' } }], snapshotHighWater: 1, hasMore: false })
      // Only status polls select the restricted poll mode.
      expect(first.opened[0]?.mailPoll).toBeUndefined()
      expect(inbox.opened[0]?.mailPoll).toBeUndefined()
      const status = await dm(harness, b.token, ['call', 'get_agent_mail_status'])
      expect(status.opened[0]?.mailPoll).toBe(true)
      expect(payload(status)).toMatchObject({ ok: true, data: { pendingCount: 1 } })
      expect(JSON.stringify(payload(status))).not.toContain('Ready?')
    } finally {
      harness.cleanup()
    }
  })

  it('refuses a spoofed sender in stdin JSON, and a caller without a bound grant, storing nothing', async () => {
    const { harness, a, b } = await mailRepo()
    try {
      const spoofed = await dm(harness, a.token, ['call', 'send_agent_message', '-'], JSON.stringify({ to: b.id, clientMessageId: 'x', body: 'x', from: b.id }))
      expect(spoofed.exits).toEqual([1])
      expect(payload(spoofed)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
      for (const argv of [['call', 'get_agent_identity'], ['call', 'get_agent_mail_status'], ['call', 'read_agent_inbox']]) {
        const bare = await dm(harness, undefined, argv)
        expect(bare.exits).toEqual([1])
        expect(payload(bare)).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
      }
      expect(payload(await dm(harness, b.token, ['call', 'get_agent_mail_status'])).data).toMatchObject({ pendingCount: 0 })
    } finally {
      harness.cleanup()
    }
  })
})
