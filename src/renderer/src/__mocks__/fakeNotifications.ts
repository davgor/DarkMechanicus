/**
 * `window.dm.notifications` for renderer tests: `navigate` delivers a target to every `onNavigate` listener, as main's
 * push would after the person clicks a notification.
 */
import type { NavigateTarget, NotificationsApi } from '../../../shared/desktop/notifications'

export class FakeNotifications implements NotificationsApi {
  private readonly listeners = new Set<(target: NavigateTarget) => void>()

  onNavigate(listener: (target: NavigateTarget) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  navigate(target: NavigateTarget): void {
    for (const listener of this.listeners) listener(target)
  }
}
