/**
 * The fake Skitarii's `[mcp <tool>]` turn (`__fixtures__/nativeSummon.mjs`): it runs the extension's own summon tools,
 * whose TypeScript Node alone cannot load, and the fake CLI replies with the tool's answer and logs the prompt it got.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeScratch } from '../../test/removeScratch'
import { nativeSummon } from './__fixtures__/nativeSummon.mjs'

const FAKE = resolve('src/main/agentChat/__fixtures__/fakeAgentCli.mjs')
let scratch: string
beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'dm native summon ')) })
afterEach(() => { removeScratch(scratch) })

/** An extension folder whose tool needs whole TypeScript (a parameter property) and a sibling named without `.ts`. */
function stubExtension(): string {
  const folder = join(scratch, 'extension')
  mkdirSync(folder)
  writeFileSync(join(folder, 'words.ts'), "export const verb: string = 'summoned'\n")
  writeFileSync(join(folder, 'dmClient.ts'), "export const nodeDmClientDeps = (): { who: string } => ({ who: 'stub' })\n")
  writeFileSync(join(folder, 'agentSummon.ts'), [
    "import { verb } from './words'",
    'class Tool {',
    '  constructor(readonly name: string, private readonly deps: { who: string }) {}',
    '  async execute(_id: string, args: { label: string }) {',
    "    return { content: [{ type: 'text', text: `${verb} ${args.label} for ${this.deps.who}` }], ...(args.label === 'nobody' ? { isError: true } : {}) }",
    '  }',
    '}',
    "export const summonTools = (deps: { who: string }) => [new Tool('list_agents', deps), new Tool('summon_agent', deps)]"
  ].join('\n'))
  return join(folder, 'index.ts')
}

/** Sends the fake OMP one prompt and settles with its whole output once the turn ended; its prompt log is `prompts.jsonl`. */
function ompTurn(extension: string, message: string): Promise<string> {
  const env = { ...process.env, DM_SESSION_TOKEN: undefined, DM_SKITARII_CLIENT_DESCRIPTOR: undefined, FAKE_AGENT_PERSONA: undefined, FAKE_AGENT_PROMPT_LOG: join(scratch, 'prompts.jsonl') }
  const child = spawn(process.execPath, [FAKE, '--mode', 'rpc-ui', '-e', extension], { cwd: scratch, env, stdio: ['pipe', 'pipe', 'inherit'] })
  return new Promise(done => {
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk
      if (output.includes('"type":"agent_end"')) child.stdin.end()
    })
    child.once('close', () => done(output))
    child.stdin.write(`${JSON.stringify({ type: 'get_state', id: 'state' })}\n${JSON.stringify({ type: 'prompt', id: 'turn', message })}\n`)
  })
}

describe('nativeSummon', () => {
  it('runs the named tool and says whether it succeeded, failed or does not exist', async () => {
    const extension = stubExtension()
    expect(await nativeSummon({ tool: 'summon_agent', args: { label: 'a scout' } }, extension)).toBe('summon_agent ok: summoned a scout for stub')
    expect(await nativeSummon({ tool: 'summon_agent', args: { label: 'nobody' } }, extension)).toBe('summon_agent failed: summoned nobody for stub')
    expect(await nativeSummon({ tool: 'dismiss_agent', args: {} }, extension)).toBe('dismiss_agent failed: the extension has no such summon tool')
  })
})

describe('the fake Skitarii with an [mcp] prompt', () => {
  it('replies with the tool\'s answer, and logs the prompt alone as it was sent', async () => {
    const message = '[mcp summon_agent] {"label":"a scout"}'
    expect(await ompTurn(stubExtension(), message)).toContain('summon_agent ok: summoned a scout for stub')
    const logged = readFileSync(join(scratch, 'prompts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { text: string })
    expect(logged.map(entry => entry.text)).toEqual([message])
  })

  it('loads the app\'s own extension, whose tool refuses a launch without a descriptor', async () => {
    const output = await ompTurn(resolve('resources/skitarii/extension/index.ts'), '[mcp list_agents] {}')
    expect(output).toContain('list_agents failed: list_agents refused')
  })
})
