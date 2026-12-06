import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import type { CommandResult } from '../../shared/desktop/api'
import { AGENT_CHAT_CHANNELS, type AgentChatSnapshot } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { StartArtisResult } from '../../shared/agents/chatApi'
import { put } from '../../test/gitScratch'
import { fakeAgentShim } from '../agentChat/__mocks__/fakeAgentShim'
import { writeArtisMcpSetup } from '../terminals/artisMcpSetup'
import type { ArtisMcpSecretRef } from '../terminals/ompMcpServers'
import { bridgeFixture, data, desktop, track } from './__mocks__/desktopBridgeFixture'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

it('opens Artis Studio with the bundled brief and the folder’s secret-backed tool, without putting credentials in the kickoff or argv', async () => {
  const f = await bridgeFixture({ seed: userData => {
    const fixture = fileURLToPath(new URL('../agentChat/__fixtures__/fakeAgentCli.mjs', import.meta.url))
    const db = openAppDatabase(userData)
    try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath: fakeAgentShim(join(userData, 'offline-agent'), fixture), version: null, connectedVia: 'found' }) }
    finally { db.close() }
  } })
  const brief = 'Create an enamel pin.', guide = 'Bundled brief workflow for this install.'
  const schema = '{"title":"Enamel pin design"}'
  put(f.appPath, 'resources/skitarii/extension/skills/artis-brief/SKILL.md', guide)
  put(f.appPath, 'resources/skitarii/extension/skills/artis-brief/brief.schema.json', schema)
  const folder = (await track(f, 'studio')).path
  await f.command(folder, 'initializeRepository', { name: 'Studio' })
  const secret = 'fixture-studio-bearer'
  desktop.encryption.mockReturnValue(true)
  desktop.keepAwake.mockReturnValue(1)
  put(f.userData, 'artis/mcp-secrets.json', JSON.stringify({ version: 1, secrets: { paint: Buffer.from(secret).toString('base64') } }))
  const url = 'https://paint.example.test/mcp'
  await writeArtisMcpSetup(f.userData, folder, { paint: { transport: 'http', url, headers: { Authorization: { secretRef: 'paint' as ArtisMcpSecretRef } } } })
  const log = join(f.root, 'launches.jsonl')
  vi.stubEnv('FAKE_AGENT_LOG', log)
  const result = await data(f.invoke<CommandResult<StartArtisResult>>('chats:startArtis', { agent: 'omp', folder, brief }))
  const failure = desktop.send.mock.calls.find(([, event]) => event?.type === 'status' && event.status === 'failed')
  expect(result, failure?.[1].detail).toMatchObject({ problem: null, chat: { role: 'artist', surface: 'gui', allowSave: false } })
  const snapshot = await data(f.invoke<CommandResult<AgentChatSnapshot>>(AGENT_CHAT_CHANNELS.snapshot, { folder, chatId: result.chat!.id }))
  const prompts = snapshot.items.flatMap(item => item.kind === 'user_message' ? [item.text] : [])
  expect(prompts).toHaveLength(1)
  for (const content of [guide, schema, brief]) expect(prompts[0]).toContain(content)
  expect(prompts[0]).not.toContain(secret)
  desktop.encryption.mockReturnValue(false)
  const worker = await data(f.invoke<CommandResult<ChatRecord>>('chats:create', { agent: 'omp', folder, role: 'worker' }))
  expect(await data(f.invoke<CommandResult<AgentChatSnapshot>>(AGENT_CHAT_CHANNELS.start, { folder, chatId: worker.id }))).toMatchObject({ status: 'idle' })
  const launches = readFileSync(log, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as { mode: string; argv: string[] })
  const argv = launches.filter(row => row.mode === 'omp').map(row => row.argv)
  const extensions = argv.map(args => args.flatMap((arg, index) => arg === '-e' ? [args[index + 1]!] : []))
  const packages = extensions[0]!
  expect(extensions.slice(1)).toEqual([[packages[0]]])
  expect(packages).toHaveLength(2)
  expect(JSON.parse(readFileSync(join(packages[1]!, '.mcp.json'), 'utf8'))).toEqual({ mcpServers: { paint: { type: 'http', url, headers: { Authorization: secret } } } })
  expect(argv.flat().join(' ')).not.toContain(secret)
})
