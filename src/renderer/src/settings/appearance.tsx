/**
 * The Appearance settings as the renderer shares them: `AppearanceProvider` (mounted once by the app) reads main's
 * value through `window.dm.settings.getAppearance` and keeps it for every Agent surface; a save through `save` goes to
 * main, which validates it, and main's answer replaces the shared value, so every open chat switches at once.
 *
 * Without a provider (a chat rendered on its own, as in the previews and the component tests) the backdrop is the
 * default, Antics. While the provider is still reading main's value the backdrop is `null`: a surface mounts no stage
 * and paints no gradient until it is known, so a person who chose Gradient never loads the scene.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { CommandResult } from '../../../shared/desktop/api'
import { DEFAULT_APPEARANCE_SETTINGS, type AppearanceSettings, type Backdrop } from '../../../shared/desktop/appearanceSettings'
import { CommandError, errorMessage } from '../api/dm'

type AppearanceLoad = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'loaded'; settings: AppearanceSettings }

interface AppearanceContextValue {
  load: AppearanceLoad
  retry(): void
  /** Saves `next` through main; on success every surface reading `useBackdrop` switches to it. */
  save(next: AppearanceSettings): Promise<CommandResult<AppearanceSettings>>
}

const AppearanceContext = createContext<AppearanceContextValue | null>(null)

/** Reads main's Appearance settings once, again on `retry` after a failure, and shares them below. */
export function AppearanceProvider({ children }: { children: ReactNode }): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const [load, setLoad] = useState<AppearanceLoad>({ kind: 'loading' })
  useEffect(() => {
    let live = true
    window.dm.settings
      .getAppearance()
      .then((result) => {
        if (!result.ok) throw new CommandError(result.error)
        if (live) setLoad({ kind: 'loaded', settings: result.data })
      })
      .catch((error: unknown) => {
        if (live) setLoad({ kind: 'failed', message: errorMessage(error) })
      })
    return () => {
      live = false
    }
  }, [attempt])
  const retry = useCallback((): void => {
    setLoad({ kind: 'loading' })
    setAttempt((count) => count + 1)
  }, [])
  const save = useCallback(async (next: AppearanceSettings): Promise<CommandResult<AppearanceSettings>> => {
    const result = await window.dm.settings.setAppearance(next)
    if (result.ok) setLoad({ kind: 'loaded', settings: result.data })
    return result
  }, [])
  const value = useMemo(() => ({ load, retry, save }), [load, retry, save])
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>
}

/** The shared Appearance settings state; throws outside an `AppearanceProvider` (the Settings form needs main's value). */
export function useAppearance(): AppearanceContextValue {
  const value = useContext(AppearanceContext)
  if (value === null) throw new Error('useAppearance must be used inside an AppearanceProvider')
  return value
}

/**
 * Whether private details are hidden. True as well while main's value is being read or could not be, since it may say
 * so; false without a provider.
 */
export function useHidesPrivateDetails(): boolean {
  const value = useContext(AppearanceContext)
  if (value === null) return DEFAULT_APPEARANCE_SETTINGS.privateDetails
  return value.load.kind !== 'loaded' || value.load.settings.privateDetails
}

/**
 * What an Agent surface draws behind its glass: the saved backdrop, the default (Antics) without a provider or when
 * main's value could not be read, and `null` while it is being read.
 */
export function useBackdrop(): Backdrop | null {
  const value = useContext(AppearanceContext)
  if (value === null) return DEFAULT_APPEARANCE_SETTINGS.backdrop
  switch (value.load.kind) {
    case 'loading':
      return null
    case 'failed':
      return DEFAULT_APPEARANCE_SETTINGS.backdrop
    case 'loaded':
      return value.load.settings.backdrop
  }
}
