# 0012 — Desktop control for Skitarii GUI chats

- **Status:** accepted
- **Date:** 2026-12-05

(Numbered 0012 because 0010 and 0011 were already taken by `0010-antics-art.md` and `0011-codex-gui-chats.md`.)

## Context

The person wanted a Skitarii GUI chat to be able to take total control of the Windows desktop: the mouse, keyboard and
screen, as Codex can. They accepted on 2026-11-26 that this can damage the machine, and asked for three things in
return: they must always see that control is on, they must be able to end it at once, and an agent in control must
never be able to answer for them in Dark Mechanicus. The backend and overlay were probed in Sprint 5
([`desktop-control-backend.md`](../reports/desktop-control-backend.md), DM-1041;
[`desktop-control-overlay.md`](../reports/desktop-control-overlay.md), DM-1042), the design is
[`design/desktop-control.md`](../design/desktop-control.md) (DM-1043), the open backend facts were settled with the
real omp ([`desktop-control-live-facts.md`](../reports/desktop-control-live-facts.md), DM-1154), and Sprint 8 built
it (DM-1155 to DM-1169).

## Decision

- **Backend: OMP's built-in computer use, turned on per launch by main.** The person turns **Desktop control** on for
  one Skitarii GUI chat on Windows and confirms in one native dialog. Main relaunches the chat's session with a
  computer-use config overlay and a per-chat `TEMP`. Control is on only once OMP reports `Computer use: enabled` and
  its system prompt carries the computer prelude (a string or, from OMP 18.20.2, an array). It is never resumed on:
  every later launch writes the default overlay. DM never sets `tools.approval`.
- **One owner per desktop, across every DM instance.** The ESC hook helper holds the named mutex
  `Local\DarkMechanicus.DesktopControl`; every instance reads it through its mutex probe and pushes
  `desktop_control_elsewhere` so windows without the owner chat show the lock note too. A silent probe reads as held.
- **Visible signal: a border and a note on every display, drawn by main.** A 4 px red border and the note "A Skitarii
  agent is controlling the desktop", exactly the person's words, **with no Esc hint**. **Content protection is off**:
  the unprotected border is the one proven visible to the person over RDP, and the cost is only that the agent sees
  the border in its screenshots. A lost overlay (hidden, minimized, moved, destroyed) ends control.
- **One kill, every path, supervisor-first.** Physical Esc (a non-injected key-down seen by a low-level hook), the
  header's **Stop desktop control**, chat stop or delete, untrack, agent removal, quit, and every fail-closed reason
  (hook exited, lost heartbeat or ping, lost overlay, unconfirmed status) call one `endDesktopControl`: the overlay
  closes and the forced kill starts in the same step. The force stop terminates the GUI job's supervisor first
  (`KILL_ON_JOB_CLOSE` ends the tree in about 4–6 ms) and keeps `taskkill /t /f` as the follow-up, because the
  `taskkill` route alone took 100–114 ms (DM-1154 fact 3). The lock lifts only after the tree is gone.
- **Human-only controls are locked while control is on, in every DM window.** Main refuses them with
  `desktop_control_active`. **Allow is locked in every chat, the owner's included.** Beyond the design's list, these
  are locked too: Forge World convert and restore, Telegram pairing and enable, cult start, resume, raise cap, delete
  and approve petition, transfer chat, the Claude Code connection, and saving a planner create.
- **Text in the person's voice to other chats is refused, not tagged.** Sending to or answering another chat, and the
  board writes made in the person's voice, are refused while control is on. `VOICE_COMMANDS` covers, beyond the
  design, `setDeliveryStandards`, `standardizeProjectWork`, `createEpic`, `createCorrections`, `rejectAttempt`,
  `decideSavePermission` and `setDefinitionOfDone`.
- **The Magos arbiter never decides the owner chat's prompts or computer use**; they go to the person.
- **Screenshots stay in the chat.** OMP's `omp-computer-*.png` files land in the chat's own `computer` folder (its
  launch `TEMP`), are shown inline as tool images of the running `eval`, and the folder is deleted when control ends
  and swept at every start.
- **Bounds are measured from the trigger reaching DM.** The e2e times Stop from the click's arrival in the page and
  reports the `SendInput` delivery separately.

## Consequences

- Measured as built: Stop from the page's arrival, overlay gone 5.7 ms and tree ended 9.4 ms (e2e, DM-1168);
  overlay-lost decided about 165 ms after the hide; crash cleanup within about 40 ms of main's exit; with real omp
  18.20.2, Stop ended the tree in 55 ms by main's clock (9.2 ms by the watch) and a DM crash left nothing running
  within 1 s ([`desktop-live-smoke.json`](../reports/desktop-live-smoke.json), DM-1169 run 2).
- The overlay is visibility, not containment, and the lock protects only DM's own windows: the agent can still do
  anything the person could in any other app. Input the agent queued before the kill can still land.
- Physical Esc on this host is proven by S5 (`esc-probe.mjs`, the person's press: kill 7.0 ms, overlay closed
  6.6 ms, tree ended 119.6 ms; one display, RDP; figures from the S5 checkpoint record as restated in the plan's exit
  criterion x13). The person's single press on the S8 release is recorded at the S8 checkpoint.
- Not proven, and stated as limits in the runbook: OMP's own Esc stop firing together with DM's (S5 ran DM's hook
  without OMP), multiple displays, elevated windows in front (UIPI hides keys from the hook), exclusive fullscreen
  and the secure desktop.
- A fresh instance reads the desktop as held until its mutex probe first reports, so a brief lock note can show at
  startup. A Dark Mechanicus older than this release is not lock-aware and does not see another instance's control.
- The verdict for every design-time UNPROVEN item is in the design's §10, and the as-built choices in its §11.
