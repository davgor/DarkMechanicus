import { useState } from 'react'
import type { EpicCleanupAction, EpicCleanupChatResult, EpicCleanupPrompt, EpicCleanupRequest } from '../../../shared/agents/chatApi'
import type { CommandResult } from '../../../shared/desktop/api'
import { AGENT_ROLES } from '../agentRoles/agentRoles'
import { errorMessage } from '../api/dm'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'

interface EpicCleanupDialogProps {
  prompt: EpicCleanupPrompt
  cleanUp(request: EpicCleanupRequest): Promise<CommandResult<EpicCleanupChatResult[]>>
  /** The epic is handled (or kept): the next queued epic may be shown. */
  onDone(): void
}

type Step =
  | { kind: 'choose' }
  | { kind: 'confirm-delete' }
  | { kind: 'failed'; action: 'archive' | 'delete'; errors: Map<string, string> }
  /** Main refused or could not answer the whole request (an untracked folder, a closed bridge): nothing was changed. */
  | { kind: 'refused'; action: 'archive' | 'delete'; message: string }

const verb = (action: 'archive' | 'delete'): string => (action === 'archive' ? 'archived' : 'deleted')

/** The dialog's title and description for each step. */
function stepText(step: Step, prompt: EpicCleanupPrompt): { title: string; description: string } {
  switch (step.kind) {
    case 'confirm-delete':
      return {
        title: `Delete ${prompt.chats.length === 1 ? 'this chat' : `these ${prompt.chats.length} chats`}?`,
        description: 'This removes the chats and their transcripts from this computer. It cannot be undone. Your repository and anything the agents changed in it are not touched.'
      }
    case 'failed':
      return {
        title: `Some chats could not be ${verb(step.action)}`,
        description: 'The other chats were handled. The chats below are unchanged; you can delete them from the Agents sidebar.'
      }
    case 'refused':
      return { title: `The chats could not be ${verb(step.action)}`, description: 'Nothing was changed. You can delete the chats from the Agents sidebar.' }
    case 'choose':
      return {
        title: 'Epic complete: tidy up its agent chats?',
        description: `“${prompt.epicTitle}” is complete. Archive its agent chats to hide them from the Agents sidebar, delete them, or keep them as they are.`
      }
  }
}

/**
 * Runs the person's choice once at a time; per-chat failures move the dialog to the `failed` step. A refused or failed
 * Keep still closes (the chats stay as they are); a refused Archive or Delete shows why, with Close.
 */
function useCleanupRun({ prompt, cleanUp, onDone }: EpicCleanupDialogProps, setStep: (step: Step) => void) {
  const [busy, setBusy] = useState<EpicCleanupAction | null>(null)
  const refused = (action: EpicCleanupAction, message: string): void => {
    if (action === 'keep') onDone()
    else setStep({ kind: 'refused', action, message })
  }
  const run = async (action: EpicCleanupAction): Promise<void> => {
    setBusy(action)
    try {
      const result = await cleanUp({ folder: prompt.folder, epicId: prompt.epicId, action, chatIds: action === 'keep' ? [] : prompt.chats.map(chat => chat.id) })
      if (!result.ok) {
        refused(action, result.error.message)
        return
      }
      const errors = new Map(result.data.flatMap(entry => (entry.ok ? [] : [[entry.chatId, entry.error] as const])))
      if (errors.size === 0 || action === 'keep') onDone()
      else setStep({ kind: 'failed', action, errors })
    } catch (error) {
      refused(action, errorMessage(error))
    } finally {
      setBusy(null)
    }
  }
  return { busy, run }
}

interface StepActionsProps {
  step: Step
  busy: EpicCleanupAction | null
  run(action: EpicCleanupAction): void
  setStep(step: Step): void
  onDone(): void
}

function StepActions({ step, busy, run, setStep, onDone }: StepActionsProps): JSX.Element {
  if (step.kind === 'failed' || step.kind === 'refused') return <Button variant="primary" onClick={onDone}>Close</Button>
  if (step.kind === 'confirm-delete') {
    return (
      <>
        <Button onClick={() => setStep({ kind: 'choose' })} disabled={busy !== null}>Back</Button>
        <Button variant="danger" busy={busy === 'delete'} onClick={() => run('delete')}>Delete chats</Button>
      </>
    )
  }
  const other = (action: EpicCleanupAction): boolean => busy !== null && busy !== action
  return (
    <>
      <Button onClick={() => run('keep')} busy={busy === 'keep'} disabled={other('keep')}>Keep</Button>
      <Button variant="danger" onClick={() => setStep({ kind: 'confirm-delete' })} disabled={busy !== null}>Delete…</Button>
      <Button variant="primary" onClick={() => run('archive')} busy={busy === 'archive'} disabled={other('archive')}>Archive</Button>
    </>
  )
}

function ChatList({ chats, errors }: { chats: EpicCleanupPrompt['chats']; errors: Map<string, string> | null }): JSX.Element {
  return (
    <ul className="epic-cleanup-chats" aria-label="Agent chats">
      {chats.map(chat => {
        const error = errors?.get(chat.id)
        return (
          <li key={chat.id} className="epic-cleanup-chat" data-failed={error === undefined ? undefined : 'true'}>
            <span className="epic-cleanup-chat-title">{chat.title}</span>
            <span className="epic-cleanup-chat-role">{AGENT_ROLES.find(info => info.role === chat.role)?.roleLine ?? chat.role.charAt(0).toUpperCase() + chat.role.slice(1)}</span>
            {error === undefined ? null : <span className="epic-cleanup-chat-error" role="alert">{error}</span>}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Asked once when an epic completes: archive, delete (after a confirming step) or keep the agent chats that worked on
 * it. Closing the dialog keeps them, like Keep. A chat that could not be archived or deleted is shown with its error;
 * a refused request shows why. Every step can be closed, so the prompt never holds the window.
 */
export function EpicCleanupDialog(props: EpicCleanupDialogProps): JSX.Element {
  const { prompt, onDone } = props
  const [step, setStep] = useState<Step>({ kind: 'choose' })
  const { busy, run } = useCleanupRun(props, setStep)
  const close = (): void => {
    if (busy !== null) return
    if (step.kind === 'failed' || step.kind === 'refused') onDone()
    else if (step.kind === 'confirm-delete') setStep({ kind: 'choose' })
    else void run('keep')
  }
  const errors = step.kind === 'failed' ? step.errors : null
  const { title, description } = stepText(step, prompt)
  return (
    <Dialog title={title} description={description} onClose={close}
      actions={<StepActions step={step} busy={busy} run={action => void run(action)} setStep={setStep} onDone={onDone} />}>
      <ChatList chats={errors === null ? prompt.chats : prompt.chats.filter(chat => errors.has(chat.id))} errors={errors} />
      {step.kind === 'refused' ? <p className="epic-cleanup-problem" role="alert">{step.message}</p> : null}
    </Dialog>
  )
}
