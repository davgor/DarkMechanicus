/**
 * The Appearance settings as the renderer shares them: `AppearanceProvider` (mounted once by the app) reads main's
 * value through `window.dm.settings.getAppearance` and keeps it for every Agent surface; a save through `save` goes to
 * main, which validates it, and main's answer replaces the shared value, so every open chat switches at once. Each value
 * main answers is put on `<html>` (`app/applyTheme.ts`) before anything below reads it.
 *
 * A save is an update of the latest value main answered, and saves run one after another. So two saves started close
 * together both apply, whoever started them (a pick in Settings, Make your own, the Next theme command), and neither
 * writes back what the other changed.
 *
 * Without a provider (a chat rendered on its own, as in the previews and the component tests) the backdrop is the
 * default, Antics. While the provider is still reading main's value the backdrop is `null`: a surface mounts no stage
 * and paints no gradient until it is known, so a person who chose Gradient never loads the scene.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CommandResult } from '../../../shared/desktop/api'
import { DEFAULT_APPEARANCE_SETTINGS, type AppearanceSettings, type Backdrop } from '../../../shared/desktop/appearanceSettings'
import { CommandError, errorMessage } from '../api/dm'
import { applyTheme } from '../app/applyTheme'

type AppearanceLoad = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'loaded'; settings: AppearanceSettings }

/** What a save changes, given the latest value main answered. Answering `current` itself saves nothing. */
export type AppearanceUpdate = (current: AppearanceSettings) => AppearanceSettings

interface AppearanceContextValue {
  load: AppearanceLoad
  retry(): void
  /**
   * Saves `update` of the latest value through main, after every save started before it. On success the window wears
   * the answered theme and every surface reading `useBackdrop` switches to it. A refused or failed save changes nothing
   * and the saves behind it still run.
   */
  save(update: AppearanceUpdate): Promise<CommandResult<AppearanceSettings>>
}

const AppearanceContext = createContext<AppearanceContextValue | null>(null)

/** Reads main's Appearance settings once, again on `retry` after a failure, and shares them below. */
export function AppearanceProvider({ children }: { children: ReactNode }): JSX.Element {
  const [attempt, setAttempt] = useState(0)
  const [load, setLoad] = useState<AppearanceLoad>({ kind: 'loading' })
  /** The latest value main answered, which the next save in the queue is built from. */
  const answered = useRef<AppearanceSettings | null>(null)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const accept = useCallback((settings: AppearanceSettings): void => {
    answered.current = settings
    applyTheme(document.documentElement, settings)
    setLoad({ kind: 'loaded', settings })
  }, [])
  useEffect(() => {
    let live = true
    window.dm.settings
      .getAppearance()
      .then((result) => {
        if (!result.ok) throw new CommandError(result.error)
        if (live) accept(result.data)
      })
      .catch((error: unknown) => {
        if (!live) return
        applyTheme(document.documentElement, DEFAULT_APPEARANCE_SETTINGS)
        setLoad({ kind: 'failed', message: errorMessage(error) })
      })
    return () => {
      live = false
    }
  }, [attempt, accept])
  const retry = useCallback((): void => {
    setLoad({ kind: 'loading' })
    setAttempt((count) => count + 1)
  }, [])
  const save = useCallback((update: AppearanceUpdate): Promise<CommandResult<AppearanceSettings>> => {
    const saved = queue.current.then(async (): Promise<CommandResult<AppearanceSettings>> => {
      const current = answered.current
      if (current === null) throw new Error('The appearance settings have not been read yet.')
      const next = update(current)
      if (next === current) return { ok: true, data: current }
      const result = await window.dm.settings.setAppearance(next)
      if (result.ok) accept(result.data)
      return result
    })
    // The queue goes on whatever became of this save; its caller hears of a failure.
    queue.current = saved.catch(() => undefined)
    return saved
  }, [accept])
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

/** The worn theme's id, which changes after `<html>` took another theme: what painted from tokens in JavaScript reads them again. */
export function useWornTheme(): string {
  const load = useContext(AppearanceContext)?.load
  return load?.kind === 'loaded' ? load.settings.theme : DEFAULT_APPEARANCE_SETTINGS.theme
}
