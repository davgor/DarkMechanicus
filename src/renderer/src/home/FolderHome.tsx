import { useState } from 'react'
import type { AgentView, TrackedFolderView } from '../../../shared/desktop/api'
import type { CreateEpicInput } from '../../../shared/domain/api'
import type { BoardImportView, EpicConflictChoice, EpicDetailView, ProjectView, RepositoryView, StorageStatusView } from '../../../shared/domain/views'
import { runCommand } from '../api/dm'
import type { EpicListState } from '../app/useEpicLists'
import { useToasts } from '../app/toasts'
import { useResource } from '../app/useResource'
import { Button } from '../components/Button'
import { BoardImportCard } from './BoardImportCard'
import { DefaultAgentCard } from './DefaultAgentCard'
import { BranchEpics } from './BranchEpics'
import { EpicBuckets } from './EpicBuckets'
import { GamedevCard } from './GamedevCard'
import { HistorySearch } from './HistorySearch'
import { GrantsCard } from './GrantsCard'
import { KnowledgeCard } from './KnowledgeCard'
import { McpCard } from './McpCard'
import { NewEpicDialog } from './NewEpicDialog'
import { RepositoriesCard } from './RepositoriesCard'
import { StorageCard } from './StorageCard'

interface FolderHomeProps {
  folder: TrackedFolderView
  /** The connected agents, offered as the folder's default agent. */
  agents: readonly AgentView[]
  list: EpicListState
  status: StorageStatusView | null
  busy: { flush: boolean; reconcile: boolean }
  onOpenEpic(epicId: string): void
  /** Resolves with the created epic, or null once the failure has been reported. */
  onCreateEpic(input: CreateEpicInput): Promise<EpicDetailView | null>
  onFlush(): void
  onReconcile(): void
  /** Keeps one side of an epic records conflict; settles once the outcome has been reported. */
  onResolveConflict(epicId: string, keep: EpicConflictChoice): Promise<void>
  /** Imports the folder's old-style board; resolves with the result, or null once a failure was reported. */
  onImportBoard(): Promise<BoardImportView | null>
  /** Opens the folder's Learnings (Knowledge → Learnings). */
  onOpenLearnings(): void
}

function ProjectCards({ folder }: { folder: TrackedFolderView }): JSX.Element {
  const toasts = useToasts()
  const loaded = useResource({
    key: folder.path, version: 0,
    load: () => runCommand(folder.path, 'getProject', undefined), onError: toasts.reportError
  })
  const [saved, setSaved] = useState<ProjectView | null>(null)
  const project = saved === null ? loaded : { status: 'ready' as const, value: saved }
  const repositoryCard = project.status !== 'ready' ? project
    : project.value.repositories === null ? { status: 'single' as const }
      : {
        status: 'ready' as const,
        repositories: project.value.repositories,
        onRescanned: (repositories: RepositoryView[]) => setSaved({ ...project.value, repositories })
      }
  return (
    <>
      <RepositoriesCard folder={folder} {...repositoryCard} />
      <GamedevCard folder={folder} project={project} onSaved={setSaved} />
    </>
  )
}

/**
 * An initialized folder with no epic open: its epics, history search, storage and MCP status, and
 * the import of an old-style board while the folder still has one.
 */
/** The side column: the board, storage, agent access and what other branches hold. */
function SecondaryColumn(props: FolderHomeProps & { titles: Readonly<Record<string, string>> }): JSX.Element {
  const { folder } = props
  return (
    <div className="home-secondary">
      <BoardImportCard
        folder={folder}
        version={props.list.epics.length}
        onImport={props.onImportBoard}
        onOpenEpic={props.onOpenEpic}
      />
      <ProjectCards key={folder.path} folder={folder} />
      <StorageCard
        forgeMember={!!folder.forgeParent}
        status={props.status}
        titles={props.titles}
        busy={props.busy}
        onFlush={props.onFlush}
        onReconcile={props.onReconcile}
        onResolveConflict={props.onResolveConflict}
      />
      <McpCard folder={folder} status={props.status} />
      <DefaultAgentCard folder={folder} agents={props.agents} />
      <KnowledgeCard folder={folder} onOpenLearnings={props.onOpenLearnings} />
      <GrantsCard folder={folder} />
      <BranchEpics folder={folder} />
    </div>
  )
}

export function FolderHome(props: FolderHomeProps): JSX.Element {
  const { folder } = props
  const [creating, setCreating] = useState(false)
  const titles = Object.fromEntries(props.list.epics.map((epic) => [epic.id, epic.title]))
  return (
    <div className="home">
      <div className="home-actions">
        <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
          New epic
        </Button>
      </div>
      <div className="home-grid">
        <div className="home-primary">
          <section className="home-section" aria-label="Epics">
            <EpicBuckets list={props.list} onOpenEpic={props.onOpenEpic} />
          </section>
          <HistorySearch folder={folder} onOpenEpic={props.onOpenEpic} />
        </div>
        <SecondaryColumn {...props} titles={titles} />
      </div>
      {creating ? (
        <NewEpicDialog
          onClose={() => setCreating(false)}
          onSubmit={async (input) => (await props.onCreateEpic(input)) !== null}
        />
      ) : null}
    </div>
  )
}
