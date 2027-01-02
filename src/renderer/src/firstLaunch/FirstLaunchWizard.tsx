import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { AgentsModel } from '../agents/useAgents'
import { Button } from '../components/Button'
import { classNames } from '../components/classNames'
import { Icon } from '../components/Icon'
import { useGithub } from '../github/GithubAccount'
import { AgentsStep } from './AgentsStep'
import { useAgentDetection } from './useAgentDetection'
import './firstLaunch.css'

interface FirstLaunchWizardProps {
  agents: AgentsModel
  /** A folder is tracked already, so setup can end without adding another. */
  hasFolders: boolean
  /** Opens the folder picker; settles once it is answered. Tracking a folder leaves the wizard, a cancelled picker does not. */
  onTrack(mode?: 'forge-world'): Promise<void>
  onClone(mode?: 'forge-world'): void
  /** Absent when this build cannot create Forge Worlds. */
  onCreateForgeWorld?(): void
  onFinish(state: 'done' | 'skipped'): void
}

const STEPS = ['Agents', 'GitHub', 'First folder'] as const

function StepList({ current }: { current: number }): JSX.Element {
  return (
    <ol className="stepper" aria-label="First-launch steps">
      {STEPS.map((label, index) => (
        <li
          key={label}
          className={classNames('step', index < current ? 'is-done' : index === current ? 'is-active' : 'is-todo')}
          aria-current={index === current ? 'step' : undefined}
        >
          <span className="step-dot">{index < current ? <Icon name="check" size={12} strokeWidth={2} /> : index + 1}</span>
          <span>{label}</span>
        </li>
      ))}
    </ol>
  )
}

/** A step's panel. Its heading takes focus when the step opens, so the keyboard and a screen reader start there. */
function Step({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  return (
    <section className="first-launch-step" aria-label={title}>
      <h2 ref={heading} className="first-launch-title" tabIndex={-1}>{title}</h2>
      {children}
    </section>
  )
}

function GithubState(): JSX.Element {
  const { account, loaded, openSignIn } = useGithub()
  if (!loaded) return <p className="note" role="status">Checking the GitHub account…</p>
  if (account !== null) {
    return (
      <p className="agent-card-state tone-ok">
        <Icon name="check" size={14} />
        <span>{`Signed in as @${account.login}`}</span>
      </p>
    )
  }
  return (
    <div className="button-row">
      <Button variant="primary" icon="github" onClick={openSignIn}>
        Sign in to GitHub
      </Button>
    </div>
  )
}

function GithubStep(): JSX.Element {
  return (
    <>
      <p className="lede">
        Signing in lets you clone your repositories, push branches and open pull requests from here. It is optional, and
        uses this computer’s GitHub CLI login (<code>gh</code>). You can sign in later from the sidebar.
      </p>
      <GithubState />
    </>
  )
}

type FolderStepProps = Pick<FirstLaunchWizardProps, 'onTrack' | 'onClone' | 'onCreateForgeWorld'>

function FolderStep({ onTrack, onClone, onCreateForgeWorld }: FolderStepProps): JSX.Element {
  /** The folder picker is open, so a second press cannot open another. */
  const [picking, setPicking] = useState(false)
  const track = (mode?: 'forge-world'): void => {
    setPicking(true)
    void onTrack(mode).finally(() => setPicking(false))
  }
  return (
    <>
      <p className="lede">
        Dark Mechanicus keeps plans, tickets and run history with your repositories. Pick the first one to work on; its
        own setup opens next.
      </p>
      <div className="button-row">
        <Button variant="primary" icon="plus" disabled={picking} onClick={() => track()}>
          Choose folder
        </Button>
        <Button icon="download" disabled={picking} onClick={() => onClone()}>
          Clone repository
        </Button>
      </div>
      <div className="first-launch-forge" role="group" aria-label="Add a Forge World">
        <h3 className="card-subtitle">Or add a Forge World</h3>
        <p className="note">A Forge World is one folder that plans work across several repositories.</p>
        <div className="button-row">
          {onCreateForgeWorld ? <Button disabled={picking} onClick={() => onCreateForgeWorld()}>Create a Forge World</Button> : null}
          <Button disabled={picking} onClick={() => track('forge-world')}>Add existing Forge World</Button>
          <Button disabled={picking} onClick={() => onClone('forge-world')}>Clone a Forge World</Button>
        </div>
      </div>
    </>
  )
}

/** Setup of a new profile: agents, GitHub, first folder. Every step is optional, and the search for agents goes on across steps. */
export function FirstLaunchWizard(props: FirstLaunchWizardProps): JSX.Element {
  const [step, setStep] = useState(0)
  const { detection, lookAgain } = useAgentDetection()
  const last = step === STEPS.length - 1
  return (
    <div className="home agent-pane first-launch">
      <header className="home-header">
        <div>
          <span className="eyebrow">FIRST LAUNCH</span>
          <h1 className="display">Set up Dark Mechanicus</h1>
        </div>
      </header>
      <StepList current={step} />
      <Step key={step} title={STEPS[step] ?? STEPS[0]}>
        {step === 0 ? <AgentsStep agents={props.agents} detection={detection} onLookAgain={lookAgain} /> : null}
        {step === 1 ? <GithubStep /> : null}
        {last ? <FolderStep onTrack={props.onTrack} onClone={props.onClone} onCreateForgeWorld={props.onCreateForgeWorld} /> : null}
      </Step>
      <footer className="first-launch-actions">
        {step > 0 ? <Button onClick={() => setStep(step - 1)}>Back</Button> : null}
        {last ? null : <Button variant="primary" onClick={() => setStep(step + 1)}>Next</Button>}
        {last && props.hasFolders ? <Button variant="primary" onClick={() => props.onFinish('done')}>Finish</Button> : null}
        <Button variant="ghost" className="first-launch-skip" onClick={() => props.onFinish('skipped')}>Skip setup</Button>
      </footer>
    </div>
  )
}
