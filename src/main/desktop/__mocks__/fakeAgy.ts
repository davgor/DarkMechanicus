/**
 * A fake `agy` for the `mcp` commands: keeps the global MCP configuration in memory (never the person's file), answers
 * `mcp list`, `mcp add` and `mcp remove` as the real CLI's help describes them, and writes down every launch it is given.
 * Not shipped.
 */
import type { ProbeLaunch, ProcessOutcome, ProcessRunner } from '../agentProbe'

export interface FakeAgy {
  run: ProcessRunner
  /** Every launch, as the argv after the program. */
  calls: string[][]
  /** Every launch exactly as handed to the runner. */
  launches: ProbeLaunch[]
  /** The configured servers by name: command and arguments. */
  servers: Map<string, string[]>
  /** The next command that fails, once: its exit code and output. */
  failNext: { exitCode: number; output: string } | null
}

const exited = (exitCode: number, output: string): ProcessOutcome => ({ kind: 'exited', exitCode, output })

function list(servers: FakeAgy['servers']): ProcessOutcome {
  const lines = [...servers].map(([name, command]) => `${name}  ${command.join(' ')}`)
  return exited(0, lines.length === 0 ? 'No MCP servers configured.\n' : `${lines.join('\n')}\n`)
}

/** Flags come before the name: `-e K=V` pairs, then `<name>`, then `--`, then the command and its arguments. */
function add(servers: FakeAgy['servers'], args: readonly string[]): ProcessOutcome {
  let index = 0
  while (args[index] === '-e') index += 2
  const name = args[index]!
  servers.set(name, args.slice(args.indexOf('--') + 1))
  return exited(0, `Added ${name}\n`)
}

function remove(servers: FakeAgy['servers'], name: string): ProcessOutcome {
  const removed = servers.delete(name)
  return exited(removed ? 0 : 1, removed ? 'Removed\n' : 'No such server\n')
}

function answer(agy: FakeAgy, args: readonly string[]): ProcessOutcome {
  const [group, verb, ...rest] = args
  if (group !== 'mcp') return exited(1, `unknown command ${group ?? ''}`)
  if (verb === 'list') return list(agy.servers)
  if (verb === 'add') return add(agy.servers, rest)
  if (verb === 'remove') return remove(agy.servers, rest[0] ?? '')
  return exited(1, `unknown mcp command ${verb ?? ''}`)
}

export function fakeAgy(): FakeAgy {
  const agy: FakeAgy = {
    calls: [],
    launches: [],
    servers: new Map(),
    failNext: null,
    run: async (launch): Promise<ProcessOutcome> => {
      agy.launches.push(launch)
      agy.calls.push([...launch.args])
      const failed = agy.failNext
      agy.failNext = null
      return failed === null ? answer(agy, launch.args) : exited(failed.exitCode, failed.output)
    }
  }
  return agy
}
