// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { AgentAuthStatus } from '../../../shared/desktop/api'
import type { KanbanAttemptView, KanbanCardView, KanbanMessageView } from '../../../shared/domain/kanban'
import { FakeDm } from '../__mocks__/fakeDm'
import { agentView, chatRecord, folderView } from '../__mocks__/fixtures'
import { settle } from '../__mocks__/settle'
import { DESKTOP_LOCK_NOTE } from '../agentChat/useDesktopControlOwners'
import type { OrchestrationHost } from '../epic/orchestration'
import { fakeOrchestration } from '../epic/__mocks__/fakeOrchestration'
import { FakeBoard, cardSummary, cardView } from './__mocks__/fixtures'
import { KanbanBoard } from './KanbanBoard'

afterEach(cleanup)

const folder = folderView({ path: '/a', name: 'alpha' })
const SIGNED_IN: AgentAuthStatus = { state: 'signed_in', reason: 'ok' }

let dm: FakeDm
let board: FakeBoard
/** The full cards `getKanbanCard` answers, by id. */
let cards: Record<string, KanbanCardView>
/** The chats the host's links opened. */
let opened: string[]

beforeEach(() => {
  dm = new FakeDm()
  window.dm = dm
  board = new FakeBoard(dm)
  cards = {}
  opened = []
  dm.handlers.getKanbanCard = (input) => {
    const cardId = typeof input === 'object' && input !== null && 'cardId' in input ? input.cardId : null
    const card = typeof cardId === 'string' ? cards[cardId] : undefined
    if (card === undefined) throw new Error('no such card')
    return card
  }
})

function host(chats: ChatRecord[] = []): OrchestrationHost {
  return fakeOrchestration({
    agents: [agentView({ kind: 'claude' })],
    statuses: { claude: SIGNED_IN },
    chats,
    onOpenChat: (chatId) => opened.push(chatId)
  })
}

/** Puts the card on the board (as its summary) and behind `getKanbanCard` (in full). */
function seed(card: KanbanCardView): void {
  cards[card.id] = card
  const { id, key, title, lane, priority, updatedAt, playPending, openAttempt, kickBackCount, summary } = card
  const row = cardSummary({ id, key, title, lane, priority, updatedAt, playPending, openAttempt, kickBackCount, summary })
  if (lane === 'done') board.done.push(row)
  else board.open.push(row)
}

async function showBoard(chats: ChatRecord[] = []): Promise<void> {
  render(<KanbanBoard folder={folder} refreshToken={0} host={host(chats)} />)
  await settle()
}

async function openCard(key: string): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${key}`) }))
  await settle()
  return screen.getByRole('complementary', { name: new RegExp(key) })
}

function attempt(patch: Partial<KanbanAttemptView>): KanbanAttemptView {
  return {
    id: 'ka_1',
    cardId: 'kc_a',
    number: 1,
    state: 'submitted',
    machineId: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    progressNote: null,
    outputs: null,
    evidence: null,
    reviewComment: null,
    createdAt: '2026-03-01T10:00:00.000Z',
    submittedAt: null,
    decidedAt: null,
    ...patch
  }
}

function message(id: string, body: string, createdAt: string): KanbanMessageView {
  return { id, body, authorRole: 'worker', authorLabel: 'worker-a', createdAt }
}

describe('KanbanCardPanel Play and Retry', () => {
  it.each([
    ['a new Backlog card', { lane: 'backlog' }, 'Play'],
    ['an In-progress card with no attempt yet', { lane: 'in_progress', playPending: true }, 'Play'],
    ['an In-progress card whose latest attempt failed', { lane: 'in_progress', attempts: [attempt({ state: 'failed' })] }, 'Retry'],
    ['an In-progress card whose latest attempt expired', { lane: 'in_progress', attempts: [attempt({ state: 'lease_expired' })] }, 'Retry'],
    ['an In-progress card whose attempt failed after a kick-back', { lane: 'in_progress', attempts: [attempt({ state: 'rejected' }), attempt({ id: 'ka_2', number: 2, state: 'failed' })] }, 'Retry'],
    ['an In-progress card with an older failure but a later rejected attempt', { lane: 'in_progress', attempts: [attempt({ state: 'failed' }), attempt({ id: 'ka_2', number: 2, state: 'rejected' })] }, 'Play'],
    ['an In-progress card with a running attempt', { lane: 'in_progress', openAttempt: { number: 1, state: 'running' } }, null],
    ['an In-progress card with a claimed attempt', { lane: 'in_progress', openAttempt: { number: 1, state: 'claimed' } }, null],
    ['a Ready-for-review card', { lane: 'ready_for_review', openAttempt: { number: 1, state: 'submitted' }, attempts: [attempt({ state: 'failed' })] }, null]
  ] satisfies Array<[string, Partial<KanbanCardView>, 'Play' | 'Retry' | null]>)('offers the correct action on %s', async (_name, patch, action) => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', ...patch }))
    await showBoard()
    const panel = await openCard('DM-7')
    expect(within(panel).queryByRole('button', { name: 'Play' }) !== null).toBe(action === 'Play')
    expect(within(panel).queryByRole('button', { name: 'Retry' }) !== null).toBe(action === 'Retry')
  })

  it('hides Play and Retry on a Done card', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', lane: 'done', summary: { outcome: 'Shipped', commits: [], completedAt: '2026-03-02T10:00:00.000Z', approvedBy: 'Desktop' } }))
    await showBoard()
    fireEvent.click(screen.getByRole('button', { name: /Show Done/ }))
    const panel = await openCard('DM-7')
    expect(within(panel).queryByRole('button', { name: 'Play' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

describe('KanbanCardPanel Retry flow', () => {
  it.each(['failed', 'lease_expired'] as const)('retries a %s attempt through the authorized Play flow without losing history', async (state) => {
    const previous = attempt({ state, progressNote: 'Prior attempt remains visible.' })
    seed(cardView({ id: 'kc_a', key: 'DM-7', lane: 'in_progress', attempts: [previous] }))
    dm.chats.kanban = {
      play: (_folder, cardId) => Promise.resolve({ ...cards[cardId]!, playPending: true }),
      kickBack: () => Promise.reject(new Error('not here'))
    }
    await showBoard()
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Retry' }))
    await settle()
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('heading', { name: 'Play DM-7' })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: 'Start' }))
    await settle()
    expect(dm.chats.callsOf('startKanbanCard')).toEqual([[{ folder: '/a', cardId: 'kc_a', agent: 'claude', model: null }]])
    expect(cards.kc_a?.attempts).toEqual([previous])
    expect(within(panel).getByText('Prior attempt remains visible.')).toBeTruthy()
  })
})

describe('KanbanCardPanel new Play flow', () => {
  it('starts the card with the chosen agent and model, then opens the new chat', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', title: 'Fix login' }))
    dm.chats.kanban = {
      play: (_folder, cardId) => Promise.resolve({ ...cards[cardId]!, playPending: true }),
      kickBack: () => Promise.reject(new Error('not here'))
    }
    await showBoard()
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Play' }))
    await settle()
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByLabelText('Model'), { target: { value: 'sonnet' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Start' }))
    await settle()
    expect(dm.chats.callsOf('startKanbanCard')).toEqual([[{ folder: '/a', cardId: 'kc_a', agent: 'claude', model: 'sonnet' }]])
    expect(dm.chats.chats.map((chat) => [chat.id, chat.cardId, chat.title])).toEqual([['chat_new_1', 'kc_a', 'Kanban · DM-7 Fix login']])
    expect(opened).toEqual(['chat_new_1'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('KanbanCardPanel Play with additional instructions', () => {
  it('offers an empty Additional instructions field and sends what is typed, trimmed, with the start', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', title: 'Fix login' }))
    dm.chats.kanban = {
      play: (_folder, cardId) => Promise.resolve({ ...cards[cardId]!, playPending: true }),
      kickBack: () => Promise.reject(new Error('not here'))
    }
    await showBoard()
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Play' }))
    await settle()
    const dialog = within(screen.getByRole('dialog'))
    const field = dialog.getByRole('textbox', { name: 'Additional instructions' }) as HTMLTextAreaElement
    expect(field.tagName).toBe('TEXTAREA')
    expect(field.value).toBe('')
    fireEvent.change(field, { target: { value: '\nKeep the fix small.\n' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Start' }))
    await settle()
    expect(dm.chats.callsOf('startKanbanCard')).toEqual([[{ folder: '/a', cardId: 'kc_a', agent: 'claude', model: null, instructions: 'Keep the fix small.' }]])
  })

  it('sends no instructions when the field holds only whitespace', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', title: 'Fix login' }))
    dm.chats.kanban = {
      play: (_folder, cardId) => Promise.resolve({ ...cards[cardId]!, playPending: true }),
      kickBack: () => Promise.reject(new Error('not here'))
    }
    await showBoard()
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Play' }))
    await settle()
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByRole('textbox', { name: 'Additional instructions' }), { target: { value: '  \n ' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Start' }))
    await settle()
    expect(dm.chats.callsOf('startKanbanCard')).toEqual([[{ folder: '/a', cardId: 'kc_a', agent: 'claude', model: null }]])
  })

})

describe('KanbanCardPanel Play refused', () => {
  it('keeps the dialog open and says why when Play is refused', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7' }))
    dm.chats.kanban = { play: () => Promise.reject(new Error('unused')), kickBack: () => Promise.reject(new Error('unused')) }
    dm.chats.failures.startKanbanCard = { code: 'conflict', message: 'The card already has an open attempt.' }
    await showBoard()
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Play' }))
    await settle()
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Additional instructions' }), { target: { value: 'Keep it small.' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Start' }))
    await settle()
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain('The card already has an open attempt.')
    expect((within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Additional instructions' }) as HTMLTextAreaElement).value).toBe('Keep it small.')
    expect(opened).toEqual([])
  })
})

const reviewCard = (): KanbanCardView =>
  cardView({
    id: 'kc_a',
    key: 'DM-7',
    lane: 'ready_for_review',
    openAttempt: { number: 2, state: 'submitted' },
    kickBackCount: 1,
    acceptanceCriteria: [{ id: 'c1', text: 'Logs in with SSO' }, { id: 'c2', text: 'Shows an error' }],
    attempts: [
      attempt({
        id: 'ka_1',
        number: 1,
        state: 'rejected',
        reviewComment: 'The error page is missing.',
        evidence: { checks: [{ name: 'old check', status: 'failed', detail: 'stale' }], criteria: [], notes: '' }
      }),
      attempt({
        id: 'ka_2',
        number: 2,
        state: 'submitted',
        evidence: {
          checks: [{ name: 'npm test', status: 'passed', detail: '42 tests passed' }],
          criteria: [
            { criterionId: 'c1', met: true, note: 'sso.test.ts' },
            { criterionId: 'c2', met: false, note: 'not verified' }
          ],
          notes: 'Ready for a look.'
        }
      })
    ]
  })

describe('KanbanCardPanel review evidence', () => {
  it("shows the latest attempt's checks, criteria results and notes, with Approve and Kick back", async () => {
    seed(reviewCard())
    await showBoard()
    const panel = await openCard('DM-7')
    const checks = within(panel).getByRole('list', { name: 'Checks' })
    expect(checks.textContent).toContain('npm test')
    expect(checks.textContent).toContain('42 tests passed')
    expect(checks.textContent).not.toContain('old check')
    const criteria = within(panel).getByRole('list', { name: 'Criteria results' })
    expect(within(criteria).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('Logs in with SSO'),
      expect.stringContaining('Shows an error')
    ])
    expect(within(criteria).getByLabelText('met')).toBeTruthy()
    expect(within(criteria).getByLabelText('not met')).toBeTruthy()
    expect(panel.textContent).toContain('Ready for a look.')
    expect(panel.textContent).toContain('The error page is missing.')
    expect(within(panel).getByRole('button', { name: 'Approve' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: 'Kick back' })).toBeTruthy()
  })

})

describe('KanbanCardPanel review actions', () => {
  it('offers no review on a card that is not Ready for review', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', lane: 'in_progress', openAttempt: { number: 1, state: 'running' } }))
    await showBoard()
    const panel = await openCard('DM-7')
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: 'Kick back' })).toBeNull()
  })

  it('approves through approveKanbanCard and refreshes the board', async () => {
    seed(reviewCard())
    dm.handlers.approveKanbanCard = () => {
      board.open = []
      return { ...reviewCard(), lane: 'done', openAttempt: null }
    }
    await showBoard()
    const panel = await openCard('DM-7')
    const lists = dm.callsOf('listKanbanCards').length
    fireEvent.click(within(panel).getByRole('button', { name: 'Approve' }))
    await settle()
    expect(dm.callsOf('approveKanbanCard').map((call) => [call.folder, call.input])).toEqual([['/a', { cardId: 'kc_a' }]])
    expect(dm.callsOf('listKanbanCards').length).toBe(lists + 1)
    expect(screen.queryByRole('button', { name: /^DM-7/ })).toBeNull()
  })

})

const disabled = (scope: HTMLElement, name: string): boolean => (within(scope).getByRole('button', { name }) as HTMLButtonElement).disabled
const control = (phase: 'active' | 'off'): void => act(() => dm.agentChat.emit({ type: 'desktop_control', folder: '/a', chatId: 'chat_owner', phase }))

describe('KanbanCardPanel while desktop control is on (dc-lock-ui)', () => {
  it('locks Approve and Kick back with the note, and lifts them when control ends', async () => {
    seed(reviewCard())
    await showBoard()
    const panel = await openCard('DM-7')
    control('active')
    expect([disabled(panel, 'Approve'), disabled(panel, 'Kick back')]).toEqual([true, true])
    expect(within(panel).getAllByRole('note').map((note) => note.textContent)).toContain(DESKTOP_LOCK_NOTE)
    control('off')
    expect([disabled(panel, 'Approve'), disabled(panel, 'Kick back')]).toEqual([false, false])
    expect(within(panel).queryAllByRole('note').map((note) => note.textContent)).not.toContain(DESKTOP_LOCK_NOTE)
  })

  it("locks Delete… and Play's Start with the note, and lifts them when control ends", async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', title: 'Fix login' }))
    await showBoard()
    const panel = await openCard('DM-7')
    control('active')
    expect(disabled(panel, 'Delete…')).toBe(true)
    fireEvent.click(within(panel).getByRole('button', { name: 'Play' }))
    await settle()
    const dialog = screen.getByRole('dialog')
    expect(disabled(dialog, 'Start')).toBe(true)
    expect(within(dialog).getByRole('note').textContent).toBe(DESKTOP_LOCK_NOTE)
    expect(disabled(dialog, 'Cancel')).toBe(false)
    control('off')
    expect([disabled(panel, 'Delete…'), disabled(dialog, 'Start')]).toEqual([false, false])
  })
})

describe('KanbanCardPanel confirm steps while desktop control is on (dc-lock-ui)', () => {
  it("locks the confirm dialog's Delete card with the note, keeping Keep, and lifts it when control ends", async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', title: 'Fix login' }))
    await showBoard()
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete…' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete DM-7' })
    control('active')
    expect([disabled(dialog, 'Delete card'), disabled(dialog, 'Keep')]).toEqual([true, false])
    expect(within(dialog).getByRole('note').textContent).toBe(DESKTOP_LOCK_NOTE)
    control('off')
    expect(disabled(dialog, 'Delete card')).toBe(false)
    expect(within(dialog).queryByRole('note')).toBeNull()
  })

  it('locks Send kick back with a comment typed, keeping Cancel, and lifts it when control ends', async () => {
    seed(reviewCard())
    await showBoard()
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Kick back' }))
    fireEvent.change(within(panel).getByLabelText('Kick-back comment'), { target: { value: 'Handle the timeout.' } })
    control('active')
    expect([disabled(panel, 'Send kick back'), disabled(panel, 'Cancel')]).toEqual([true, false])
    control('off')
    expect(disabled(panel, 'Send kick back')).toBe(false)
  })
})

describe('KanbanCardPanel kick back', () => {
  it('cancels a kick-back without sending the draft comment', async () => {
    seed(reviewCard())
    await showBoard()
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Kick back' }))
    fireEvent.change(within(panel).getByLabelText('Kick-back comment'), { target: { value: 'Draft' } })
    fireEvent.click(within(panel).getByRole('button', { name: 'Cancel' }))
    expect(within(panel).queryByLabelText('Kick-back comment')).toBeNull()
    expect(within(panel).getByRole('button', { name: 'Approve' })).toBeTruthy()
    expect(dm.chats.callsOf('kickBackKanbanCard')).toEqual([])
  })

  it('keeps Kick back disabled until a comment is entered, then sends it through kickBackKanbanCard', async () => {
    seed(reviewCard())
    const kicked: string[] = []
    dm.chats.kanban = {
      play: () => Promise.reject(new Error('unused')),
      kickBack: (_folder, cardId, comment) => {
        kicked.push(comment)
        return Promise.resolve({ ...cards[cardId]!, lane: 'in_progress', openAttempt: null, playPending: true })
      }
    }
    await showBoard()
    const panel = await openCard('DM-7')
    const lists = dm.callsOf('listKanbanCards').length
    fireEvent.click(within(panel).getByRole('button', { name: 'Kick back' }))
    const send = within(panel).getByRole('button', { name: 'Send kick back' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    fireEvent.change(within(panel).getByLabelText('Kick-back comment'), { target: { value: '   ' } })
    expect(send.disabled).toBe(true)
    fireEvent.click(send)
    await settle()
    expect(dm.chats.callsOf('kickBackKanbanCard')).toEqual([])
    fireEvent.change(within(panel).getByLabelText('Kick-back comment'), { target: { value: ' Handle the timeout. ' } })
    expect(send.disabled).toBe(false)
    fireEvent.click(send)
    await settle()
    expect(dm.chats.callsOf('kickBackKanbanCard')).toEqual([[{ folder: '/a', cardId: 'kc_a', comment: 'Handle the timeout.' }]])
    expect(kicked).toEqual(['Handle the timeout.'])
    expect(dm.callsOf('listKanbanCards').length).toBe(lists + 1)
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull()
  })
})

describe('KanbanCardPanel loading', () => {
  it('reads the full card only when it is opened; the list request carries no body', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', body: 'Use the **SSO** flow.', acceptanceCriteria: [{ id: 'c1', text: 'Logs in' }], expectedArtifacts: ['src/sso.ts'] }))
    seed(cardView({ id: 'kc_b', key: 'DM-8', body: 'Other body' }))
    await showBoard()
    expect(dm.callsOf('listKanbanCards').map((call) => call.input)).toEqual([{ doneLimit: 20 }])
    expect(dm.callsOf('getKanbanCard')).toEqual([])
    expect(document.body.textContent).not.toContain('SSO')
    const panel = await openCard('DM-7')
    expect(dm.callsOf('getKanbanCard').map((call) => [call.folder, call.input])).toEqual([['/a', { cardId: 'kc_a' }]])
    expect(within(panel).getByText('SSO')).toBeTruthy()
    expect(within(panel).getByRole('checkbox', { name: 'Logs in' })).toBeTruthy()
    expect(panel.textContent).toContain('src/sso.ts')
    expect(panel.textContent).toContain('Backlog')
  })

})

describe('KanbanCardPanel attachments', () => {
  it("shows the card's reference images, addressed by the folder key, and its references list", async () => {
    seed(
      cardView({
        id: 'kc_a',
        key: 'DM-7',
        references: [{ kind: 'url', label: 'Design doc', location: 'https://example.test/design', hash: null, remoteOnly: true }],
        attachments: [
          { id: 'im_00000000000000000000000001', sha256: 'a'.repeat(64), mime: 'image/png', bytes: 1024, width: 800, height: 600, label: 'login mockup', purpose: 'reference' }
        ]
      })
    )
    seed(cardView({ id: 'kc_b', key: 'DM-8' }))
    await showBoard()
    const panel = await openCard('DM-7')
    const image = within(panel).getByRole('img', { name: 'login mockup' }) as HTMLImageElement
    expect(image.getAttribute('src')).toBe(`dm-attachment://${folder.attachmentKey}/im_00000000000000000000000001`)
    expect(within(panel).getByRole('region', { name: 'References' }).textContent).toContain('https://example.test/design')
    expect(within(within(panel).getByRole('region', { name: 'References' })).getByRole('link', { name: /Design doc/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^DM-8/ }))
    await settle()
    const plain = screen.getByRole('complementary', { name: /DM-8/ })
    expect(within(plain).queryByRole('img')).toBeNull()
    expect(within(plain).queryByRole('region', { name: 'References' })).toBeNull()
  })

})

describe('KanbanCardPanel Conversation', () => {
  it('lists card messages oldest first and sends to the exact card target', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7' }))
    dm.handlers.listKanbanMessages = () => [
      message('cm_new', 'Newest card message', '2026-03-02T10:00:00.000Z'),
      message('cm_old', 'Oldest card message', '2026-03-01T10:00:00.000Z')
    ]
    dm.chats.chats = [chatRecord({ id: 'chat_card', folder: '/a', cardId: 'kc_a' })]
    await showBoard()
    const panel = await openCard('DM-7')
    const conversation = within(panel).getByRole('region', { name: 'Conversation' })
    const items = within(await within(conversation).findByRole('list', { name: 'Conversation' })).getAllByRole('listitem')
    expect(items.map((item) => item.textContent?.includes('Oldest card message'))).toEqual([true, false])
    fireEvent.change(within(conversation).getByRole('textbox', { name: 'Message' }), { target: { value: 'Please continue' } })
    fireEvent.click(within(conversation).getByRole('button', { name: 'Send' }))
    await settle()
    expect(dm.chats.calls.find((call) => call.method === 'sendConversationMessage')?.args).toEqual([
      { folder: '/a', target: { cardId: 'kc_a' }, body: 'Please continue' }
    ])
    expect(dm.callsOf('listKanbanMessages').map((call) => [call.folder, call.input])).toEqual([
      ['/a', { cardId: 'kc_a' }],
      ['/a', { cardId: 'kc_a' }]
    ])
  })
})

describe('KanbanCardPanel Conversation refresh and access', () => {

  it('reloads card messages when the board refresh token changes', async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7' }))
    dm.handlers.listKanbanMessages = () => []
    const view = render(<KanbanBoard folder={folder} refreshToken={0} host={host()} />)
    await settle()
    await openCard('DM-7')
    expect(dm.callsOf('listKanbanMessages')).toHaveLength(1)
    view.rerender(<KanbanBoard folder={folder} refreshToken={1} host={host()} />)
    await settle()
    expect(dm.callsOf('listKanbanMessages')).toHaveLength(2)
  })

  it('makes a Done card conversation read-only', async () => {
    seed(
      cardView({
        id: 'kc_a',
        key: 'DM-7',
        lane: 'done',
        summary: { outcome: 'Shipped', commits: [], completedAt: '2026-03-02T10:00:00.000Z', approvedBy: 'Desktop' }
      })
    )
    dm.handlers.listKanbanMessages = () => []
    await showBoard()
    fireEvent.click(screen.getByRole('button', { name: /Show Done/ }))
    const panel = await openCard('DM-7')
    const conversation = within(panel).getByRole('region', { name: 'Conversation' })
    expect(within(conversation).getByText('This conversation is read-only.')).toBeTruthy()
    expect(within(conversation).queryByRole('textbox', { name: 'Message' })).toBeNull()
    expect(within(conversation).queryByRole('button', { name: 'Send' })).toBeNull()
  })
})

describe('KanbanCardPanel Done card', () => {
  it('shows a Done card compactly, summary first, with its details below', async () => {
    seed(
      cardView({
        id: 'kc_a',
        key: 'DM-7',
        lane: 'done',
        body: 'The full body.',
        summary: { outcome: 'SSO shipped', commits: ['abcdef1234567'], completedAt: '2026-03-02T10:00:00.000Z', approvedBy: 'Desktop' }
      })
    )
    await showBoard()
    fireEvent.click(screen.getByRole('button', { name: /Show Done/ }))
    const panel = await openCard('DM-7')
    const text = panel.textContent ?? ''
    expect(text).toContain('SSO shipped')
    expect(text).toContain('abcdef1')
    expect(text.indexOf('SSO shipped')).toBeLessThan(text.indexOf('The full body.'))
  })

  it("links to the card's newest chat, the one the last Play started, whatever was active since", async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', lane: 'in_progress', openAttempt: { number: 1, state: 'running' } }))
    const chats = [
      chatRecord({ id: 'chat_old', folder: '/a', cardId: 'kc_a', createdAt: '2026-03-01T10:00:00.000Z', updatedAt: '2026-03-04T10:00:00.000Z' }),
      chatRecord({ id: 'chat_new', folder: '/a', cardId: 'kc_a', createdAt: '2026-03-02T10:00:00.000Z', updatedAt: '2026-03-02T10:00:00.000Z' }),
      chatRecord({ id: 'chat_other', folder: '/a', createdAt: '2026-03-03T10:00:00.000Z', updatedAt: '2026-03-03T10:00:00.000Z' })
    ]
    await showBoard(chats)
    const panel = await openCard('DM-7')
    fireEvent.click(within(panel).getByRole('button', { name: 'Open chat' }))
    expect(opened).toEqual(['chat_new'])
  })
})

describe('KanbanCardPanel Techmarine chat', () => {
  it("names a tooling repair card's chat the Techmarine, with its icon and role chip, and no other card's chat", async () => {
    seed(cardView({ id: 'kc_a', key: 'DM-7', title: 'Techmarine repair: get_ticket', lane: 'in_progress', openAttempt: { number: 1, state: 'running' } }))
    seed(cardView({ id: 'kc_b', key: 'DM-8', lane: 'in_progress', openAttempt: { number: 1, state: 'running' } }))
    await showBoard([
      chatRecord({ id: 'chat_repair', folder: '/a', cardId: 'kc_a', role: 'orchestrator', title: 'Techmarine: get_ticket', repairIncidentId: 'ti_1' }),
      chatRecord({ id: 'chat_card', folder: '/a', cardId: 'kc_b', role: 'orchestrator', title: 'Card chat' })
    ])
    const panel = await openCard('DM-7')
    const button = within(panel).getByRole('button', { name: 'Open Techmarine chat' })
    const chip = button.querySelector<HTMLElement>('.kanban-role-chip')!
    expect([chip.textContent, chip.dataset.role]).toEqual(['Techmarine', 'Techmarine'])
    expect(button.querySelector('svg.role-art')?.getAttribute('aria-hidden')).toBe('true')
    fireEvent.click(button)
    expect(opened).toEqual(['chat_repair'])
    cleanup()
    await showBoard([chatRecord({ id: 'chat_card', folder: '/a', cardId: 'kc_b', role: 'orchestrator', title: 'Card chat' })])
    const other = await openCard('DM-8')
    expect(within(other).getByRole('button', { name: 'Open chat' }).querySelector('svg, .kanban-role-chip')).toBeNull()
  })
})

it('keeps an expired attempt’s renewal warning with its own attempt when another agent starts', async () => {
  const renewalWarning = { count: 1, lastFailureAt: '2026-03-01T10:45:00.000Z', lastRenewedAt: null }
  seed(cardView({ id: 'kc_a', key: 'DM-7', lane: 'in_progress', attempts: [
    attempt({ state: 'lease_expired', renewalWarning }), attempt({ id: 'ka_2', number: 2, state: 'running' })
  ] }))
  await showBoard()
  const panel = await openCard('DM-7')
  const warning = within(panel).getByRole('status', { name: 'Lease renewal warning' })
  expect(warning.closest('li')?.getAttribute('aria-label')).toBe('Attempt #1')
  expect(warning.textContent).toContain('1 automatic lease renewal failed')
  expect(warning.querySelector('time')?.dateTime).toBe(renewalWarning.lastFailureAt)
  expect(warning.textContent).not.toContain('Last renewal')
  expect(warning.closest('li')?.textContent).not.toContain('needs reconciliation')
})
