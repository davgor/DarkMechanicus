import { createRoot } from 'react-dom/client'
import '../../src/renderer/src/jitlessZod'
import '../../src/renderer/src/styles.css'
import { App } from '../../src/renderer/src/App'
import { browserScheduler } from '../../src/renderer/src/app/scheduler'
import { FakeAutoUpdate } from '../../src/renderer/src/__mocks__/fakeAutoUpdate'
import { FakeDm } from '../../src/renderer/src/__mocks__/fakeDm'
import { FakeGit } from '../../src/renderer/src/__mocks__/fakeGit'
import { FakeGithub } from '../../src/renderer/src/__mocks__/fakeGithub'
import { FakeTerminalKit } from '../../src/renderer/src/__mocks__/fakeTerminalKit'
import { agentView, chatRecord, epicSummary, folderView, storageStatus } from '../../src/renderer/src/__mocks__/fixtures'
import type { EpicCleanupPrompt } from '../../src/shared/agents/chatApi'

/**
 * DM-1187: the real App over the renderer fakes, with invented fixtures, for screenshots of the epic chat cleanup prompt.
 * `?state=` picks the state: `prompt` (the populated modal), `confirm-delete`, `delete-error` (one chat failed),
 * `sidebar-before` (no prompt; the epic's chats in the Agents sidebar) and `sidebar-after-archive` (Archive pressed).
 * Each is reached with real DOM clicks, then `#root` gets `data-ready`.
 */
const state = new URLSearchParams(window.location.search).get('state') ?? 'prompt'
const FOLDER = '/work/storefront'
const EPIC = 'ep_0000000000000000000000000a'
const AT = '2026-12-04T09:00:00.000Z'

const chats = [
  chatRecord({ id: 'planner', folder: FOLDER, role: 'planner', title: 'Planner · Checkout redesign', epicId: EPIC, updatedAt: '2026-12-04T08:00:00.000Z' }),
  chatRecord({ id: 'magos', folder: FOLDER, role: 'orchestrator', title: 'Run 1 · Checkout redesign', runId: 'rn_0000000000000000000000000a', updatedAt: '2026-12-04T08:30:00.000Z' }),
  chatRecord({ id: 'board', folder: FOLDER, role: 'orchestrator', title: 'Board conversation · Checkout redesign', conversation: { epicId: EPIC }, updatedAt: '2026-12-04T07:00:00.000Z' }),
  chatRecord({ id: 'transfer', folder: FOLDER, role: 'orchestrator', title: 'Transfer to Linear · Checkout redesign', transferEpicId: EPIC, updatedAt: '2026-12-04T06:00:00.000Z' }),
  chatRecord({ id: 'card', folder: FOLDER, role: 'orchestrator', title: 'Kanban · Fix footer links', cardId: 'kc_0000000000000000000000000a', updatedAt: '2026-12-03T06:00:00.000Z' })
]
const PROMPT: EpicCleanupPrompt = {
  folder: FOLDER, epicId: EPIC, epicTitle: 'Checkout redesign',
  chats: chats.filter(chat => chat.id !== 'card').map(chat => ({ id: chat.id, title: chat.title, role: chat.role }))
}

function install(): void {
  window.localStorage.clear()
  window.localStorage.setItem('dm.selection', JSON.stringify({ folderPath: FOLDER, epicId: null }))
  window.localStorage.setItem('footer-collapsed', 'true')
  const dm = new FakeDm()
  dm.folders = [folderView({ path: FOLDER, name: 'storefront', displayPath: '~/work/storefront' })]
  dm.agents = [agentView({ kind: 'claude' })]
  dm.responses.listEpics = [epicSummary({ id: EPIC, title: 'Checkout redesign', status: 'completed', completedAt: AT })]
  dm.chats.chats = chats
  dm.handlers.getStorageStatus = (_input, folder) => storageStatus({ repoRoot: folder })
  if (state !== 'sidebar-before') dm.chats.cleanups = [PROMPT]
  if (state === 'delete-error') dm.chats.cleanupFailures = { magos: 'The chat’s terminal could not be stopped: the process did not exit within 10 seconds.' }
  window.dm = dm
  const git = new FakeGit()
  const read = git.getState.bind(git)
  git.getState = async (folder) => {
    const result = await read(folder)
    return result.ok ? result : { ok: true, data: { kind: 'repository', status: { root: folder, branch: { name: 'main', headOid: 'a'.repeat(40), upstream: null, ahead: 0, behind: 0 }, files: [], inProgress: null, lastFetchedAt: null, remote: null } } }
  }
  window.git = git
  window.github = new FakeGithub()
  window.autoUpdate = new FakeAutoUpdate()
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function until<T>(find: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const found = find()
    if (found !== null && found !== undefined) return found
    await sleep(50)
  }
  throw new Error(`state ${state}: element never appeared`)
}

const button = (name: string) => () => [...document.querySelectorAll<HTMLButtonElement>('.dialog button')].find(b => b.textContent?.trim() === name)

async function drive(): Promise<void> {
  await until(() => document.querySelector('.app-shell'))
  if (state === 'sidebar-before') await until(() => [...document.querySelectorAll('aside *')].find(n => n.textContent === 'Planner · Checkout redesign'))
  else await until(() => document.querySelector('.epic-cleanup-chats'))
  if (state === 'confirm-delete' || state === 'delete-error') (await until(button('Delete…'))).click()
  if (state === 'delete-error') {
    (await until(button('Delete chats'))).click()
    await until(() => document.querySelector('.epic-cleanup-chat-error'))
  }
  if (state === 'sidebar-after-archive') {
    (await until(button('Archive'))).click()
    await until(() => (document.querySelector('.dialog') === null ? true : null))
    await until(() => ([...document.querySelectorAll('aside *')].some(n => n.textContent === 'Planner · Checkout redesign') ? null : true))
  }
  if (state.startsWith('sidebar')) (await until(() => document.querySelector('.folder .chat-list'))).scrollIntoView({ block: 'center' })
  await document.fonts.ready
  await sleep(400)
  document.getElementById('root')?.setAttribute('data-ready', state)
}

install()
createRoot(document.getElementById('root')!).render(<App scheduler={browserScheduler} terminalKit={new FakeTerminalKit()} />)
const fail = (message: string): void => {
  console.error(message)
  document.getElementById('root')?.setAttribute('data-ready', 'failed')
}
window.addEventListener('error', event => fail(String(event.message)))
window.addEventListener('unhandledrejection', event => fail(String(event.reason)))
void drive().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
