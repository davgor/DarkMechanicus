import { useId, useState } from 'react'
import type { TrackedFolderView } from '../../../shared/desktop/api'
import { GAME_AGENT_SURFACES, gameEngineLabel, gameEngineName, hasGamedevPackSkills } from '../../../shared/domain/gamedev'
import type { GameDetection, GamedevProjectView, GamedevSetting, ProjectView } from '../../../shared/domain/views'
import { runCommand } from '../api/dm'
import { useToasts } from '../app/toasts'
import { useResource, type Resource } from '../app/useResource'

const MODES = [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']] as const

function Detection({ detected }: { detected: GameDetection | null }): JSX.Element {
  if (detected === null) return <p className="note">Not detected</p>
  const { engine, signal, confidence } = detected
  const surface = GAME_AGENT_SURFACES[engine]
  return (
    <>
      <p className="note">Video game: {gameEngineLabel(detected)} ({signal})</p>
      {surface && <p className="note">Agent surface: {surface.name}</p>}
      {surface?.connection && <p className="note">Connection available: {surface.name}</p>}
      {!hasGamedevPackSkills(engine) && <p className="note">No pack skills for this engine.</p>}
      {confidence === 'low' && <p className="note">Low confidence: {gameEngineName(engine)} dependency; set Off if this is not a game.</p>}
    </>
  )
}

interface OverrideProps {
  gamedev: GamedevProjectView
  repo?: string
  busy: boolean
  onChange(setting: GamedevSetting, repo?: string): void
}

function Override({ gamedev, repo, busy, onChange }: OverrideProps): JSX.Element {
  const id = useId()
  return (
    <>
      <Detection detected={gamedev.detected} />
      <fieldset className="gamedev-modes" aria-label={repo === undefined ? 'Gamedev skills override' : `${repo} gamedev skills override`} disabled={busy}>
        {MODES.map(([setting, label]) => (
          <label key={setting} className="note">
            <input type="radio" name={id} value={setting} checked={gamedev.setting === setting} onChange={() => onChange(setting, repo)} />
            {label}
          </label>
        ))}
      </fieldset>
    </>
  )
}

interface CardProps {
  folder: TrackedFolderView
  project: Resource<ProjectView>
  onSaved(project: ProjectView): void
}

/** Detection is independent of the override, and the selected mode always comes from the stored project view. */
export function GamedevCard({ folder, project, onSaved }: CardProps): JSX.Element | null {
  const toasts = useToasts()
  const version = useResource({
    key: 'gamedev-pack-version', version: 0,
    load: () => window.dm.getGamedevPackVersion(), onError: toasts.reportError
  })
  const [busy, setBusy] = useState(false)
  const save = async (setting: GamedevSetting, repo?: string): Promise<void> => {
    setBusy(true)
    try {
      onSaved(await runCommand(folder.path, 'setGamedevSkills', repo === undefined ? { setting } : { setting, repo }))
    } catch (error) {
      toasts.reportError(error)
    } finally {
      setBusy(false)
    }
  }
  if (project.status === 'loading') return null
  return (
    <section className="card gamedev-card" aria-label="Gamedev">
      <h2 className="card-title">Gamedev</h2>
      {version.status === 'ready' && version.value !== null && <p className="note">gamedev skills {version.value}</p>}
      {project.status === 'error' ? <p className="muted is-error">Could not read gamedev settings.</p> : (
        project.value.repositories === null ? <Override gamedev={project.value.gamedev} busy={busy} onChange={save} /> : (
          project.value.repositories.length === 0 ? <p className="note">No repositories to detect.</p> : (
            <ul className="branch-epics">
              {project.value.repositories.map((repo) => (
                <li key={repo.name} className="branch-epic">
                  <div className="branch-epic-meta">
                    <span className="branch-epic-title">{repo.name}</span>
                    {repo.missing && <span className="pill pill-failed">Missing</span>}
                  </div>
                  <Override gamedev={repo.gamedev} repo={repo.name} busy={busy} onChange={save} />
                </li>
              ))}
            </ul>
          )
        )
      )}
    </section>
  )
}
