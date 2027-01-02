/**
 * The comms pane at the Cult page's right: tabs for the Magos's interactive GUI chat (the default), the run's Pipeline
 * (`PipelinePanel`, live), a Job hunt cult's Jobs board (`JobBoard`, each group's count in the tab label) and one
 * closable, watch-only GUI chat per acolyte opened from the inspector. For an ended run (the latest, shown when none is
 * active) the Magos tab is still its interactive chat (a graceful end keeps the Magos open) and the Pipeline is not live. A
 * member's chat is read in its run's work folder, a tracked folder or a project-less cult's sanctum, which main resolves
 * for both, and its chat is read there through the same structured-chat IPC every GUI chat uses.
 */
import type { KeyboardEvent, ReactNode } from 'react'
import type { CultMemberDetail, CultRunDetail } from '../../../shared/cults/cultApi'
import type { CultAgent } from '../../../shared/cults/cult'
import type { Scheduler } from '../app/scheduler'
import { AgentChat } from '../agentChat/AgentChat'
import { Button } from '../components/Button'
import { classNames } from '../components/classNames'
import { JobBoard, JobsTabLabel } from './JobBoard'
import { PipelinePanel } from './PipelinePanel'
import { useMemberChat } from './useCultPage'

/** The comms tab shown: the Magos's, the Pipeline, a Job hunt's Jobs board, or a watched acolyte's by its chat id. */
export type CommsTab = { kind: 'magos' } | { kind: 'pipeline' } | { kind: 'jobs' } | { kind: 'watch'; chatId: string }

/** The host the cult's members run on, which also lists the models its Magos may switch to. */
interface CultHost { agent: CultAgent; name: string }

interface CommsProps {
  run: CultRunDetail | null
  /** A Job hunt cult: the Jobs tab follows the Pipeline. */
  jobHunt: boolean
  /** The acolytes whose watch tabs are open, in the order opened. */
  watched: readonly CultMemberDetail[]
  tab: CommsTab
  onTab(tab: CommsTab): void
  onCloseWatch(chatId: string): void
  host: CultHost
  scheduler: Scheduler
  /** Open epic on a Jobs export: the shell's navigation to that epic. */
  onOpenEpic?(folder: string, epicId: string): void
}

const tabKey = (tab: CommsTab): string => (tab.kind === 'watch' ? `watch:${tab.chatId}` : tab.kind)

/** Left and Right move between the tabs, as a tab list does. */
function arrowTo(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')]
  const at = tabs.indexOf(event.target as HTMLElement)
  if (at < 0) return
  const next = tabs[(at + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
  next?.focus()
  next?.click()
}

export function CultComms({ run, jobHunt, watched, tab, onTab, onCloseWatch, host, scheduler, onOpenEpic }: CommsProps): JSX.Element {
  // An ended run's Magos has left the run, but its chat is kept to talk with.
  const ended = run?.run.state === 'ended'
  const magos = run?.members.find((member) => member.role === 'magos' && (ended || member.leftAt === null)) ?? null
  const tabs: { tab: CommsTab; label: ReactNode; member?: CultMemberDetail }[] = [
    { tab: { kind: 'magos' }, label: magos?.displayName ?? 'Magos' },
    { tab: { kind: 'pipeline' }, label: 'Pipeline' },
    ...(jobHunt ? [{ tab: { kind: 'jobs' as const }, label: <JobsTabLabel jobs={run?.jobs ?? []} /> }] : []),
    ...watched.map((member) => ({ tab: { kind: 'watch' as const, chatId: member.chatId }, label: member.displayName, member }))
  ]
  const shown = tabKey(tab)
  return (
    <section className="cult-comms" aria-label="Comms">
      <div className="cult-comms-tabs" role="tablist" aria-label="Comms channels" onKeyDown={arrowTo}>
        {tabs.map((entry) => {
          const key = tabKey(entry.tab)
          return (
            <span key={key} className={classNames('cult-comms-tab', key === shown && 'is-active')}>
              <button type="button" role="tab" id={`cult-tab-${key}`} aria-selected={key === shown} tabIndex={key === shown ? 0 : -1}
                onClick={() => onTab(entry.tab)}>
                {entry.label}
                {entry.member === undefined ? null : <span className="badge cult-watch">watch only</span>}
              </button>
              {entry.member === undefined ? null : (
                <Button size="sm" variant="ghost" icon="close" aria-label={`Close ${entry.member.displayName}`} onClick={() => onCloseWatch(entry.member!.chatId)} />
              )}
            </span>
          )
        })}
      </div>
      <div className="cult-comms-body" role="tabpanel" aria-labelledby={`cult-tab-${shown}`}>
        <CommsBody run={run} magos={magos} tab={tab} host={host} scheduler={scheduler} onOpenEpic={onOpenEpic} />
      </div>
    </section>
  )
}

interface BodyProps {
  run: CultRunDetail | null
  magos: CultMemberDetail | null
  tab: CommsTab
  host: CultHost
  scheduler: Scheduler
}

function CommsBody({ run, magos, tab, host, scheduler, onOpenEpic }: BodyProps & Pick<CommsProps, 'onOpenEpic'>): JSX.Element {
  if (run === null) {
    const what = tab.kind === 'pipeline' ? 'see its pipeline' : tab.kind === 'jobs' ? 'see its job board' : 'talk to its Magos'
    return <p className="cult-empty-note">{`Start the cult to ${what}.`}</p>
  }
  if (tab.kind === 'pipeline') return <div className="cult-pipeline-slot" data-slot="pipeline"><PipelinePanel run={run} live={run.run.state === 'ended' ? null : scheduler} /></div>
  if (tab.kind === 'jobs') return <div className="cult-jobs-slot"><JobBoard key={run.run.id} runId={run.run.id} jobs={run.jobs} onOpenEpic={onOpenEpic} /></div>
  const member = tab.kind === 'watch' ? run.members.find((candidate) => candidate.chatId === tab.chatId) : magos
  if (member === undefined || member === null) return <p className="cult-empty-note">The Magos has not joined yet.</p>
  return <MemberChat key={member.chatId} folder={run.run.workDir} member={member} watchOnly={tab.kind === 'watch'} host={host} scheduler={scheduler} />
}

interface MemberChatProps {
  /** The run's work folder, where its member chats live. */
  folder: string
  member: CultMemberDetail
  watchOnly: boolean
  host: CultHost
  scheduler: Scheduler
}

const ROLE_LABEL: Record<CultMemberDetail['role'], string> = { magos: 'Magos', acolyte: 'Acolyte' }

/**
 * A member's GUI chat, headed by its name: the Magos's interactive one (its model chip and Agents rail, no Terminal
 * button: a cult member cannot switch surface), or an acolyte's watch-only one.
 */
function MemberChat({ folder, member, watchOnly, host, scheduler }: MemberChatProps): JSX.Element {
  const chat = useMemberChat(folder, member.chatId)
  if (chat.status === 'loading') return <p className="cult-empty-note" role="status">Opening chat…</p>
  if (chat.status === 'error') return <p className="cult-refusal" role="alert">{chat.message}</p>
  return <AgentChat folder={chat.value.folder} chatId={chat.value.id} agentLabel={member.displayName} agentChip={`${ROLE_LABEL[member.role]} · ${host.name}`}
    scheduler={scheduler} chat={chat.value} terminal={false} {...(watchOnly ? { watchOnly: true } : { modelCatalog: host.agent, rail: 'toggle' as const })} />
}
