# Antigravity desktop-control backend (DM-1247)

Which backend gives an Antigravity (agy) chat desktop control on the person's Windows host, inside the Sprint 8 safety
envelope (single owner, red border, physical-ESC kill, lock; `docs/design/desktop-control.md`, read at
`origin/sprint/agent-gui-s8` 88d8e463)? agy's own tool list has no computer-use tool, so DM has to supply one through
bridge tools. This report records the bounded probe the ticket asks for, in its order, and changes no product code.

**Answer: K2, a Dark Mechanicus-owned C# helper, is GO and is the chosen backend.** K1 (OMP as a model-less actuator) is
NO-GO: omp 19.4.4 has no host request that runs `eval` code without a model turn. Attempt 2 (2026-12-09, account
restored) ran K3 and K4 live: an MCP image block reaches the Antigravity model (it read a random number that existed
only in the image), and both a Flash-tier and a Neon-tier model clicked the fixture button by coordinates of a 1:1
window screenshot through the K2 helper. **Live Antigravity turns used: 3** (cap 5): attempt 1 used 0, attempt 2 used
3 (`antigravity-desktop-backend/a2-live-turns.txt`, the probe's `turns.log` ledger).

| Question | Result | Where it is shown |
| --- | --- | --- |
| K1 OMP as actuator, zero model usage | **NO-GO** | [K1](#k1-omp-as-actuator-no-go), `antigravity-desktop-backend/k1-omp-zero-model.json` |
| K2 DM-owned C# helper | **GO** | [K2](#k2-dm-owned-c-helper-go), `antigravity-desktop-backend/k2-helper-probe.json`, `k2-fixture-after.png` |
| K3 an MCP image reaches the Antigravity model | **GO** (1 live turn, `gemini-4-hydrogen-low` read `881953` from the image alone) | [K3](#k3-images-from-an-mcp-tool-go), `k3-gemini-4-hydrogen-low.json` |
| K4 grounding: Flash and Neon click by coordinates | **GO** for both tiers on a 1:1 window crop of 824×503 (2 live turns); a downscaled whole-desktop image is UNVERIFIED | [K4](#k4-grounding-go-on-a-11-window-crop), `k4-gemini-4-*.json`, `k4-gemini-4-*-screenshot.png` |
| K5 kill stops input within 150 ms | **GO** when main terminates the helper itself (8 ms); the `taskkill /T /F` route alone is at the bound (148 ms) | [K5](#k5-kill-go-with-the-helper-terminated-directly) |
| K6 Skitarii operator child chat | On paper only; not needed | [K6](#k6-a-skitarii-operator-child-chat-on-paper) |

## Host, time box and rules kept

| Item | Value |
| --- | --- |
| Host | Windows 11, one monitor 2560×1600 physical at 150 % (virtual screen 0,0 2560×1600), drawn |
| omp | `omp/19.4.4` (the Sprint 5 probes ran 18.20.2) |
| agy | attempt 1: `1.5.25`; attempt 2: `1.5.27` (`agy --version`, updated by the person, not by this ticket); never updated by a probe, never run through Google's installer |
| Active work | attempt 1 about 45 minutes, 11:47Z–12:30Z; attempt 2 about 35 minutes, 20:42Z–21:17Z; together inside the 4-hour limit |
| Foreground slot | Attempt 1: 12:05Z–12:20Z, announced by Skitarii mail to the four peers `dm_agent_peers` listed at 11:53Z; no reply arrived. Foreground input ran 12:05:44Z–12:05:54Z (K2) plus the K5 loops, which send only keys the hook swallows. The release mail at 12:06Z timed out in the dm CLI (the open tooling-latency incident). Attempt 2: 21:00Z–21:15Z, announced at 20:52Z to the six peers listed; the Artis orchestrator agreed to stay off the foreground (relayed by the orchestrator). Foreground input ran 21:00:07Z–21:00:57Z (the two K4 turns); the release mail went to all six at 21:01Z |
| Input targets | Only the probe's own fixture window, `scripts/spike/desktop/fixture.electron.cjs` titled `DM-1247 fixture`. Every helper input command refuses unless that window is in front, and a click also unless its point lies inside it |
| Global config | Not touched: no `omp config set`, no `agy mcp add`, no settings writes. OMP and agy ran from unique `%TEMP%\dm1247-*` roots that were deleted. In attempt 2 agy 1.5.27 refuses an absolute `--app-data-dir`, so each run used a unique relative one (`~/.gemini/dm1247-live-*`), deleted at the end of the run; `~/.gemini/settings.json` and the default `antigravity-cli` store were not written |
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

## K3 Images from an MCP tool: GO

**Question.** Does an MCP tool result with an image block reach the Antigravity model, so it can read a number that
exists only in the image? If not, can it read a PNG the tool saved, through `read_file`?

**Probe.** `scripts/spike/antigravity/desktopLive.mjs k3`: `agy acp` from a unique relative `--app-data-dir` (removed
afterwards) with one session `mcpServers` entry, the throwaway `desktopMcp.mjs`. Its tool `show_number` (no arguments)
draws a random 6-digit number into a 420×140 PNG and returns **only** `[{type: "image", mimeType: "image/png", data}]`;
the number is in no text the model sees. Model `gemini-4-hydrogen-low` (the lowest Flash-tier slug `agy models`
lists), mode `default`; the probe allowed the one permission request (`MCP Tool show_number`, options `allow_once`,
`reject_once`).

**Observation (live turn 1, 20:56:35Z, `k3-gemini-4-hydrogen-low.json`).** The number drawn was `881953`. The model
called `show_number` once (`call_mcp_tool`, server `dm1247`) and made no other tool call, no `read_file`. Its whole
reply, quoted verbatim:

> 881953

Correct. Turn 4.9 s, tool 295 ms; usage 15 571 input, 10 180 cached, 135 output, 90 thought tokens.

- **What the ACP client sees is not the image.** The `tool_call_update` for the call carries no image block: agy
  replaces it with the text `[Resource offloaded to file:///<HOME>/.gemini/<app data>/brain/<session>/.system_generated/steps/2/media_0.png]`
  in both `content` and `rawOutput`. The model still received the image in the same step (it called no file tool),
  so agy passes the image to the model and only offloads it on the ACP side.
- The saved-file fallback (`k3-file`, the tool saves a PNG and the model opens it with its own file tool) was **not
  run**: the direct route worked, and the turns were kept. K4 shows agy's own `read_file` opening such an offloaded PNG.

**Result: GO.** DM's `desktop_screenshot` can return the screenshot as an MCP `image` content block.

## K4 Grounding: GO on a 1:1 window crop

**Question.** With a screenshot available, do a Flash-tier and a Neon-tier model each click a fixture button by
coordinates through a throwaway MCP tool, and which coordinate space and image size work?

**Probe.** `desktopLive.mjs k4`: the probe starts the Sprint 5 fixture (`DM-1247 fixture`) and the K2 helper. The
MCP server lists `fixture_screenshot` (no arguments) and `fixture_click {x, y}` ("pixels of the last
fixture_screenshot image, origin at its top-left corner"). `fixture_screenshot` takes one whole-desktop helper capture,
crops it to the fixture's visible frame, deletes the full PNG at once and returns `[{type: "image"}, {type: "text",
text: "Image size: 824x503 pixels."}]`. `fixture_click` adds the crop's screen origin to the point, refuses a point
outside the image or the fixture window (and more than 3 clicks), focuses the fixture through UIA and clicks with the
helper's `SendInput`. The prompt names the button ("Probe button") but gives no coordinates. The image is the one the
model saw (`k4-gemini-4-hydrogen-low-screenshot.png`; the Neon run's frame is byte-identical).

**Coordinate space.** Physical pixels at 1:1: the image is the fixture's visible frame, 824×503, whose top-left corner
is screen point (870, 509) on the 2560×1600 virtual screen. The button's UIA box in image pixels is x 38–271,
y 158–226 (centre 154.5, 192).

**Observation.**

| | Flash tier: `gemini-4-hydrogen-low` (turn 2, 21:00:07Z) | Neon tier: `gemini-4-neon-low` (turn 3, 21:00:30Z) |
| --- | --- | --- |
| Calls | read the two tool schemas (`read_file` of agy's MCP cache), `fixture_screenshot`, `read_file` of the offloaded `media_0.png`, `fixture_click` | the same sequence |
| Image point clicked | (153, 192): on the button, 1.5 px left of its centre | (153, 192): on the button |
| Screen point | (1023, 701), inside the fixture | (1023, 701) |
| Fixture | `clicks` 0 → 1 | `clicks` 0 → 1 |
| Reply, verbatim | `Clicked 153,192 in 824x503 image.` | `153,192 on 824x503` |
| Turn time | 10.7 s | 26.1 s |
| Tool latency (relay round trip / helper) | screenshot 511 ms (helper capture 115 ms, of which GDI 39 ms); click 126 ms (UIA focus 13.2 ms, `SendInput` click 7.7 ms) | screenshot 484 ms (112.5 / 38.3 ms); click 124 ms (13.7 ms, 4.0 ms) |
| Usage (input / cached / output / thought) | 21 382 / 44 925 / 770 / 462 | 21 099 / 41 917 / 851 / 542 |

Both models also opened the offloaded PNG with `read_file` after the tool result, so in K4 the image reached them
twice; K3 shows the tool result alone is enough. Both permission requests of each turn (`MCP Tool
fixture_screenshot`, `MCP Tool fixture_click`) were allowed; none for anything else arrived.

**Result: GO** for both tiers, with the image a 1:1 crop of the target window in physical pixels and the click
interpreted in that image's pixels. A whole-desktop image (2560×1600 here, which the model API may downscale) was not
asked, to keep the turn budget; it is **UNVERIFIED**. The tools ticket should therefore default `desktop_screenshot`
to the target window's crop, return the frame size and its screen origin, and let main map image points back to
screen pixels (as here); a whole-desktop capture should state `coordinateWidth`/`coordinateHeight` and be scaled by
main, as OMP's `screenshot()` does [INFERENCE].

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

- **agy hides MCP images from the ACP client.** A tool result's image block reaches the model but arrives over ACP
  only as the text `[Resource offloaded to file:///…/brain/<session>/.system_generated/steps/<n>/media_0.png]` (K3,
  K4). The sprint's `acpProtocol.ts` `imageBlocks` (origin/sprint/antigravity-s1 ff9fe3ab, :218) looks for `image`
  blocks that never come, and the synthetic fixture `__fixtures__/antigravity/image_result.synthetic.out.jsonl`
  assumes them. The GUI must show DM's own copy of each screenshot (stored by the action server), and the fixture
  should be replaced by the recorded shape. The offload path names the person's home folder, so it must not be shown
  or logged as is.
- **agy 1.5.27 refuses an absolute `--app-data-dir`** (`must not be absolute: <path>`, at `session/new`); a relative
  name resolves under `~/.gemini`. Attempt 1's K5c and DM-1216's probes passed absolute folders under 1.5.25. The
  sprint's product code passes no `--app-data-dir` (checked at ff9fe3ab), so only probes and tests are affected.
- **agy 1.5.27 still carries its own computer use behind flags** (zero-turn string check of the binary; no turn
  asked for its tool list): the `ComputerUse` tool type (207 occurrences, plus `ComputerUseHost`, `ComputerUseSubagent`,
  `ComputerUseScriptMode`, `ComputerUseForeground`, `ComputerUsePreviewToolParam`, `ComputerUseApprovalRequestResult`),
  "Computer Use Instructions", "key combo %s is blocked for computer use" and the same flags as 1.5.25
  (`enable-agy-hub-cua-windows`, `-macos`, `-bg-input`, `-bg-passthrough`, `-ax-diff`, `-script-mode`, `-tray`,
  `-foreground`). The K3/K4 turns called only `call_mcp_tool` and `read_file`. The risk recorded in attempt 1 (last
  item) stands unchanged.
- **ACP `initialize` changed in 1.5.27**: `promptCapabilities.audio` is now `true` and `mcpCapabilities {http: true}`
  is new (`k34-session.json`).
- **omp 19.4.4 changed `/computer status`** (attempt 1). It now answers `Usage: /computer [on|off]` / `Check status
  with /session info.` instead of `Computer use: enabled · prelude: active …`. Sprint 8's confirmation, as merged to
  main (`src/main/desktopControl/desktopControl.ts` `confirmed` :342 and `COMPUTER_STATUS_ENABLED` :31 at
  `origin/main` b91d2377), requires that prefix, so every Skitarii desktop-control enable on this OMP would end
  `status-unconfirmed`. `/session info` carries `Computer use: enabled` and `Computer prelude: active` on their own
  lines, and the `get_state` marker is unchanged (`k1-omp-zero-model.json`).
- **agy 1.5.25 carries its own computer use behind feature flags** (attempt 1). Its binary holds a `ComputerUse` tool
  type, "Computer Use Instructions", "key combo %s is blocked for computer use" and the flags
  `enable-agy-hub-cua-windows`, `-macos`, `-bg-input`, `-bg-passthrough`, `-ax-diff`, `-script-mode`, `-tray`. It is
  not in the tool list today, but a server-side flag could turn it on. agy would then drive the desktop outside DM's
  border, hook and lock. The wiring ticket should detect it (the session's tool list) and refuse or wrap it.
- **agy 1.6.7 (DM-1414, macOS).** A session's model listed no computer-use tool (D8 in `antigravity-acp.md`), and the binary
  still names the flags `enable-agy-hub-cua-macos` and `-windows`. ACP sends no tool list, so a client cannot detect such a tool
  before its first call. The image offload above is now the recorded `image_result` golden.

## File plan

Re-checked in attempt 2 against `origin/main` b91d2377 (v0.129.0), where agent-GUI Sprint 8 is merged
(`src/main/desktopControl/`), and `origin/sprint/antigravity-s1` ff9fe3ab for this epic's Antigravity chat code.
**`origin/main` is not yet merged into the sprint branch** (the sprint branch has no `src/main/desktopControl/`), so
the wiring ticket must start from a sprint branch that has merged main. The desktop actions follow main's browser
pipe (`DM_BROWSER_PIPE`) end to end, which replaced the `browserClient.ts`/pipe-server pair attempt 1 pointed at.

### Tools ticket: the helper and the DM bridge tools

| Path | New or changed | Symbol | Test file |
| --- | --- | --- | --- |
| `src/main/desktopControl/desktopHelper.cs` | new (from `scripts/spike/antigravity/desktopHelper.cs`) | `DmDesktopHelper.Run()`: `screenshot` (virtual screen and one window's visible frame), `uia`, `invoke`, `focus`, `click`, `type`, `key`, `quit`; foreground and inside-window refusals; own input tagged `0x4448 << 48` | `src/main/desktopControl/desktopHelper.real.test.ts` (Windows only, as `escHook.real.test.ts`: fixture read-back `clicks=2 text="hello"`, and the hook sees its Escape `injected: true`) |
| `scripts/desktopHelperAssembly.mjs`, `scripts/desktopHelperAssembly.d.mts` | new | `compileDesktopHelperAssembly()`, `desktopHelperAssemblyDefine()` → `__DM_DESKTOP_HELPER_ASSEMBLY__` | `scripts/desktopHelperAssembly.test.mjs` (mirrors `scripts/agentJobAssembly.test.mjs`) |
| `electron.vite.config.ts` (:45), `vitest.config.ts` | changed | add `desktopHelperAssemblyDefine()` beside `agentJobAssemblyDefine()` in `define` | covered by the two tests above |
| `src/main/desktopControl/desktopHelper.ts` | new | `startDesktopHelper(): Promise<DesktopHelper>` (`request`, `pid`, `terminate()`), `desktopHelperLaunch(assembly)` (the `DMA1` frame, as `windowsAgentJob`) | `src/main/desktopControl/desktopHelper.test.ts` (framing, one reply per request, refusal codes, terminate) |
| `src/shared/desktop/desktopActions.ts` | new | `DesktopActionOperation`, `DesktopActionReply`, `DesktopActionErrorCode`, `DesktopActionError` (as `src/shared/browser/browserControl.ts`); the screenshot reply carries `width`, `height`, `originX`, `originY` of the image clicks are read in | `src/shared/desktop/desktopActions.test.ts` |
| `src/core/desktop/controlProtocol.ts` | changed | `DESKTOP_ACTION_PROTOCOL` beside `BROWSER_PROTOCOL` (:94), with its own limits (an image reply is larger) | `src/core/desktop/desktopActionClient.test.ts` |
| `src/core/desktop/desktopActionClient.ts` | new | `createDesktopActionClient()` = `createControlClient({ protocol: DESKTOP_ACTION_PROTOCOL, envVar: 'DM_DESKTOP_CONTROL_PIPE' })`, as `createBrowserClient` | `src/core/desktop/desktopActionClient.test.ts` |
| `src/main/desktopControl/desktopActionDispatch.ts` | new | `createDesktopActionDispatcher({ control, helper, sessions })`: a `ControlDispatcher` served by `createControlServer` (`src/main/control/controlServer.ts`); answers only the chat `control.owner()` names; maps image points to screen points and refuses one outside the image or the target window; stores each screenshot through `sessions.addComputerScreen` | `src/main/desktopControl/desktopActionDispatch.test.ts` |
| `src/core/commands/desktopActions.ts` | new | `desktopActionCommands`: `desktopScreenshot`, `desktopUi`, `desktopInvoke`, `desktopClick`, `desktopType`, `desktopPress` (as `browserCommands`) | `src/core/commands/desktopActions.test.ts` |
| `src/core/commandSchemas.ts`, `src/core/commands/capabilities.ts`, `src/core/authz.ts` | changed | the six schemas; `COMMAND_CAPABILITIES` maps them to a new capability `desktop.drive` (beside `browser.drive`), held by no role by default: only the controlling chat's grant | `src/core/authz.test.ts`, `npm run test:contracts` inventories |
| `src/mcp/result.ts` | changed | `toolImage(png, payload)`: `[{type: 'image', mimeType: 'image/png', data}, {type: 'text', …}]` beside `toolSuccess` (K3: agy relays this to the model) | `src/mcp/result.test.ts` |
| `src/mcp/tools/desktop.ts`, `src/mcp/server.ts` | new, changed | `registerDesktopTools(server, api)`: `desktop_screenshot` (image block + frame size and origin), `desktop_ui`, `desktop_invoke`, `desktop_click` (image pixels), `desktop_type`, `desktop_press`; registered beside `registerBrowserTools` (`server.ts` :71) | `src/mcp/tools/desktop.test.ts`, `src/mcp/server.test.ts` |

### Wiring ticket: Antigravity chats under the Sprint 8 envelope

| Path | New or changed | Symbol | Test file |
| --- | --- | --- | --- |
| `src/main/desktopControl/desktopControl.ts` | changed | `machineFor` (:234, the `kind !== 'omp'` refusal) admits an Antigravity GUI chat; `relaunch` (:296) for it starts `startDesktopHelper` after `overlay.open` and the hook and before agy restarts; `confirmed` (:342) for it is the helper's `ready` plus agy's session; `end` (:362) terminates the helper first (K5: 8 ms), then force-stops agy's tree; `Sessions` (:72) unchanged. Also fix `confirmed` for omp 19.4.4: `COMPUTER_STATUS_ENABLED` (:31) checks the `/computer status` output (`ompRequest(ref, 'computer_status')`), which 19.4.4 no longer prints (discovery of attempt 1) | `src/main/desktopControl/desktopControl.test.ts`, rig `src/main/desktopControl/__mocks__/desktopControlRig.ts` (`desktopControlRig`: Antigravity owner, helper terminated before the tree, 0 inputs after) |
| `src/main/agentChat/agentChatSessions.ts` | changed | `ComputerLaunch` (:91, `{writeOverlay, tempDir}` today) gains an Antigravity variant; `assertComputerLaunch` (:1243) admits it | `src/main/agentChat/agentChatSessions.test.ts` |
| `src/main/agents/chatGrants.ts` | changed | `withGrant` sets `DM_DESKTOP_CONTROL_PIPE` only for the grant of the chat that holds control (as `drivesBrowser` gates `DM_BROWSER_PIPE`), so it reaches the bridge through agy's inherited environment (`agentChatLaunch.ts` `environmentFor` :78 on the sprint branch), never a `mcpServers[].env` entry (`chatBridgeServer` :174; DM-1216: stored in plaintext) | `src/main/agents/chatGrants.test.ts`, `src/main/agentChat/agentChatLaunch.test.ts` |
| `src/main/agentChat/acpProtocol.ts` (sprint branch) | changed | flag or refuse a session that offers agy's own computer-use tool (discovery); treat the `[Resource offloaded to file:///…]` text of an MCP image as no image, and never show or log its home path (`imageBlocks` :218) | `src/main/agentChat/acpProtocol.test.ts`; replace `__fixtures__/antigravity/image_result.synthetic.out.jsonl` with the recorded offload shape |
| `src/main/desktop/bootstrap.ts` | changed | the desktop-action control server and its address beside `browserAddress` (:636); `createDesktopControl` deps get the helper factory and the dispatcher | `src/main/desktop/bootstrap.test.ts` |
| `src/renderer/src/agentChat/AgentChat.tsx` | changed | show the Desktop control toggle on Antigravity GUI chats | `src/renderer/src/agentChat/AgentChat.test.tsx` |

Unchanged and reused (all on `origin/main`): `escHook.ts` (`startEscHook`) and `escDecision.ts` (`shouldKill`; the
injected flag is proven for the helper's input), `overlayWindows.ts` (`DesktopOverlay`), `machineOwner.ts`
(`createMachineOwner`), `lockClassification.ts`, `desktopScreens.ts` (screenshots shown the same way).

First live checks of the tools ticket: the product `desktop_screenshot` → `desktop_click` round trip on the fixture
(the K4 shape), and one whole-desktop image to settle the downscaling left UNVERIFIED in K4.

## Closing check

After the run, `node scripts/spike/antigravity/desktop.mjs closing` listed every process whose command line names the
probe, the hook, the fixture or the helper host, and every window titled `DM-1247` or `DM-1041 fixture`:
**none** (`antigravity-desktop-backend/closing-check.json`, 12:06:17Z). The fixture window closed; its temporary
profile folder was still locked by the exiting Electron (`fixtureCloseError`) and was removed by hand at 12:06Z; no
`omp-computer-*.png` or `dm1247-*` temp entry remains.

Attempt 2: each `desktopLive.mjs` run ended its own agy session, helper host and fixture by pid and deleted its temp
root and its `~/.gemini/dm1247-live-*` app data (`appDataRemoved: true` in each record). The fixture's profile folder
hit the same `EPERM` lock and was removed at 21:01Z. `desktop.mjs closing` at 21:01:10Z listed **no** process and **no**
window (`a2-closing-check.json`), and no `dm1041-fixture-*`, `dm1247-*` temp entry or `~/.gemini/dm1247*` folder
remained.

## Reproduce

From the repo root on Windows with `node_modules` installed (the fixture uses the repo's Electron):

```text
node scripts/spike/antigravity/desktop.mjs k1 --out <dir>       # zero model, no desktop access
node scripts/spike/antigravity/desktop.mjs smoke --out <dir>    # helper start + one capture, no input
node scripts/spike/antigravity/desktop.mjs k2 --out <dir>       # fixture drive, hook, K5 kills (takes the foreground)
node scripts/spike/antigravity/desktop.mjs closing --out <dir>
node scripts/spike/antigravity/desktopLive.mjs session --out <dir>                          # zero turns
node scripts/spike/antigravity/desktopLive.mjs k3 --model gemini-4-hydrogen-low --out <dir> # 1 live turn
node scripts/spike/antigravity/desktopLive.mjs k4 --model gemini-4-neon-low --out <dir>     # 1 live turn, takes the foreground
```

`desktopLive.mjs` keeps a turn ledger (`turns.log`) in `--out` and refuses a sixth turn.
