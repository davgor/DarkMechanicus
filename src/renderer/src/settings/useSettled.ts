import { useEffect } from 'react'

/** Tells the Settings screen that a section stopped loading, so it can scroll to the section a link asked for. */
export function useSettled(loading: boolean, onSettled: (() => void) | undefined): void {
  useEffect(() => {
    if (!loading) onSettled?.()
  }, [loading, onSettled])
}
