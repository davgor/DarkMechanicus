import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import type { TelegramOptions, TelegramStatus } from '../../../shared/desktop/api'
import { Icon } from '../components/Icon'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'

export function Notifications(): JSX.Element {
  const [open, setOpen] = useState(false)
  return <>
    <div className="footer-line">
      <Icon name="bell" size={15} />
      <button type="button" className="footer-link" onClick={() => setOpen(true)}>Notifications</button>
    </div>
    {open && <Settings close={() => setOpen(false)} />}
  </>
}

const DEFAULT_OPTIONS: TelegramOptions = { preview: 'masked', events: { blocking: true, agent: true } }

/** `revision` moves when a save starts or ends; a refresh that crossed either may hold the old options and is dropped. */
function useTelegramStatus(onError: (message: string) => void, revision: RefObject<number>) {
  const [status, setStatus] = useState<TelegramStatus>()
  useEffect(() => {
    let active = true
    const refresh = async () => {
      try {
        const started = revision.current
        const next = await window.dm.telegramStatus()
        if (active && started === revision.current) setStatus(next)
      } catch { if (active) onError('Could not load notification settings.') }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 2000)
    return () => { active = false; clearInterval(timer) }
  }, [onError, revision])
  return [status, setStatus] as const
}

/** The status, and the options as the person last set them: a change still being saved wins over what main reports. */
function useTelegramOptions(onError: (message: string) => void) {
  const revision = useRef(0)
  const saving = useRef(0)
  const [pending, setPending] = useState<TelegramOptions>()
  const [status, setStatus] = useTelegramStatus(onError, revision)
  const stored = status ? { preview: status.preview, events: status.events } : DEFAULT_OPTIONS
  async function save(next: TelegramOptions): Promise<void> {
    setPending(next)
    onError('')
    saving.current += 1
    revision.current += 1
    try {
      await window.dm.setTelegramOptions(next)
      setStatus((current) => current && { ...current, ...next })
    } catch { onError('Could not save Telegram settings.') }
    finally {
      revision.current += 1
      saving.current -= 1
      if (saving.current === 0) setPending(undefined)
    }
  }
  return { status, setStatus, options: pending ?? stored, save }
}

function statusLabel(status?: TelegramStatus): string {
  if (status?.paired) return 'Recipient paired'
  return status?.configured ? 'Token configured, awaiting pairing' : 'Connect your bot to receive agent questions.'
}

function Settings({ close }: { close(): void }): JSX.Element {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { status, setStatus, options, save } = useTelegramOptions(setError)
  async function pair(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      setCode(await window.dm.pairTelegram())
      setStatus((current) => current && { ...current, configured: true, enabled: true, paired: false, issue: '' })
    } catch { setError('Could not configure Telegram. Check your token, network, and OS credential store.') }
    finally { setBusy(false) }
  }
  async function toggle(): Promise<void> {
    if (!status) return
    setBusy(true)
    setError('')
    try {
      await window.dm.setTelegramEnabled(!status.enabled)
      setStatus(await window.dm.telegramStatus())
    } catch { setError('Could not change Telegram notifications.') }
    finally { setBusy(false) }
  }
  const paired = status?.paired === true
  return <Dialog title="Notifications" description="Agents can reach you on Telegram when they need your answer and you are away from their conversation. Telegram also receives blocking events and agent notices."
    onClose={close} actions={<Button onClick={close}>Close</Button>}>
    <section aria-label="Telegram" className="telegram-settings">
      <TelegramSwitch status={status} busy={busy} onToggle={() => void toggle()} />
      {!paired && <p>Copy your BotFather token, then pair the bot with your private chat.</p>}
      <Button size="sm" busy={busy} onClick={() => void pair()}>{paired ? 'Pair another bot from clipboard' : 'Pair from clipboard'}</Button>
      {code && !paired && <p>Send <code>/start {code}</code> in your private bot chat within ten minutes.</p>}
      <TelegramChoices options={options} disabled={!paired} onChange={(next) => void save(next)} />
      {status?.issue && <p role="status">{status.issue}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  </Dialog>
}


function TelegramSwitch({ status, busy, onToggle }: {
  status: TelegramStatus | undefined
  busy: boolean
  onToggle(): void
}): JSX.Element {
  return <div className="telegram-channel">
        <div><h3>Telegram</h3><p role="status">{statusLabel(status)}</p></div>
        <button type="button" role="switch" aria-label="Telegram notifications" aria-checked={!!status?.enabled}
          className="telegram-switch" disabled={!status?.configured || busy} onClick={() => onToggle()} />
      </div>
}

const PREVIEWS = [
  { value: 'masked', label: 'Masked preview', hint: 'Folder, title, body and questions. Only Dark Mechanicus claim and grant tokens are masked; other text is sent as written.' },
  { value: 'generic', label: 'Generic only', hint: 'Only the kind of event, or that an agent needs your answer.' }
] as const

const EVENTS = [
  { key: 'blocking', label: 'Blocking events', hint: 'Checkpoint ready, run failed, retries exhausted, card ready for review.' },
  { key: 'agent', label: 'Agent notices', hint: 'Milestones an agent reports.' }
] as const

function TelegramChoices({ options, disabled, onChange }: {
  options: TelegramOptions
  disabled: boolean
  onChange(next: TelegramOptions): void
}): JSX.Element {
  const id = useId()
  return <>
    <fieldset className="telegram-choices" disabled={disabled}>
      <legend>Preview</legend>
      {PREVIEWS.map(({ value, label, hint }) => <div key={value}>
        <label><input type="radio" name={id} aria-describedby={id + value} checked={options.preview === value}
          onChange={() => onChange({ ...options, preview: value })} />{label}</label>
        <p id={id + value}>{hint}</p>
      </div>)}
    </fieldset>
    <fieldset className="telegram-choices" disabled={disabled}>
      <legend>Categories</legend>
      {EVENTS.map(({ key, label, hint }) => <div key={key}>
        <label><input type="checkbox" aria-describedby={id + key} checked={options.events[key]}
          onChange={(event) => onChange({ ...options, events: { ...options.events, [key]: event.target.checked } })} />{label}</label>
        <p id={id + key}>{hint}</p>
      </div>)}
    </fieldset>
  </>
}
