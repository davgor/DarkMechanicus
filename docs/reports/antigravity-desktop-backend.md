# Antigravity desktop-control backend (DM-1247)

Which backend gives an Antigravity (agy) chat desktop control on the person's Windows host, inside the Sprint 8 safety
envelope (single owner, red border, physical-ESC kill, lock; `docs/design/desktop-control.md`, read at
`origin/sprint/agent-gui-s8` 88d8e463)? agy's own tool list has no computer-use tool, so DM has to supply one through
bridge tools. This report records the bounded probe the ticket asks for, in its order, and changes no product code.

**Answer: K2, a Dark Mechanicus-owned C# helper, is GO and is the chosen backend.** K1 (OMP as a model-less actuator) is
NO-GO: omp 19.4.4 has no host request that runs `eval` code without a model turn. K3 and K4 are UNVERIFIED, because
live Antigravity turns are frozen for this epic (the account answers every prompt "service disabled … Terms of
Service"). **Live Antigravity turns used: 0** (cap 5).

| Question | Result | Where it is shown |
| --- | --- | --- |
| K1 OMP as actuator, zero model usage | **NO-GO** | [K1](#k1-omp-as-actuator-no-go), `antigravity-desktop-backend/k1-omp-zero-model.json` |
| K2 DM-owned C# helper | **GO** | [K2](#k2-dm-owned-c-helper-go), `antigravity-desktop-backend/k2-helper-probe.json`, `k2-fixture-after.png` |
| K3 an MCP image reaches the Antigravity model | **UNVERIFIED** (0 live turns; static evidence says agy forwards tool-result media) | [K3](#k3-images-from-an-mcp-tool-unverified) |
| K4 grounding: Flash and Neon click by coordinates | **UNVERIFIED** (0 live turns); the coordinate space the helper uses is fixed below | [K4](#k4-grounding-unverified) |
| K5 kill stops input within 150 ms | **GO** when main terminates the helper itself (8 ms); the `taskkill /T /F` route alone is at the bound (148 ms) | [K5](#k5-kill-go-with-the-helper-terminated-directly) |
| K6 Skitarii operator child chat | On paper only; not needed | [K6](#k6-a-skitarii-operator-child-chat-on-paper) |

## Host, time box and rules kept

| Item | Value |
| --- | --- |
| Host | Windows 11, one monitor 2560×1600 physical at 150 % (virtual screen 0,0 2560×1600), drawn |
| omp | `omp/19.4.4` (the Sprint 5 probes ran 18.20.2) |
| agy | `1.5.25` (`agy --version`); never updated, never run through Google's installer |
| Active work | about 45 minutes, 11:47Z–12:30Z, inside the 4-hour limit |
| Foreground slot | 12:05Z–12:20Z, announced by Skitarii mail to the four peers `dm_agent_peers` listed at 11:53Z; no reply arrived. Foreground input ran 12:05:44Z–12:05:54Z (K2) plus the K5 loops, which send only keys the hook swallows. The release mail at 12:06Z timed out in the dm CLI (the open tooling-latency incident) |
| Input targets | Only the probe's own fixture window, `scripts/spike/desktop/fixture.electron.cjs` titled `DM-1247 fixture`. Every helper input command refuses unless that window is in front, and a click also unless its point lies inside it |
| Global config | Not touched: no `omp config set`, no `agy mcp add`, no settings writes. OMP and agy ran from unique `%TEMP%\dm1247-*` roots that were deleted |
| Privacy | Whole-desktop PNGs were deleted as soon as their crop to the fixture's visible frame was written; the records keep only sizes and timings. Records hold no token, e-mail or `C:\Users` path |

The probe is `scripts/spike/antigravity/desktop.mjs` (`k1`, `k2`, `smoke`, `closing`) with the helper source
`scripts/spike/antigravity/desktopHelper.cs`. It reuses the Sprint 5 fixture, crop and hook
(`scripts/spike/desktop/fixture.mjs`, `escDecision.mjs`, `overlay/control.mjs`, `esc-hook.ps1`). After the recorded
run, `k2` was split into `runK2`/`endK2` for the lint limits (same calls in the same order), and two absolute paths in
`k2-helper-probe.json` (the crop path and the `fixtureCloseError` folder) were replaced by hand with a repository path
and `<TMP>`. In the K5 rows, `keysSent` counts every tagged key the hook saw since the run began, so route b's own
count is 77 − 43 = 34.

## K1 OMP as actuator: NO-GO

**Question.** Can main drive OMP's `computer` eval prelude from a model-less `omp --mode rpc-ui` launched with the
computer overlay, through a host request that executes eval code or a command path that does, with zero model usage?

**Observation.**

- The prelude is live in such a process: `/session info` answered `Computer use: enabled`, `Computer prelude: active`,
  `Computer settings: display=all, …`, and `get_state`'s system prompt carries ``The `computer` eval prelude is
  enabled.`` (`k1-omp-zero-model.json`).
- **No RPC command runs eval.** The RPC dispatch in omp 19.4.4's bundled source handles `bash` / `abort_bash` (user
  shell) but has no `eval`, `python` or `js` command. `prompt` goes through extension `input` handlers, then slash
  commands, then the agent; it has no `$` (user Python) route, which exists only in the interactive TUI
  (`handlePythonCommand`). `omp://rpc.md` lists no such command either.
- **No slash command runs eval.** The 55 non-skill commands the process advertised include `computer`, `session`,
  `tools` and `jobs`, and none runs code (`slashCommands` in the record).
- **User `bash` does not reach tools.** `eval --help` is the shell's own builtin, and `computer`, `ast_edit` and `lsp`
  are `command not found`: tool commands are mounted only in the agent's `bash` tool calls, never in RPC `bash`.
  `computer` is not an AgentTool at all (`omp://tools/computer.md`: "available only through enabled Eval runtimes"),
  and `eval` is an essential tool, so it is never mounted as a command.
- **Extensions cannot run eval without a model.** `ctx.invokeTool` exists only inside an extension tool's `execute`
  that shadows a built-in of the same name, which the model must call; command handlers and event handlers get no eval
  or prelude API (`omp://extensions.md` §2). Reaching the computer worker through `import.meta.require` of omp's
  internal bundle chunks would work only for one build (chunk names carry content hashes) and was rejected unprobed.
- Zero usage held: `get_session_stats` → `userMessages 0`, `assistantMessages 0`, `toolCalls 0`, every token count 0,
  `cost 0`. No free-text prompt was ever sent, so no model turn could start.

**Failing step:** the very first one. There is no host request that executes eval code, so no screenshot, element
click, typed text or key could be sent without a model turn. K1 is **NO-GO** for omp 19.4.4.

## K2 DM-owned C# helper: GO

**Build route (as `windowsAgentJob.ts` does).** `desktopHelper.cs` is compiled by Windows' own .NET Framework 4
`csc.exe` (the compiler `scripts/agentJobAssembly.mjs` uses; 70 ms, 14 336 bytes, references `System.Drawing`,
`UIAutomationClient`, `UIAutomationTypes`, `WindowsBase`). A PowerShell host started with `-EncodedCommand` reads the
assembly as a `DMA1` stdin frame, loads it from memory and runs `[DmDesktopHelper]::Run()`; nothing is loaded from a
writable folder. After the frame, stdin carries one JSON command per line and stdout one JSON reply per line. The
helper makes itself per-monitor DPI aware, so screenshots, UIA bounds and `SendInput` coordinates share one space:
physical pixels of the virtual screen. Start-up took 268 ms (310 ms in the smoke run).

**Fixture drive (run 12:05:44Z, `k2-helper-probe.json`).** Latencies are the helper's own time for the call and, in
brackets, the round trip from the probe over the pipes.

| Step | Call | Result | Latency |
| --- | --- | --- | --- |
| 1 | Whole-desktop screenshot, every monitor (`GetSystemMetrics` virtual screen, GDI `CopyFromScreen`, PNG save) | 2560×1600, one monitor; PNG deleted at once | 118.8 ms (119.2), of which capture 37 ms |
| 2 | UIA ControlView walk of the fixture HWND | 17 nodes; `Probe button` (`ControlType.Button`, 908,667 233×68) and `Probe input` (`ControlType.Edit`) found | 77.6 ms (77.9) |
| 3 | Click by accessibility element: UIA `InvokePattern` on `Probe button` | fixture `clicks=1`; no input, no foreground needed | 11.0 ms (11.8) |
| 4 | UIA `SetFocus` on `Probe input` | fixture in front (`foreground: true`) | 7.3 ms (7.6) |
| 5 | `SendInput` `KEYEVENTF_UNICODE` "hello" (fixture checked in front first) | fixture `text="hello"` | 2.7 ms (2.8) |
| 6 | Fresh whole-desktop screenshot, then the button centre in that frame, (1025, 701) | inside the 2560×1600 frame and inside the fixture's physical bounds 860,509 844×514 | 105.2 ms (105.5) |
| 7 | `SetCursorPos` + `SendInput` left down/up at (1025, 701) (fixture checked in front, point checked inside) | fixture `clicks=2` | 5.8 ms (6.0) |
| 8 | `SendInput` Escape down/up (fixture checked in front) | fixture logged `Escape` | 0.9 ms (1.1) |

**Read-back:** the fixture reads `clicks=2 text="hello" keys=h,e,l,l,o,Escape`
(`antigravity-desktop-backend/k2-fixture-after.png`, a desktop capture cropped to the fixture's visible frame). Every
key reached the page with `isTrusted: true`, as in Sprint 5: an app cannot tell injected keys from physical ones.

**The physical-ESC rule still holds.** The Sprint 5 low-level hook (`esc-hook.ps1`, the route Sprint 8's
`escHook.ts` productised) ran through the whole drive. It saw the helper's Escape down and up with
`injected: true`, `lowerIl: false`, `own: false`, and `shouldKill` (`escDecision.mjs`) returned `false` for both: an
injected Escape passes to the app and never ends control, while a physical one (`injected: false`) still kills. The
hook callback ran during the `SendInput` call itself (it was logged 0.5 ms before `SendInput` returned). The helper
tags its own input with `dwExtraInfo = 0x4448 << 48`, which the hook does not treat as its own tag, so the key is not
swallowed.

**Limits.** Typing and clicking need the target in front, as OMP's takeover did for Chromium windows; UIA `Invoke`
and `SetFocus` work without input. Only one monitor at 150 % was available, so multi-monitor and mixed DPI are
UNVERIFIED. The helper prototype parses only flat JSON and is a spike, not product code.

## K3 Images from an MCP tool: UNVERIFIED

**Question.** Does an MCP tool result with an image block reach the Antigravity model, so it can read a number that
exists only in the image? If not, can it read a PNG the tool saved, through `read_file`?

**Observation (zero turns).** No live turn was possible: every `session/prompt` on this account returns the "service
disabled … Terms of Service" refusal (`docs/reports/antigravity-integration.md`, `account_disabled` fixture), so the
throwaway tool could not be called by a model and neither model reply exists to quote. What can be shown without a
turn:

- agy 1.5.25's binary carries the MCP Go SDK content types (`mcp.ImageContent`, `mcp.AudioContent`,
  `mcp.ToolResultContent`), a tool-result content list (`McpServerToolResultContent` with `ContentList`,
  `StringResult` and `StructResult` variants) and codec functions named `mediaToFunctionResponseParts` (for both its
  `genaisdk` and `ccpa` model APIs). A per-model flag `requires_image_output_outside_function_responses` also exists.
  [INFERENCE] agy turns image blocks of a tool result into function-response parts for the model, or into a separate
  image part for models that need it outside the function response.
- ACP advertises `promptCapabilities.image: true` (`docs/reports/antigravity-acp.md`, D4), so images also travel the
  other way, from the client into a prompt.

**Fallback, recorded not tried:** the tool saves the PNG under the session's working folder and returns its path; the
model opens it with agy's file viewer. This also needs a live turn to verify.

**Result:** UNVERIFIED. Replies quoted: none (0 live turns). The tools ticket's first live check, once the account
works, is exactly this one: a throwaway tool returns a PNG of a random number and the model must state it.

## K4 Grounding: UNVERIFIED

**Question.** With a screenshot available, do a Flash-tier and a Neon-tier model each click a fixture button by
coordinates through a throwaway MCP tool, and which coordinate space and image size work?

**Observation.** No turn was possible (as K3), so neither model was asked and no reply exists to quote. What the probe
does fix is the space the backend speaks, so the tools ticket can state it to the model:

- The helper's screenshot is the virtual screen in **physical pixels** (here 2560×1600, origin 0,0), and a click takes
  a point in that same frame plus the frame's origin; UIA bounds are in the same space. The pixel click of K2 used
  exactly this round trip (frame point 1025,701 → screen point 1025,701, inside the fixture).
- [INFERENCE] Models downscale large images (OMP caps Claude images at 1280×896, B:173). The tool should return the
  image it actually sends together with `coordinateWidth`/`coordinateHeight` of the frame clicks are interpreted in,
  and main should scale the model's point back to physical pixels itself, as OMP's `screenshot()` does
  (`coordinateWidth/Height`, `omp://tools/computer.md`). A window crop (the fixture is 824×503) keeps detail without
  any scaling.

**Result:** UNVERIFIED for both tiers (the lowest Flash-tier slug in the catalog fixture is `gemini-4-hydrogen-low`,
the Neon tier `gemini-4-neon-low`).

## K5 Kill: GO with the helper terminated directly

**Question.** Does killing agy's process tree and the backend process stop further input, within the design's 150 ms
bound for the tree (D §6.2)?

**Observation (`k2-helper-probe.json` → `k5`).** Each looping helper sent VK 0xE8 (unassigned) every 10 ms, tagged for
the hook, which swallows it, so nothing reached any window; the hook kept listening 1 s after each end.

| Route | Decision → input source gone | Keys sent between decision and end | Keys after end |
| --- | --- | --- | --- |
| a. Node stand-in root (where an MCP bridge child would sit) → helper host, `taskkill /T /F` of the root (the product's `killProcessTree` route) | 148.1 ms (taskkill done), root exit 148.4 ms; helper gone | 10 | **0** |
| b. Helper host owned by main, `TerminateProcess` (`child.kill()`) | **8.0 ms** | 1 | **0** |
| c. Idle `agy acp` (`initialize` only, 0 turns; tree `agy.exe` + `conhost.exe`), `taskkill /T /F` | 140.3 ms (taskkill done), root exit 148.3 ms; 0 survivors | — (agy sends no input) | — |

**Result: GO**, on one condition: **main must terminate the helper process itself**, first, at the kill decision.
That stops all input in about 8 ms. agy never injects input itself (the backend does), so ending agy's tree is
cleanup that can follow in the same step. The `taskkill /T /F` route sits at 140–148 ms, right at the 150 ms bound,
and let up to 10 tagged keys through on the way, so it must not be the route that stops input. Sprint 8's measured
alternative applies to agy too [INFERENCE]: terminating the owned-job supervisor ends the whole tree in 3.7–5.5 ms
(`KILL_ON_JOB_CLOSE`, D §6.2).

## K6 A Skitarii operator child chat (on paper)

Had K1 and K2 both failed: the Antigravity chat would summon a Skitarii (OMP) child chat through this epic's
cross-host summon, and only that child would hold desktop control under the unchanged Sprint 8 route (computer
overlay, `/session info` confirmation, OMP's own `eval` prelude). The Antigravity model would describe goals in
messages and read back the child's text and screenshots.

- Gains: no new native code; Sprint 8's border, hook, lock and kill apply unchanged, since the controlling process is
  an OMP chat.
- Costs: every action is a second model turn in the OMP child (Sprint 5 needed about 23–26 s and about $0.08 for one
  short drive), so latency and spend double; grounding is the OMP model's, not the Antigravity model's; ownership,
  the lock and Stop belong to the child, so the parent's tree row and header have to mirror them; and an Antigravity
  chat could not act on its own screenshots.
- Not needed: K2 is GO.

## Chosen backend

**K2: a DM-owned C# helper, compiled once at build time and started by main through a PowerShell host that loads it
from memory, exposed to the Antigravity chat as DM bridge tools.** Main owns the helper, not agy: the helper is
started by main before agy is launched with control, it is reached through a main-owned pipe that only the
controlling chat's grant can use, and the kill terminates it first (8 ms). The Sprint 8 envelope applies unchanged:
the overlay and hook are up before the helper starts, the hook's injected flag keeps the agent's own Escape from
killing, and the one kill (D §6.3) ends the helper, then agy's tree.

## Discoveries outside this ticket

- **omp 19.4.4 changed `/computer status`.** It now answers `Usage: /computer [on|off]` / `Check status with /session
  info.` instead of `Computer use: enabled · prelude: active …`. Sprint 8's confirmation
  (`src/main/desktopControl/desktopControl.ts:296-301` at `origin/sprint/agent-gui-s8`) requires that prefix, so every
  Skitarii desktop-control enable on this OMP would end `status-unconfirmed`. `/session info` carries
  `Computer use: enabled` and `Computer prelude: active` on their own lines, and the `get_state` marker is unchanged
  (`k1-omp-zero-model.json`).
- **agy 1.5.25 carries its own computer use behind feature flags.** Its binary holds a `ComputerUse` tool type,
  "Computer Use Instructions", "key combo %s is blocked for computer use" and the flags `enable-agy-hub-cua-windows`,
  `-macos`, `-bg-input`, `-bg-passthrough`, `-ax-diff`, `-script-mode`, `-tray`. It is not in the tool list today, but
  a server-side flag could turn it on. agy would then drive the desktop outside DM's border, hook and lock. The wiring
  ticket should detect it (the session's tool list) and refuse or wrap it.

## File plan

Paths and symbols are against `origin/sprint/agent-gui-s8` (88d8e463), whose `src/main/desktopControl/` is not on main
yet, plus this sprint's Antigravity chat code.

### Tools ticket: the helper and the DM bridge tools

| Path | New or changed | Symbol | Test file |
| --- | --- | --- | --- |
| `src/main/desktopControl/desktopHelper.cs` | new (from `scripts/spike/antigravity/desktopHelper.cs`) | `DmDesktopHelper.Run()`: `screenshot` (virtual screen and one window), `uia`, `invoke`, `focus`, `click`, `type`, `key`, `quit`; foreground and inside-window refusals; own input tagged `0x4448 << 48` | `src/main/desktopControl/desktopHelper.real.test.ts` (Windows only: fixture read-back `clicks=2 text="hello"`, and the hook sees its Escape `injected: true`) |
| `scripts/desktopHelperAssembly.mjs` (+ `.d.mts`) | new | `compileDesktopHelperAssembly()`, `desktopHelperAssemblyDefine()` → `__DM_DESKTOP_HELPER_ASSEMBLY__` | `scripts/desktopHelperAssembly.test.mjs` (mirrors `scripts/agentJobAssembly.test.mjs`) |
| `electron.vite.config.ts`, `vitest.config.ts` | changed | add `desktopHelperAssemblyDefine()` to `define` | covered by the two tests above |
| `src/main/desktopControl/desktopHelper.ts` | new | `startDesktopHelper(): Promise<DesktopHelper>` (`request`, `pid`, `terminate()`), `desktopHelperLaunch(assembly)` (the `DMA1` frame, as `windowsAgentJob`) | `src/main/desktopControl/desktopHelper.test.ts` (framing, one reply per request, refusal codes, terminate) |
| `src/main/desktopControl/desktopActionServer.ts` | new | `createDesktopActionServer({ control, helper, sessions })`: the pipe server; serves only the chat `control.owner()` names; stores screenshots through `sessions.addComputerScreen` | `src/main/desktopControl/desktopActionServer.test.ts` |
| `src/core/desktop/desktopActionClient.ts` | new | `createDesktopActionClient()` over `DM_DESKTOP_CONTROL_PIPE` (as `browserClient.ts` over `DM_BROWSER_PIPE`) | `src/core/desktop/desktopActionClient.test.ts` |
| `src/core/commands/desktopActions.ts` | new | `desktopScreenshot`, `desktopUi`, `desktopInvoke`, `desktopClick`, `desktopType`, `desktopPress` | `src/core/commands/desktopActions.test.ts` |
| `src/core/commandSchemas.ts`, `src/core/commands/execution.ts` | changed | the six schemas (screenshot returns `coordinateWidth`/`coordinateHeight` and the frame origin) and their registrations | `npm run test:contracts` inventories |
| `src/core/authz.ts`, `src/core/commands/capabilities.ts` | changed | capability `desktop.drive`, held only by the controlling chat's grant | `src/core/authz.test.ts` |
| `src/mcp/tools/desktop.ts`, `src/mcp/server.ts` | new, changed | `desktop_screenshot` (returns an MCP `image` content block plus the frame size), `desktop_ui`, `desktop_invoke`, `desktop_click`, `desktop_type`, `desktop_press`; registered with `registerTools` | `src/mcp/tools/desktop.test.ts`, `src/mcp/server.test.ts` |

First live checks for this ticket once the account works: K3 (image to model, else the saved-file fallback) and K4
(Flash and Neon tiers click the fixture by coordinates).

### Wiring ticket: Antigravity chats under the Sprint 8 envelope

| Path | New or changed | Symbol | Test file |
| --- | --- | --- | --- |
| `src/main/desktopControl/desktopControl.ts` | changed | eligibility (line 195) admits an Antigravity GUI chat; for it the enable starts `startDesktopHelper` after the overlay and hook and before agy; `endDesktopControl` terminates the helper right after the overlay closes, then force-stops agy; the confirmation is the helper's `ready` plus agy's session. Also replace `COMPUTER_STATUS_ENABLED`'s `/computer status` check with `/session info` for omp 19.4.4 (discovery above) | `src/main/desktopControl/desktopControl.test.ts`, rig `src/main/desktopControl/__mocks__/desktopControlRig.ts` (Antigravity owner: helper terminated before the tree, 0 inputs after) |
| `src/main/agentChat/agentChatSessions.ts` | changed | `ComputerLaunch` gains the Antigravity variant (the pipe address); `assertComputerLaunch` admits it | `src/main/agentChat/agentChatSessions.test.ts` |
| `src/main/agentChat/agentChatLaunch.ts` | changed | the agy launch env carries `DM_DESKTOP_CONTROL_PIPE` only for the controlling launch, through the inherited environment, never a `mcpServers[].env` entry (DM-1216: those are stored in plaintext) | `src/main/agentChat/agentChatLaunch.test.ts` |
| `src/main/agentChat/acpProtocol.ts` | changed | refuse or flag a session whose tool list contains agy's own computer-use tool (discovery above) | `src/main/agentChat/acpProtocol.test.ts` |
| `src/main/desktop/bootstrap.ts` | changed | `createDesktopControl` deps get the helper factory and the action server | `src/main/desktop/bootstrap.test.ts` |
| `src/renderer/src/agentChat/AgentChat.tsx` | changed | show the Desktop control toggle on Antigravity GUI chats | `src/renderer/src/agentChat/AgentChat.test.tsx` |

Unchanged and reused: `escHook.ts` and `escDecision.ts` (the injected flag is proven for the helper's input),
`overlayWindows.ts`, `machineOwner.ts`, `lockClassification.ts`, `desktopScreens.ts` (screenshots stored the same way).

## Closing check

After the run, `node scripts/spike/antigravity/desktop.mjs closing` listed every process whose command line names the
probe, the hook, the fixture or the helper host, and every window titled `DM-1247` or `DM-1041 fixture`:
**none** (`antigravity-desktop-backend/closing-check.json`, 12:06:17Z). The fixture window closed; its temporary
profile folder was still locked by the exiting Electron (`fixtureCloseError`) and was removed by hand at 12:06Z; no
`omp-computer-*.png` or `dm1247-*` temp entry remains.

## Reproduce

From the repo root on Windows with `node_modules` installed (the fixture uses the repo's Electron):

```text
node scripts/spike/antigravity/desktop.mjs k1 --out <dir>       # zero model, no desktop access
node scripts/spike/antigravity/desktop.mjs smoke --out <dir>    # helper start + one capture, no input
node scripts/spike/antigravity/desktop.mjs k2 --out <dir>       # fixture drive, hook, K5 kills (takes the foreground)
node scripts/spike/antigravity/desktop.mjs closing --out <dir>
```
