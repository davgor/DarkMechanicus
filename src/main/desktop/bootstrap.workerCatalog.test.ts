import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { hostCatalog } from '../../core/schemas'
import type { StartOrchestratorResult } from '../../shared/agents/chatApi'
import type { CommandResult } from '../../shared/desktop/api'
import { fakeAgentFixture } from '../agentChat/__mocks__/agentChatRig'
import { fakeAgentShim } from '../agentChat/__mocks__/fakeAgentShim'
import { ompWorkerCatalogPath } from '../terminals/ompSession'
import { bridgeFixture, cleanup, data, desktop, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import { installOfflineOmpGui } from './__mocks__/offlineOmpGui'
import type { ProcessRunner } from './agentProbe'
import type * as AgentProcessModule from '../agentChat/agentProcess'
import type * as AgentProbeNodeModule from './agentProbeNode'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'

const MODEL = 'anthropic/claude-opus-5-5'
const AGY_SIGNED_IN = 'gemini-4-neon\tGemini 4 Neon\n'
const AGY_SIGNED_OUT = 'Authentication required: sign in first.\n'

/** OMP lists its recorded models and is signed in; `agy models` answers `agyAnswer`. No process runs and no provider is reached. */
function offlineHosts(agyAnswer: string): void {
  const probe: ProcessRunner = async (launch) => {
    if (launch.file !== process.execPath) return { kind: 'exited', exitCode: agyAnswer === AGY_SIGNED_IN ? 0 : 1, output: agyAnswer }
    const [action] = launch.args
    if (action === 'usage') return { kind: 'exited', exitCode: 0, output: JSON.stringify({ reports: [], accountsWithoutUsage: [{ provider: 'anthropic' }], disabledCredentials: [], capacity: {} }) }
    if (action === 'models') return { kind: 'exited', exitCode: 0, output: readFileSync(new URL('../agentChat/__fixtures__/omp/models.json', import.meta.url), 'utf8') }
    throw new Error('Unexpected OMP probe')
  }
  vi.doMock('./agentProbeNode', async (original) => ({ ...await original<typeof AgentProbeNodeModule>(), runProcess: probe }))
  const { host, restore } = installOfflineOmpGui()
  desktop.keepAwake.mockReturnValue(41)
  // OMP's GUI process is the offline host; the catalog session is the fake agy of the chat tests, started without the Windows job supervisor.
  vi.doMock('../agentChat/agentProcess', async (original) => {
    const real = await original<typeof AgentProcessModule>()
    return { ...real, startAgentProcess: (spec: Parameters<typeof real.startAgentProcess>[0]) => spec.args.includes('acp') ? real.startAgentProcess(spec, undefined, false) : host.start(spec) }
  })
  cleanup(() => { vi.doUnmock('./agentProbeNode'); vi.doUnmock('../agentChat/agentProcess'); restore() })
}

function connect(f: BridgeFixture, withAntigravity = true): void {
  const db = openAppDatabase(f.userData)
  const executablePath = fakeAgentShim(join(f.root, 'fake-agy'), fakeAgentFixture, process.platform, 'antigravity')
  try {
    const registry = createAgentRegistry({ db })
    registry.upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' })
    if (withAntigravity) registry.upsert({ kind: 'antigravity', executablePath, version: null, connectedVia: 'found' })
  } finally { db.close() }
}

/** Starts a run with an OMP Magos and answers the models its worker catalog file lists, plus the kickoff's catalog note. */
async function magosCatalogIds(f: BridgeFixture): Promise<string[]> {
  const { path } = await track(f, 'catalog-project')
  await f.command(path, 'initializeRepository', { name: 'Catalog project' })
  const { id: epicId } = await f.command<{ id: string }>(path, 'createEpic', { title: 'Ship the icons' })
  const draft = await f.command<{ draftRevision: number }>(path, 'updatePlanDraft', {
    epicId, ops: [{ op: 'add_ticket', ref: 'icons', sprint: '1', ticket: { title: 'Draw the icons' } }]
  })
  await f.command(path, 'savePlan', { epicId, expectedDraftRevision: draft.draftRevision })
  const started = await data(f.invoke<CommandResult<StartOrchestratorResult>>('chats:startOrchestrator', { folder: path, epicId, agent: 'omp' }))
  if (started.chat === null) throw new Error(`No orchestrator chat: ${String(started.problem)}`)
  const text = readFileSync(ompWorkerCatalogPath(f.userData, started.chat.id), 'utf8')
  return hostCatalog.parse(JSON.parse(text)).models.map((model) => model.id)
}

it('lists a connected, signed-in Antigravity\'s models as agy/<id> beside OMP\'s in a Skitarii Magos\'s catalog file', async () => {
  offlineHosts(AGY_SIGNED_IN)
  const f = await bridgeFixture({ seed: () => undefined })
  connect(f)

  const ids = await magosCatalogIds(f)

  expect(ids).toContain(MODEL)
  expect(ids).toContain('agy/gemini-pro-orchestrator')
  expect(ids.filter((id) => id.startsWith('agy/')).length).toBeGreaterThan(1)
  expect(ids.indexOf(MODEL)).toBeLessThan(ids.findIndex((id) => id.startsWith('agy/')))
})

it('leaves the catalog file at OMP\'s models while Antigravity is signed out', async () => {
  offlineHosts(AGY_SIGNED_OUT)
  const f = await bridgeFixture({ seed: () => undefined })
  connect(f)

  const ids = await magosCatalogIds(f)

  expect(ids).toContain(MODEL)
  expect(ids.filter((id) => id.startsWith('agy/'))).toEqual([])
})

it('leaves the catalog file at OMP\'s models while no Antigravity is connected', async () => {
  offlineHosts(AGY_SIGNED_IN)
  const f = await bridgeFixture({ seed: () => undefined })
  connect(f, false)

  const ids = await magosCatalogIds(f)

  expect(ids).toContain(MODEL)
  expect(ids.filter((id) => id.startsWith('agy/'))).toEqual([])
})
