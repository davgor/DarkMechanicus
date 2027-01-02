import { useRef, useState } from 'react'
import type { AppearanceSettings } from '../../../shared/desktop/appearanceSettings'
import { errorMessage } from '../api/dm'
import { useLatest } from '../app/useLatest'
import { useToasts } from '../app/toasts'
import { useAppearance } from '../settings/appearance'

interface PrivateSwitch {
  /** The saved choice; null until the Appearance settings are read. */
  on: boolean | null
  saving: boolean
  flip(): void
}

const flipped = (current: AppearanceSettings): AppearanceSettings => ({ ...current, privateDetails: !current.privateDetails })

/**
 * The saved private-details switch. A flip made while another is saved waits for it, so none is lost; one that is not
 * saved changes nothing and says so, as the person may be about to share the screen.
 */
export function usePrivateSwitch(): PrivateSwitch {
  const { load, save } = useAppearance()
  const toasts = useToasts()
  const settings = load.kind === 'loaded' ? load.settings : null
  const latest = useLatest(settings)
  const queue = useRef(Promise.resolve())
  const [waiting, setWaiting] = useState(0)
  const saveFlip = async (): Promise<void> => {
    const current = latest.current
    if (current === null) return
    try {
      const result = await save(flipped(current))
      if (!result.ok) throw new Error(result.error.message)
      latest.current = result.data
    } catch (error) {
      const still = current.privateDetails ? 'Private details are still hidden' : 'Private details are NOT hidden'
      toasts.push('error', `${still}: the change was not saved. ${errorMessage(error)}`)
    }
  }
  const flip = (): void => {
    setWaiting((count) => count + 1)
    queue.current = queue.current.then(saveFlip).finally(() => setWaiting((count) => count - 1))
  }
  return { on: settings?.privateDetails ?? null, saving: waiting > 0, flip }
}
