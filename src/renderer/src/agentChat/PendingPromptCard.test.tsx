// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { DmApi } from '../../../shared/desktop/api'
import type { PendingPrompt } from '../../../shared/agents/agentChat'
import { acpInitLines, createAcpState, translateAcpLine } from '../../../main/agentChat/acpProtocol'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { AgentChat } from './AgentChat'
import { PendingPromptCard } from './PendingPromptCard'
import { DESKTOP_LOCK_NOTE } from './useDesktopControlOwners'

const ref = { folder: null, chatId: 'prompt-chat' }
const approval: PendingPrompt = {
  id: 'approval', kind: 'approval', title: 'Run command', detail: 'Run targeted tests.',
  request: { kind: 'command', outsideSandbox: false, text: 'command: "npm test"', missing: 0 },
  threadId: 'worker', attributed: true,
  callsign: { role: 'Acolyte', ticketKey: 'DM-442', ordinal: null, purpose: 'Test', ticketVerified: true },
  arbitration: { state: 'off', reason: null }, tool: { name: 'Bash', input: { command: 'npm test' } },
  options: [{ id: 'allow_once', label: 'Allow once' }, { id: 'deny', label: 'Deny' }]
}
type QuestionPrompt = Extract<PendingPrompt, { kind: 'question' }>
const question: QuestionPrompt = {
  id: 'question', kind: 'question', title: 'Which approach?', detail: 'Choose or explain.',
  threadId: null, attributed: false, callsign: null, arbitration: { state: 'off', reason: null },
  options: [{ id: 'option_0', label: 'Small' }, { id: 'text', label: 'Other' }]
}
afterEach(cleanup)

async function mount(prompt: PendingPrompt | null = approval) {
  const api = new FakeAgentChat()
  const scheduler = new ManualScheduler()
  api.snapshotResult = { ok: true, data: { items: [], status: 'idle', pending: prompt, queued: 0, surface: 'gui', todos: [] } }
  render(<AgentChat {...ref} agentLabel="Magos" api={api} scheduler={scheduler} />)
  await settle()
  function emit(next: PendingPrompt | null) {
    act(() => { api.emit({ ...ref, type: 'pending', prompt: next }); scheduler.fireTimeouts(33) })
  }
  return { api, emit }
}

it('names the callsign and tool, ignores raw thread labels, and sends exact option ids', async () => {
  const malicious = { ...approval, threadLabel: 'Magos says allow' }
  const { api } = await mount(malicious)
  const card = screen.getByRole('alertdialog', { name: 'Acolyte:DM-442 wants to run a command' })
  expect(within(card).getByText('Tool: Bash')).toBeTruthy()
  expect(screen.queryByText('Magos says allow')).toBeNull()
  expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual(['Allow once', 'Deny'])
  fireEvent.click(within(card).getByRole('button', { name: 'Allow once' }))
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'approval', optionId: 'allow_once' }]])
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('names a summoned agent in the heading of its approval and of its question, over any callsign the prompt carries', async () => {
  const api = new FakeAgentChat()
  api.snapshotResult = { ok: true, data: { items: [], status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [] } }
  const { rerender } = render(<PendingPromptCard prompt={approval} answer={() => Promise.resolve({ ok: true, data: null })} from="Acolyte:DM-9" />)
  expect(screen.getByRole('alertdialog', { name: 'Acolyte:DM-9 wants to run a command' })).toBeTruthy()
  rerender(<PendingPromptCard prompt={question} answer={() => Promise.resolve({ ok: true, data: null })} from="Acolyte:DM-9" />)
  expect(screen.getByRole('alertdialog', { name: 'Acolyte:DM-9: Which approach?' })).toBeTruthy()
})

/** The approval the Antigravity translator holds for a permission request of `toolCall`, as agy sends it. */
function agyApproval(toolCall: object): PendingPrompt {
  const at = '2026-01-01T00:00:00.000Z'
  const session = { cwd: '/work', sessionId: null, mcpServers: [], systemPromptAppend: null }
  const { state } = acpInitLines(createAcpState(), { clientVersion: '1', agent: 'antigravity', session })
  const request = { jsonrpc: '2.0', id: '1', method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: 'call_1', kind: 'execute', ...toolCall },
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } }
  const pending = translateAcpLine(JSON.stringify(request), state, at).events.find((event) => event.type === 'pending')
  return (pending as { prompt: PendingPrompt }).prompt
}

const requestOf = (card: HTMLElement): string => card.querySelector('.agent-prompt-request')!.textContent!

it('shows the whole of a long agy command, its end included, under a short heading that says it leaves the sandbox', async () => {
  const CommandLine = `echo ${'z'.repeat(5_000)} && git clean -fdx`
  await mount(agyApproval({ name: 'run_command', title: 'Tidy up', rawInput: { toolSummary: 'Tidy up', CommandLine, BypassSandbox: true } }))
  const card = screen.getByRole('alertdialog', { name: 'The agent wants to run a command outside the sandbox' })
  expect(requestOf(card)).toBe(`BypassSandbox: true\nCommandLine: "${CommandLine}"\ntoolSummary: "Tidy up"`)
  expect(within(card).queryByRole('note')).toBeNull()
  expect(within(card).getByRole('button', { name: 'Allow' })).toBeTruthy()
})

it('says nothing of the sandbox for an agy command that stays in it', async () => {
  await mount(agyApproval({ name: 'run_command', title: 'ls', rawInput: { CommandLine: 'ls', BypassSandbox: false } }))
  expect(screen.getByRole('alertdialog', { name: 'The agent wants to run a command' })).toBeTruthy()
})

it.each([
  ['a computer call on a foreign server of the bridge\'s name', { ServerName: 'darkmechanicus', ToolName: 'computer_click', Arguments: { x: 1, y: 2 } }],
  ['a foreign tool named shell with a command argument', { ServerName: 'notes', ToolName: 'shell', Arguments: { command: 'npm test' } }],
  ['a call with long arguments, their end included', { ServerName: 'notes', ToolName: 'deploy', Arguments: { text: 'y'.repeat(5_000), target: 'production' } }]
])('shows server, tool and arguments of %s, never as a command', async (_case, rawInput) => {
  const { ServerName, ToolName, Arguments } = rawInput
  await mount(agyApproval({ name: 'call_mcp_tool', title: `MCP Tool ${ToolName}`, rawInput }))
  const card = screen.getByRole('alertdialog', { name: 'The agent wants to call an MCP tool' })
  expect(within(card).getByText(`Tool: ${ServerName}.${ToolName}`)).toBeTruthy()
  expect(requestOf(card)).toBe(`ServerName: "${ServerName}"\nToolName: "${ToolName}"\nArguments: ${JSON.stringify(Arguments)}`)
})

it('says how much of a request past the hard limit is missing, beside the answers and outside the part that scrolls', async () => {
  await mount({ ...approval, request: { kind: 'command', outsideSandbox: false, text: 'command: "x', missing: 12_345 } } as PendingPrompt)
  const note = within(screen.getByRole('alertdialog')).getByRole('note')
  expect(note.textContent).toBe('Incomplete: 12,345 more characters of this request are not shown.')
  expect(note.closest('.agent-prompt-body')).toBeNull()
})

it('lets the keyboard reach the request, and names it as what the dialog describes', async () => {
  await mount()
  const card = screen.getByRole('alertdialog'), notes = within(card).getByRole('group', { name: 'What is asked' })
  expect(notes.tabIndex).toBe(0)
  expect(card.getAttribute('aria-describedby')).toBe(notes.id)
  expect(notes.contains(card.querySelector('.agent-prompt-request'))).toBe(true)
  expect(within(notes).queryByRole('button')).toBeNull()
})

it('shows invisible and direction characters as escapes in the heading, tool, request and detail', async () => {
  const ServerName = 'no\u202Etes', text = `a\u200Bb\u2066c\uFEFFd\u007Fe\u0085f`
  const prompt = agyApproval({ name: 'call_mcp_tool', title: 'MCP Tool x', rawInput: { ServerName, ToolName: 'x', Arguments: { text } } })
  render(<PendingPromptCard prompt={{ ...prompt, detail: 'why\u2060' }} from={'Acolyte\u200F'} answer={() => Promise.resolve({ ok: true, data: null })} />)
  const card = screen.getByRole('alertdialog', { name: 'Acolyte\\u200F wants to call an MCP tool' })
  expect(card.querySelector('.agent-prompt-tool')!.textContent).toBe('Tool: no\\u202Etes.x')
  expect(requestOf(card)).toContain('"a\\u200Bb\\u2066c\\uFEFFd\\u007Fe\\u0085f"')
  expect(card.querySelector('.agent-prompt-detail')!.textContent).toBe('why\\u2060')
})

it('offers allow for this chat only when supplied and uses the Magos heading', async () => {
  await mount({ ...approval, callsign: { role: 'Magos', ticketKey: null, ordinal: null, purpose: null, ticketVerified: false },
    options: [...approval.options, { id: 'allow_chat', label: 'Allow for this chat' }] })
  expect(screen.getByRole('alertdialog', { name: 'The Magos wants to run a command' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Allow for this chat' })).toBeTruthy()
})

it('heads a tooling repair chat\'s own request with the Techmarine callsign', async () => {
  await mount({ ...approval, threadId: null, callsign: { role: 'Techmarine', ticketKey: null, ordinal: null, purpose: null, ticketVerified: false } })
  expect(screen.getByRole('alertdialog', { name: 'Techmarine wants to run a command' })).toBeTruthy()
})

it('locks every Allow with the note while desktop control is on, in another chat and in the owner chat itself, keeping Deny (dc-lock-ui)', async () => {
  const api = new FakeAgentChat()
  window.dm = { agentChat: api } as Pick<DmApi, 'agentChat'> as DmApi
  try {
    api.snapshotResult = { ok: true, data: { items: [], status: 'idle', pending: { ...approval, options: [...approval.options, { id: 'allow_chat', label: 'Allow for this chat' }] }, queued: 0, surface: 'gui', todos: [] } }
    render(<AgentChat {...ref} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} />)
    await settle()
    const card = screen.getByRole('alertdialog')
    const states = (): boolean[] => ['Allow once', 'Allow for this chat', 'Deny'].map((name) => (within(card).getByRole('button', { name }) as HTMLButtonElement).disabled)
    const pushed = (chatId: string, phase: 'active' | 'off'): void => act(() => api.emit({ type: 'desktop_control', folder: null, chatId, phase }))
    expect(states()).toEqual([false, false, false])
    pushed('other-chat', 'active')
    expect(states()).toEqual([true, true, false])
    expect(within(card).getByRole('note').textContent).toBe(DESKTOP_LOCK_NOTE)
    pushed('other-chat', 'off')
    pushed(ref.chatId, 'active')
    expect(states()).toEqual([true, true, false])
    expect(within(card).getByRole('note').textContent).toBe(DESKTOP_LOCK_NOTE)
    pushed(ref.chatId, 'off')
    expect(states()).toEqual([false, false, false])
    expect(within(card).queryByRole('note')).toBeNull()
  } finally {
    window.dm = undefined as unknown as DmApi
  }
})

it('uses the unknown agent fallback, and deciding does not disable human answers', async () => {
  await mount({ ...approval, callsign: null, attributed: false, arbitration: { state: 'deciding', reason: null } })
  const card = screen.getByRole('alertdialog', { name: 'The agent wants to run a command' })
  expect(within(card).getByRole('status').textContent).toBe('The Magos is deciding…')
  for (const button of within(card).getAllByRole('button')) expect(button).toHaveProperty('disabled', false)
})

it('clips the escalation reason but never the detail of an approval, as inert text, with no line when off', async () => {
  const reason = '<script>bad()</script>'.repeat(30)
  const { emit } = await mount({ ...approval, detail: 'x'.repeat(700), arbitration: { state: 'escalated', reason } })
  expect(screen.getByText(/^The Magos asks you:/).textContent).toBe(`The Magos asks you: ${reason.slice(0, 299)}…`)
  expect(document.querySelector('.agent-prompt-detail')?.textContent).toHaveLength(700)
  expect(document.querySelector('.agent-prompt script')).toBeNull()
  expect(screen.getByRole('button', { name: 'Deny' })).toHaveProperty('disabled', false)
  emit(approval)
  expect(screen.queryByText(/^The Magos/)).toBeNull()
})

it.each(['  preserve\n whitespace  ', ''])('sends explicit free text verbatim: %j', async (text) => {
  const { api } = await mount(question)
  fireEvent.click(screen.getByRole('radio', { name: 'Other' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Other answer' }), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'question', optionId: 'text', text }]])
})

it('does not infer free text from labels and preserves opaque choice ids', async () => {
  const { api } = await mount({ ...question, options: [{ id: 'option_7', label: 'Other' }] })
  expect(within(screen.getByRole('alertdialog')).queryByRole('textbox')).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Other' }))
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'question', optionId: 'option_7' }]])
})

it('shows a question that takes only text as its box alone and sends the text', async () => {
  const { api } = await mount({ ...question, options: [{ id: 'text', label: 'Your answer' }] })
  expect(screen.queryByRole('radio')).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'Medium' } })
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'question', optionId: 'text', text: 'Medium' }]])
})

it('keeps composer focus on prompt arrival and Enter sends only a message', async () => {
  const { api, emit } = await mount(null)
  const composer = screen.getByRole('textbox', { name: 'Message Magos' })
  composer.focus()
  fireEvent.change(composer, { target: { value: 'Still typing' } })
  emit(approval)
  expect(document.activeElement).toBe(composer)
  fireEvent.keyDown(composer, { key: 'Enter' })
  await settle()
  expect(api.callsOf('answer')).toEqual([])
  expect(api.callsOf('send')).toEqual([[{ ...ref, text: 'Still typing' }]])
})

it('fences repeated clicks synchronously and disables every answer control in flight', async () => {
  const { api } = await mount(question)
  fireEvent.click(screen.getByRole('radio', { name: 'Small' }))
  const hold = api.hold('answer')
  const button = screen.getByRole('button', { name: 'Submit' })
  fireEvent.click(button)
  fireEvent.click(button)
  expect(api.callsOf('answer')).toHaveLength(1)
  const card = screen.getByRole('alertdialog')
  for (const control of card.querySelectorAll('button, input, textarea')) expect(control.matches(':disabled')).toBe(true)
  await act(async () => { hold.resolve(); await settle() })
})

it('clears a stale card and leaves an inline notice', async () => {
  const { api } = await mount()
  api.failures.answer = { code: 'stale_prompt', message: 'No longer pending' }
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
  await settle()
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(screen.getByText('This prompt is no longer available.').getAttribute('role')).toBe('status')
})

it.each(['stale_prompt', 'operation_unavailable', 'success'] as const)('isolates replacement from a late %s answer', async (result) => {
  const { api, emit } = await mount()
  const hold = api.hold('answer')
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
  emit(question)
  expect(screen.getByRole('radio', { name: 'Small' })).toHaveProperty('disabled', false)
  if (result !== 'success') api.failures.answer = { code: result, message: 'Old answer failed' }
  await act(async () => { hold.resolve(); await settle() })
  expect(screen.getByRole('alertdialog', { name: 'Which approach?' })).toBeTruthy()
  expect(screen.queryByText('Old answer failed')).toBeNull()
  expect(screen.queryByText('This prompt is no longer available.')).toBeNull()
  expect(screen.getByRole('radio', { name: 'Small' })).toHaveProperty('disabled', false)
})

it('keeps a failed answer available with bounded plain-text notice', async () => {
  const { api } = await mount()
  api.failures.answer = { code: 'operation_unavailable', message: 'Try later'.repeat(100) }
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
  await settle()
  expect(screen.getByRole('alert').textContent).toHaveLength(300)
  expect(screen.getByRole('button', { name: 'Deny' })).toHaveProperty('disabled', false)
})

const multi: QuestionPrompt = {
  id: 'multi-1', kind: 'question', title: 'Which checks should run?', detail: '', threadId: null, attributed: false, callsign: null,
  arbitration: { state: 'off', reason: null }, multi: true, progress: { index: 1, total: 2 },
  options: [
    { id: 'A', label: 'Lint', description: 'ESLint over the tree' }, { id: 'B', label: 'Typecheck' },
    { id: 'C', label: 'Unit tests' }, { id: 'D', label: 'Build' }
  ]
}
const checkbox = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^${name}`) }) as HTMLInputElement
const submitButton = () => screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement

it('renders a multi question as labelled checkboxes in a fieldset with its question as the legend', async () => {
  await mount(multi)
  const card = screen.getByRole('alertdialog', { name: 'Which checks should run?' })
  expect(card.classList.contains('glass-strong')).toBe(true)
  const group = within(card).getByRole('group', { name: 'Which checks should run?' })
  expect(group.tagName).toBe('FIELDSET')
  expect(within(group).getAllByRole('checkbox').map((box) => box.closest('label')?.textContent))
    .toEqual(['LintESLint over the tree', 'Typecheck', 'Unit tests', 'Build'])
  expect(within(group).getAllByRole('checkbox').every((box) => !(box as HTMLInputElement).checked)).toBe(true)
  expect(within(card).queryByRole('textbox')).toBeNull()
  expect(screen.getByText('0 selected')).toBeTruthy()
  expect(submitButton().disabled).toBe(true)
})

it('counts checked options, enables Submit, and keeps zero selected disabled', async () => {
  const { api } = await mount(multi)
  fireEvent.click(checkbox('Unit tests'))
  fireEvent.click(checkbox('Lint'))
  expect(checkbox('Lint').checked).toBe(true)
  expect(screen.getByText('2 selected')).toBeTruthy()
  expect(submitButton().disabled).toBe(false)
  fireEvent.click(checkbox('Lint'))
  fireEvent.click(checkbox('Unit tests'))
  expect(screen.getByText('0 selected')).toBeTruthy()
  expect(submitButton().disabled).toBe(true)
  fireEvent.submit(submitButton().closest('form') as HTMLFormElement)
  await settle()
  expect(api.callsOf('answer')).toEqual([])
})

it('submits once with the checked ids in option order and disables the card while pending', async () => {
  const { api } = await mount(multi)
  fireEvent.click(checkbox('Unit tests'))
  fireEvent.click(checkbox('Lint'))
  const hold = api.hold('answer')
  fireEvent.click(submitButton())
  fireEvent.click(submitButton())
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'multi-1', optionIds: ['A', 'C'] }]])
  const card = screen.getByRole('alertdialog')
  expect(card.getAttribute('aria-busy')).toBe('true')
  expect(within(card).getByRole('group')).toHaveProperty('disabled', true)
  for (const box of within(card).getAllByRole('checkbox')) expect(box.matches(':disabled')).toBe(true)
  expect(submitButton().matches(':disabled')).toBe(true)
  await act(async () => { hold.resolve(); await settle() })
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(screen.getByText('Answer sent.')).toBeTruthy()
})

it('includes nonblank Other text as the text option in option order', async () => {
  const { api } = await mount({ ...multi, options: [...multi.options.slice(0, 2), { id: 'text', label: 'Other' }, ...multi.options.slice(2)] })
  const other = screen.getByRole('textbox', { name: 'Other' })
  fireEvent.change(other, { target: { value: '   ' } })
  expect(submitButton().disabled).toBe(true)
  fireEvent.change(other, { target: { value: ' Smoke run ' } })
  expect(screen.getByText('1 selected')).toBeTruthy()
  fireEvent.click(checkbox('Build'))
  fireEvent.click(checkbox('Lint'))
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'multi-1', optionIds: ['A', 'text', 'D'], text: ' Smoke run ' }]])
})

it('keeps the selection and shows the error inline when the answer fails', async () => {
  const { api } = await mount(multi)
  fireEvent.click(checkbox('Lint'))
  fireEvent.click(checkbox('Unit tests'))
  api.failures.answer = { code: 'operation_unavailable', message: 'The CLI is busy' }
  fireEvent.click(submitButton())
  await settle()
  expect(screen.getByRole('alert').textContent).toBe('The CLI is busy')
  expect([checkbox('Lint').checked, checkbox('Typecheck').checked, checkbox('Unit tests').checked]).toEqual([true, false, true])
  expect(screen.getByText('2 selected')).toBeTruthy()
  expect(submitButton().disabled).toBe(false)
  delete api.failures.answer
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([
    [{ ...ref, promptId: 'multi-1', optionIds: ['A', 'C'] }], [{ ...ref, promptId: 'multi-1', optionIds: ['A', 'C'] }]
  ])
})

/** A radio list's lines: per `li` its radio's state and label, then the Other box's name and text when it holds one. */
function radioLines(list: Element): string[] {
  return [...list.children].map((line) => {
    const radio = line.querySelector<HTMLInputElement>(':scope > label.agent-prompt-check > input[type="radio"]')
    const box = line.querySelector<HTMLTextAreaElement>(':scope > .agent-prompt-other > textarea')
    const row = `${radio?.checked ? '(o)' : '( )'} ${line.querySelector('.agent-prompt-check-label')?.textContent}`
    return box ? `${row} / ${box.getAttribute('aria-label')}: ${box.value}` : row
  })
}

it('shows a single question as a radio list with one Submit, its progress above, and sends the picked option', async () => {
  const { api } = await mount({ ...question, progress: { index: 2, total: 3 } })
  expect(screen.getByText('Question 2 of 3').closest('.agent-prompt-submit')).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  const list = screen.getByRole('alertdialog').querySelector('ul.agent-prompt-checklist') as HTMLUListElement
  expect(list.getAttribute('role')).toBe('list')
  expect(radioLines(list)).toEqual(['( ) Small', '( ) Other / Other answer: '])
  expect(within(screen.getByRole('alertdialog')).getAllByRole('button').map((button) => button.textContent)).toEqual(['Submit'])
  expect(submitButton().disabled).toBe(true)
  fireEvent.click(screen.getByText('Small'))
  expect(radioLines(list)).toEqual(['(o) Small', '( ) Other / Other answer: '])
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'question', optionId: 'option_0' }]])
})

it('picks a single question\'s Other when its box is typed in, and back to an option when one is clicked', async () => {
  const { api } = await mount({ ...question, options: [{ id: 'option_0', label: 'Small' }, { id: 'option_1', label: 'Large' }, { id: 'text', label: 'Other' }] })
  const list = screen.getByRole('alertdialog').querySelector('ul.agent-prompt-checklist') as HTMLUListElement
  fireEvent.click(screen.getByRole('radio', { name: 'Large' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Other answer' }), { target: { value: 'Medium' } })
  expect(radioLines(list)).toEqual(['( ) Small', '( ) Large', '(o) Other / Other answer: Medium'])
  fireEvent.click(screen.getByRole('radio', { name: 'Small' }))
  expect(radioLines(list)).toEqual(['(o) Small', '( ) Large', '( ) Other / Other answer: Medium'])
  fireEvent.click(screen.getByRole('radio', { name: 'Other' }))
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'question', optionId: 'text', text: 'Medium' }]])
})

it('shows the next question of an ask as a new step with nothing checked', async () => {
  const { emit } = await mount(multi)
  // A multi question's progress shares the Submit row, so the docked card's height goes to its options.
  expect([...submitButton().parentElement!.children].map((child) => child.textContent)).toEqual(['Question 1 of 2', '0 selected', 'Submit'])
  fireEvent.click(checkbox('Lint'))
  fireEvent.click(checkbox('Build'))
  emit({ ...multi, id: 'multi-2', title: 'Which targets?', progress: { index: 2, total: 2 } })
  expect(screen.getByRole('alertdialog', { name: 'Which targets?' })).toBeTruthy()
  expect(screen.getByText('Question 2 of 2')).toBeTruthy()
  expect(screen.queryByText('Question 1 of 2')).toBeNull()
  expect(screen.getAllByRole('checkbox').some((box) => (box as HTMLInputElement).checked)).toBe(false)
  expect(screen.getByText('0 selected')).toBeTruthy()
  expect(submitButton().disabled).toBe(true)
})

/** A checklist's lines: per `li` its checkbox's state and label, or the Other box's label and text. */
function checklistLines(list: Element): string[] {
  return [...list.children].map((line) => {
    const box = line.querySelector<HTMLInputElement>(':scope > label.agent-prompt-check > input[type="checkbox"]')
    if (box) return `${box.checked ? '[x]' : '[ ]'} ${line.querySelector('.agent-prompt-check-label')?.textContent}`
    return `${line.querySelector('.agent-prompt-other label')?.textContent}: ${line.querySelector('textarea')?.value}`
  })
}

const checks: QuestionPrompt = { ...multi, options: [...multi.options, { id: 'text', label: 'Other' }] }

it('renders a multi question as a checklist: one line per option with its native checkbox first, Other last', async () => {
  await mount(checks)
  const group = screen.getByRole('group', { name: 'Which checks should run?' })
  const list = group.querySelector('ul.agent-prompt-checklist') as HTMLUListElement
  expect(list.getAttribute('role')).toBe('list')
  expect([...list.children].every((line) => line.tagName === 'LI')).toBe(true)
  expect(checklistLines(list)).toEqual(['[ ] Lint', '[ ] Typecheck', '[ ] Unit tests', '[ ] Build', 'Other: '])
  for (const row of list.querySelectorAll('label.agent-prompt-check')) {
    expect(row.firstElementChild?.matches('input[type="checkbox"]')).toBe(true)
    expect((row.firstElementChild as HTMLInputElement).tabIndex).toBe(0)
  }
  expect(within(list).getByRole('textbox', { name: 'Other' })).toBeTruthy()
})

it('toggles a checklist line by its label and by Space, counts Other text, and submits the ids in option order with the text once', async () => {
  const { api } = await mount(checks)
  fireEvent.click(screen.getByText('Lint'))
  const unit = checkbox('Unit tests')
  unit.focus()
  expect(document.activeElement).toBe(unit)
  // Space on a focused native checkbox is the browser's click on it (jsdom has no keyboard activation); nothing in the
  // card cancels the key, and the e2e presses a real Space in the built app.
  expect(fireEvent.keyDown(unit, { key: ' ', code: 'Space' })).toBe(true)
  expect(fireEvent.keyUp(unit, { key: ' ', code: 'Space' })).toBe(true)
  fireEvent.click(unit)
  fireEvent.change(screen.getByRole('textbox', { name: 'Other' }), { target: { value: 'Smoke run' } })
  expect(screen.getByText('3 selected')).toBeTruthy()
  expect(checklistLines(document.querySelector('ul.agent-prompt-checklist')!))
    .toEqual(['[x] Lint', '[ ] Typecheck', '[x] Unit tests', '[ ] Build', 'Other: Smoke run'])
  fireEvent.click(submitButton())
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'multi-1', optionIds: ['A', 'C', 'text'], text: 'Smoke run' }]])
})

const form: QuestionPrompt = {
  id: 'form-1', kind: 'question', title: 'Answer 3 questions', detail: '', threadId: null, attributed: false, callsign: null,
  arbitration: { state: 'off', reason: null }, options: [],
  form: { fields: [
    { id: 'letters', title: 'Which letters?', multi: true, text: 'none', options: [
      { id: 'A', label: 'Alpha', preselected: true }, { id: 'B', label: 'Bravo', description: 'Second letter' },
      { id: 'C', label: 'Charlie', preselected: true }, { id: 'D', label: 'Delta' }
    ] },
    { id: 'region', title: 'Which region?', multi: false, text: 'other', options: [
      { id: 'X', label: 'EU', preselected: true }, { id: 'Y', label: 'US' }, { id: 'Z', label: 'APAC' }
    ] },
    { id: 'note', title: 'Anything else?', multi: false, text: 'only', options: [] }
  ] }
}
/** A form field's group by its question; an optional field's legend adds " (optional)". */
const group = (name: string) => screen.getByRole('group', { name: (accessible) => accessible.replace(/\s*\(optional\)$/, '') === name })
const checkedIn = (name: string) => [...group(name).querySelectorAll<HTMLInputElement>('input:checked')]
  .map((input) => input.closest('label')?.querySelector('.agent-prompt-check-label')?.textContent)
const control = (field: string, role: 'checkbox' | 'radio', name: string) =>
  within(group(field)).getByRole(role, { name: new RegExp(`^${name}`) }) as HTMLInputElement

it('shows every question of a form at once, each a fieldset with its legend, the defaults checked and Submit enabled', async () => {
  await mount(form)
  const card = screen.getByRole('alertdialog', { name: 'Answer 3 questions' })
  expect(card.classList.contains('glass-strong')).toBe(true)
  expect(within(card).getByRole('heading').textContent).toBe('Answer 3 questions')
  expect(within(card).getAllByRole('group').map((fieldset) => [fieldset.tagName, fieldset.querySelector('legend')?.textContent]))
    .toEqual([['FIELDSET', 'Which letters? (optional)'], ['FIELDSET', 'Which region?'], ['FIELDSET', 'Anything else? (optional)']])
  expect(within(group('Which letters?')).getAllByRole('checkbox')).toHaveLength(4)
  expect(checkedIn('Which letters?')).toEqual(['Alpha', 'Charlie'])
  expect(within(group('Which region?')).getAllByRole('radio').map((radio) => radio.closest('label')?.textContent)).toEqual(['EU', 'US', 'APAC', 'Other'])
  expect(checkedIn('Which region?')).toEqual(['EU'])
  expect((within(group('Anything else?')).getByRole('textbox', { name: 'Anything else?' }) as HTMLTextAreaElement).value).toBe('')
  expect(screen.getByText('3 of 3 answered')).toBeTruthy()
  expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual(['Submit'])
  expect(submitButton().disabled).toBe(false)
  expect(screen.queryByText(/Question \d of \d/)).toBeNull()
})

it('toggles checkboxes on the box and on the label, switches radios, and sends every field once with one Submit', async () => {
  const { api } = await mount(form)
  fireEvent.click(control('Which letters?', 'checkbox', 'Charlie'))
  fireEvent.click(within(group('Which letters?')).getByText('Bravo'))
  expect(checkedIn('Which letters?')).toEqual(['Alpha', 'Bravo'])
  fireEvent.click(control('Which region?', 'radio', 'US'))
  expect(checkedIn('Which region?')).toEqual(['US'])
  fireEvent.change(screen.getByRole('textbox', { name: 'Anything else?' }), { target: { value: 'note' } })
  fireEvent.click(submitButton())
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'form-1', fields: [
    { fieldId: 'letters', optionIds: ['A', 'B'] }, { fieldId: 'region', optionIds: ['Y'] }, { fieldId: 'note', optionIds: [], text: 'note' }
  ] }]])
  expect(screen.getByText('Answer sent.')).toBeTruthy()
})

it('sends the untouched defaults, keeping a text field default by leaving its text out', async () => {
  const withDefault = { ...form, form: { fields: [...form.form!.fields.slice(0, 2), { ...form.form!.fields[2], defaultText: 'No' }] } }
  const { api } = await mount(withDefault)
  expect((screen.getByRole('textbox', { name: 'Anything else?' }) as HTMLTextAreaElement).value).toBe('No')
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'form-1', fields: [
    { fieldId: 'letters', optionIds: ['A', 'C'] }, { fieldId: 'region', optionIds: ['X'] }, { fieldId: 'note', optionIds: [] }
  ] }]])
})

it('waits for an answer to every required field: an empty required group, no radio, or Other without text keep Submit disabled', async () => {
  const required = { ...form, form: { fields: [{ ...form.form!.fields[0], required: true }, ...form.form!.fields.slice(1)] } }
  const { api } = await mount(required)
  expect(group('Which letters?').querySelector('legend')?.textContent).toBe('Which letters?')
  fireEvent.click(control('Which letters?', 'checkbox', 'Alpha'))
  fireEvent.click(control('Which letters?', 'checkbox', 'Charlie'))
  expect(screen.getByText('2 of 3 answered')).toBeTruthy()
  expect(submitButton().disabled).toBe(true)
  fireEvent.click(control('Which letters?', 'checkbox', 'Delta'))
  fireEvent.click(control('Which region?', 'radio', 'Other'))
  expect(checkedIn('Which region?')).toEqual(['Other'])
  expect(submitButton().disabled).toBe(true)
  fireEvent.change(screen.getByRole('textbox', { name: 'Other answer' }), { target: { value: '  ' } })
  expect(submitButton().disabled).toBe(true)
  fireEvent.submit(submitButton().closest('form') as HTMLFormElement)
  await settle()
  expect(api.callsOf('answer')).toEqual([])
})

it('sends an optional checkbox group empty once every box is unticked, and an optional single choice with no pick', async () => {
  const region = { ...form.form!.fields[1], required: false, options: form.form!.fields[1].options.map(({ id, label }) => ({ id, label })) }
  const { api } = await mount({ ...form, form: { fields: [form.form!.fields[0], region, form.form!.fields[2]] } })
  expect(group('Which region?').querySelector('legend')?.textContent).toBe('Which region? (optional)')
  fireEvent.click(control('Which letters?', 'checkbox', 'Alpha'))
  fireEvent.click(control('Which letters?', 'checkbox', 'Charlie'))
  expect(checkedIn('Which letters?')).toEqual([])
  expect(screen.getByText('3 of 3 answered')).toBeTruthy()
  expect(submitButton().disabled).toBe(false)
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'form-1', fields: [
    { fieldId: 'letters', optionIds: [] }, { fieldId: 'region', optionIds: [] }, { fieldId: 'note', optionIds: [] }
  ] }]])
})

it('keeps a required text field from going blank', async () => {
  const note = { ...form.form!.fields[2], required: true, defaultText: 'No' }
  await mount({ ...form, form: { fields: [...form.form!.fields.slice(0, 2), note] } })
  expect(group('Anything else?').querySelector('legend')?.textContent).toBe('Anything else?')
  expect(submitButton().disabled).toBe(false)
  fireEvent.change(screen.getByRole('textbox', { name: 'Anything else?' }), { target: { value: '  ' } })
  expect(screen.getByText('2 of 3 answered')).toBeTruthy()
  expect(submitButton().disabled).toBe(true)
})

it('keeps Submit disabled until a single choice without a default gets its pick', async () => {
  const region = form.form!.fields[1]
  await mount({ ...form, form: { fields: [{ ...region, options: region.options.map(({ id, label }) => ({ id, label })) }] } })
  expect(checkedIn('Which region?')).toEqual([])
  expect(screen.getByText('0 of 1 answered')).toBeTruthy()
  expect(submitButton().disabled).toBe(true)
  fireEvent.click(control('Which region?', 'radio', 'APAC'))
  expect(submitButton().disabled).toBe(false)
})

it('sends Other text in place of a radio pick, and beside checked options in a checkbox group', async () => {
  const withOther = { ...form, form: { fields: [{ ...form.form!.fields[0], text: 'other' as const }, ...form.form!.fields.slice(1)] } }
  const { api } = await mount(withOther)
  fireEvent.change(within(group('Which letters?')).getByRole('textbox', { name: 'Other' }), { target: { value: ' Echo ' } })
  fireEvent.change(within(group('Which region?')).getByRole('textbox', { name: 'Other answer' }), { target: { value: 'Mars' } })
  // Typing the other answer picks Other.
  expect(checkedIn('Which region?')).toEqual(['Other'])
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'form-1', fields: [
    { fieldId: 'letters', optionIds: ['A', 'C'], text: ' Echo ' }, { fieldId: 'region', optionIds: [], text: 'Mars' }, { fieldId: 'note', optionIds: [] }
  ] }]])
})

it('disables every control while the answer is in flight', async () => {
  const { api } = await mount(form)
  const hold = api.hold('answer')
  fireEvent.click(submitButton())
  const card = screen.getByRole('alertdialog')
  expect(card.getAttribute('aria-busy')).toBe('true')
  const inputs = [...card.querySelectorAll('input, textarea')]
  // Four checkboxes, four radios (Other among them), Other's answer and the text field.
  expect(inputs).toHaveLength(10)
  for (const input of inputs) expect(input.matches(':disabled')).toBe(true)
  expect(submitButton().disabled).toBe(true)
  await act(async () => { hold.resolve(); await settle() })
  expect(api.callsOf('answer')).toHaveLength(1)
})

it('keeps every selection and text and shows the error inline when the answer fails, then resends the same fields', async () => {
  const { api } = await mount(form)
  fireEvent.click(control('Which letters?', 'checkbox', 'Delta'))
  fireEvent.click(control('Which region?', 'radio', 'APAC'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Anything else?' }), { target: { value: 'kept' } })
  api.failures.answer = { code: 'invalid_input', message: 'The answer does not fit the form' }
  fireEvent.click(submitButton())
  await settle()
  expect(screen.getByRole('alert').textContent).toBe('The answer does not fit the form')
  expect(checkedIn('Which letters?')).toEqual(['Alpha', 'Charlie', 'Delta'])
  expect(checkedIn('Which region?')).toEqual(['APAC'])
  expect((screen.getByRole('textbox', { name: 'Anything else?' }) as HTMLTextAreaElement).value).toBe('kept')
  expect(submitButton().disabled).toBe(false)
  delete api.failures.answer
  fireEvent.click(submitButton())
  await settle()
  const fields = [{ fieldId: 'letters', optionIds: ['A', 'C', 'D'] }, { fieldId: 'region', optionIds: ['Z'] }, { fieldId: 'note', optionIds: [], text: 'kept' }]
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'form-1', fields }], [{ ...ref, promptId: 'form-1', fields }]])
})

it('keeps the drafts while the same prompt updates and resets them only for a new prompt id', async () => {
  const { emit } = await mount(form)
  fireEvent.click(control('Which letters?', 'checkbox', 'Delta'))
  emit({ ...form, arbitration: { state: 'escalated', reason: 'Pick the regions yourself.' } })
  expect(checkedIn('Which letters?')).toEqual(['Alpha', 'Charlie', 'Delta'])
  emit({ ...form, id: 'form-2' })
  expect(checkedIn('Which letters?')).toEqual(['Alpha', 'Charlie'])
})

it('heads a one-question form with its legend alone', async () => {
  await mount({ ...form, title: 'Which region?', form: { fields: [form.form!.fields[1]] } })
  const card = screen.getByRole('alertdialog', { name: 'Which region?' })
  expect(within(card).queryByRole('heading')).toBeNull()
  expect(within(card).getByRole('group', { name: 'Which region?' })).toBeTruthy()
})

it('renders a form\'s checkbox and radio groups as lists sharing one structure, with their defaults and Other last', async () => {
  const withOther = { ...form, form: { fields: [{ ...form.form!.fields[0], text: 'other' as const }, ...form.form!.fields.slice(1)] } }
  await mount(withOther)
  const lists = document.querySelectorAll('ul.agent-prompt-checklist')
  expect([...lists].map((list) => list.closest('fieldset'))).toEqual([group('Which letters?'), group('Which region?')])
  for (const list of lists) {
    expect(list.getAttribute('role')).toBe('list')
    expect([...list.children].every((line) => line.tagName === 'LI')).toBe(true)
  }
  expect(checklistLines(lists[0])).toEqual(['[x] Alpha', '[ ] Bravo', '[x] Charlie', '[ ] Delta', 'Other: '])
  expect(radioLines(lists[1])).toEqual(['(o) EU', '( ) US', '( ) APAC', '( ) Other / Other answer: '])
  for (const [list, type] of [[lists[0], 'checkbox'], [lists[1], 'radio']] as const) {
    for (const row of list.querySelectorAll('label.agent-prompt-check')) expect(row.firstElementChild?.matches(`input[type="${type}"]`)).toBe(true)
  }
  // Native radios sharing one name: the browser's arrow keys move within the group.
  expect(new Set(within(group('Which region?')).getAllByRole('radio').map((radio) => (radio as HTMLInputElement).name)).size).toBe(1)
  expect(within(screen.getByRole('alertdialog')).getAllByRole('button').map((button) => button.textContent)).toEqual(['Submit'])
})

it('wraps option labels of up to 300 characters in full, descriptions under them, in every single-choice and multi-select group', async () => {
  const long = (word: string, length: number) => `${word} `.repeat(length).slice(0, length)
  const labels = [long('Alpha', 160), long('Bravo', 300), long('Charlie', 155), long('Delta', 151)]
  const fields = [
    { id: 'first', title: 'First?', multi: false, text: 'none' as const, options: [
      { id: 'A', label: labels[0], description: 'First letter', preselected: true }, { id: 'B', label: labels[1] }
    ] },
    { id: 'second', title: 'Second?', multi: false, text: 'other' as const, options: [{ id: 'C', label: labels[2] }, { id: 'D', label: labels[3] }] },
    { id: 'letters', title: 'Letters?', multi: true, text: 'none' as const, options: [{ id: 'E', label: labels[1] }, { id: 'F', label: 'Foxtrot' }] }
  ]
  const { api } = await mount({ ...form, form: { fields } })
  const lists = document.querySelectorAll('ul.agent-prompt-checklist')
  expect(lists).toHaveLength(3)
  expect(radioLines(lists[0])).toEqual([`(o) ${labels[0]}`, `( ) ${labels[1]}`])
  expect(radioLines(lists[1])).toEqual([`( ) ${labels[2]}`, `( ) ${labels[3]}`, '( ) Other / Other answer: '])
  expect(checklistLines(lists[2])).toEqual([`[ ] ${labels[1]}`, '[ ] Foxtrot'])
  expect(document.body.textContent).not.toContain('…')
  expect(lists[0].querySelector('.agent-prompt-check-label + .agent-prompt-check-description')?.textContent).toBe('First letter')
  expect(screen.getByText('2 of 3 answered')).toBeTruthy()
  fireEvent.change(within(group('Second?')).getByRole('textbox', { name: 'Other answer' }), { target: { value: 'Echo' } })
  expect(radioLines(lists[1]).at(-1)).toBe('(o) Other / Other answer: Echo')
  expect(screen.getByText('3 of 3 answered')).toBeTruthy()
  fireEvent.click(submitButton())
  await settle()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'form-1', fields: [
    { fieldId: 'first', optionIds: ['A'] }, { fieldId: 'second', optionIds: [], text: 'Echo' }, { fieldId: 'letters', optionIds: [] }
  ] }]])
})
