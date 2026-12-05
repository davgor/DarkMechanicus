/**
 * The physical-ESC kill decision, kept apart from the hook helper (`escHook.ts`) so it is tested on its own. A key-down
 * of Escape that the low-level keyboard hook did not flag as injected is a person's hand on the keyboard: it ends
 * desktop control. Anything else passes through: an injected Escape (`LLKHF_INJECTED`, or the lower-integrity
 * `LLKHF_LOWER_IL_INJECTED`: the agent's own `SendInput`, OMP computer use or any other synthetic source), a key-up and
 * every other key. Ported from the DM-1042 spike (`scripts/spike/desktop/escDecision.mjs`).
 */

/** Windows virtual-key code of Escape. */
export const VK_ESCAPE = 0x1b

/**
 * One hook event. `key` is the DOM-style name (`"Escape"`) or `vk` the virtual-key code; `injected` is the
 * `LLKHF_INJECTED` bit and `lowerIl` the `LLKHF_LOWER_IL_INJECTED` bit; `down` is false only for a key-up.
 */
interface EscKeyEvent {
  key?: string
  vk?: number
  injected?: boolean
  lowerIl?: boolean
  down?: boolean
}

/**
 * Whether this event ends desktop control. A missing `injected` flag counts as injected: unknown provenance never
 * kills.
 */
export function shouldKill({ key, vk, injected, lowerIl, down = true }: EscKeyEvent): boolean {
  const escape = key === 'Escape' || vk === VK_ESCAPE
  return escape && down === true && injected === false && lowerIl !== true
}
