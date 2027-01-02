/**
 * OS notifications. Main raises them (`src/main/notify/notifier.ts`) and, when the person clicks one, pushes where the
 * renderer should land on `notifications:navigate`. The renderer raises none.
 */
import { z } from 'zod'
import { chatIdSchema } from '../agents/chat'

export const NOTIFICATION_CHANNELS = {
  /** Push (main → renderer): a `NavigateTarget` after the person clicks a notification. */
  navigate: 'notifications:navigate'
} as const

const epicIdSchema = z.string().regex(/^ep_[0-9a-hjkmnp-tv-z]{26}$/)
const cardIdSchema = z.string().regex(/^kc_[0-9a-hjkmnp-tv-z]{26}$/)
const folderSchema = z.string().min(1)

/**
 * Where a clicked notification lands: a chat (optionally at a thread or prompt), an epic's checkpoint, an epic, a
 * Kanban card, or a folder.
 */
export const navigateTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('chat'),
    folder: folderSchema.nullable(),
    chatId: chatIdSchema,
    threadId: z.string().min(1).optional(),
    promptId: z.string().min(1).optional()
  }),
  z.strictObject({ kind: z.literal('checkpoint'), folder: folderSchema, epicId: epicIdSchema }),
  z.strictObject({ kind: z.literal('epic'), folder: folderSchema, epicId: epicIdSchema }),
  z.strictObject({ kind: z.literal('card'), folder: folderSchema, cardId: cardIdSchema }),
  z.strictObject({ kind: z.literal('folder'), folder: folderSchema })
])

export type NavigateTarget = z.infer<typeof navigateTargetSchema>

/**
 * `window.dm.notifications`: `onNavigate` receives where a clicked notification lands, each push validated and an
 * invalid one dropped. Returns its unsubscribe.
 */
export interface NotificationsApi {
  onNavigate(listener: (target: NavigateTarget) => void): () => void
}
