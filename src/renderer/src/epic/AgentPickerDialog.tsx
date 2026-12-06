/**
 * The Lexmechanic plans with the epic, Artis opens a studio associated with it, and the Magos opens Start run.
 * The connected agent picked for the Lexmechanic and Artis shares one catalog model and effort choice.
 */
import './epicAgentPanel.css'
import { useState, type ReactNode } from 'react'
import { pickChatAgent } from '../../../shared/agents/pickChatAgent'
import type { AgentId } from '../../../shared/desktop/api'
import { AgentRolePicker } from '../agentRoles/AgentRolePicker'
import type { AgentRole } from '../agentRoles/agentRoles'
import type { StartingModel } from '../agents/ChatDialogs'
import { CatalogModelChoice } from '../agents/NewChatFields'
import { errorMessage } from '../api/dm'
import { Dialog } from '../components/Dialog'
import { runLocks, startRunBlocker, type StartRunBlocker } from './headerView'
import type { WorkspaceHandle } from './useWorkspace'

/** The Magos card's reason for each way the header's Start run is withheld. */
const MAGOS_BLOCKED: Record<StartRunBlocker, string> = {
  completed: 'The epic is complete',
  no_plan: 'Save the plan first',
  draft_view: 'View the saved plan to start a run',
  active_run: 'A run is active; its Magos is in the list',
  open_transfer: 'A Linear transfer is open'
}

/** Why the Magos cannot start now: exactly when the header withholds Start run. None when it can. */
function disabledRoles(ws: WorkspaceHandle): Partial<Record<AgentRole, string>> {
  const blocker = startRunBlocker({ epic: ws.data.epic, view: ws.state.view, ...runLocks(ws.data) })
  return blocker === null ? {} : { orchestrator: MAGOS_BLOCKED[blocker] }
}

interface PickerModel {
  agent: AgentId | null
  skitarii: AgentId | null
  model: string | null
  thinking: StartingModel['thinking']
  choose(model: string | null, thinking: StartingModel['thinking']): void
  request: { model?: string; thinking?: NonNullable<StartingModel['thinking']> }
}

/** The model and effort are forgotten when the picked agent changes. */
function usePickerModel(ws: WorkspaceHandle): PickerModel {
  const { agents, statuses } = ws.orchestration
  const picked = pickChatAgent(agents, statuses)?.agentId ?? null
  const skitarii = agents.find((agent) => agent.id === picked && agent.kind === 'omp')?.id ?? null
  const [chosen, setChosen] = useState<StartingModel & { agent: AgentId | null }>({ agent: null, model: null, thinking: null })
  const { model, thinking } = chosen.agent !== null && chosen.agent === skitarii ? chosen : { model: null, thinking: null }
  return {
    agent: picked, skitarii, model, thinking,
    choose: (next, level) => setChosen({ agent: skitarii, model: next, thinking: level }),
    request: { ...(model === null ? {} : { model }), ...(thinking === null ? {} : { thinking }) }
  }
}

function startEpicChat(ws: WorkspaceHandle, options: PickerModel['request'], studioAgent: AgentId | null) {
  const request = { folder: ws.folder.path, epicId: ws.epicId, ...options }
  return studioAgent === null
    ? window.dm.chats.startPlanner(request)
    : window.dm.chats.startArtis({ ...request, agent: studioAgent })
}

/** Starts the selected role; a refusal stays visible on the picker. */
export function EpicRolePicker({ ws, onStarted }: { ws: WorkspaceHandle; onStarted?(): void }): JSX.Element {
  const [starting, setStarting] = useState<'planner' | 'artist' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const picked = usePickerModel(ws)
  async function start(role: 'planner' | 'artist'): Promise<void> {
    const studioAgent = role === 'artist' ? picked.agent : null
    if (role === 'artist' && studioAgent === null) {
      setProblem('Connect and sign in to an agent before starting Artis.')
      return
    }
    setStarting(role)
    setProblem(null)
    try {
      const result = await startEpicChat(ws, picked.request, studioAgent)
      if (!result.ok) {
        // A `no_agent` refusal carries main's sign-in prompt text.
        setProblem(result.error.message)
        return
      }
      setProblem(result.data.problem)
      if (result.data.chat !== null) {
        ws.dispatch({ type: 'select_agent', chatId: result.data.chat.id })
        await ws.orchestration.onChatsChanged()
        if (result.data.problem === null) onStarted?.()
      }
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setStarting(null)
    }
  }
  const choose = (role: AgentRole): void => {
    if (starting !== null) return
    if (role !== 'orchestrator') {
      void start(role)
      return
    }
    ws.openStartRun()
    onStarted?.()
  }
  return (
    <div className="eap-picker">
      <AgentRolePicker onChoose={choose} disabled={disabledRoles(ws)} />
      {picked.skitarii !== null && <CatalogModelChoice folder={ws.folder.path} agent={picked.skitarii} label="Lexmechanic and Artis model"
        model={picked.model} thinking={picked.thinking} onChange={picked.choose} />}
      {starting !== null && <p role="status" className="ew-muted">Starting {starting === 'artist' ? 'Artis' : 'the Lexmechanic'}…</p>}
      {problem !== null && <p role="alert" className="ew-notice-error">{problem}</p>}
    </div>
  )
}

/**
 * The role picker in a dialog, for starting another of the epic's agents; Escape or a backdrop press closes it.
 * `children` follow the cards (the tab strip's Reopen list).
 */
export function AgentPickerDialog({ ws, onClose, children }: { ws: WorkspaceHandle; onClose(): void; children?: ReactNode }): JSX.Element {
  return (
    <Dialog title="Start an agent" description="The Magos runs the epic, the Lexmechanic plans it, and Artis opens a modelling studio." onClose={onClose}>
      <EpicRolePicker ws={ws} onStarted={onClose} />
      {children}
    </Dialog>
  )
}
