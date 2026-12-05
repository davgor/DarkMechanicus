# Desktop control: live facts with the real omp (DM-1154, `dc-live-facts`)

Probe: `scripts/spike/desktop/omp-live-facts.mjs` (extends `omp-computer-probe.mjs`, `omp-computer-off.mjs` and
`omp-transcript.mjs`). Records (redacted: home and temp paths replaced, system prompt reduced to its length and
marker flag, no image payloads):

- `docs/reports/desktop-control-live-facts/omp-live-facts.temp.json`: fact 1, the 07:55Z `--fact temp` run on a
  drawn desktop. Fact 1's verdict comes from this record.
- `docs/reports/desktop-control-live-facts/omp-live-facts.json`: the 07:24Z `--fact all` run, the record for facts 2
  and 3. Its fact 1 part was UNPROVEN because the RDP desktop was not drawn, and the 07:55Z run replaces it.

Earlier runs are listed under **Clock and cost**.

```text
node scripts/spike/desktop/omp-live-facts.mjs --fact all --out docs/reports/desktop-control-live-facts
node scripts/spike/desktop/omp-live-facts.mjs --fact temp --out docs/reports/desktop-control-live-facts
```

## Verdicts

| Fact | Verdict | One-line evidence |
| --- | --- | --- |
| 1. Screenshot location under the launch's `TEMP`/`TMP` | **PROVEN** | With `TEMP`/`TMP` pointed at the probe folder, a silent display capture (`computer.screenshot({ silent: true })`, 1280×800) and a silent window capture were both saved as `omp-computer-*.png` in the probe `TEMP`. Nothing new appeared in the real `%TEMP%`. |
| 2. Resume with the default overlay reports control off | **PROVEN** | Same session id after `--resume`; `/computer status` → `Computer use: disabled · prelude: inactive …`; `get_state` marker `false` |
| 3. Forced-stop time of the real OMP tree under the GUI job | **PROVEN** (measured) | Product route (`taskkill /pid <supervisor> /t /f`): tree ended in 100–114 ms (98.9 ms with the eval worker alive), against O:167's 135 ms. Supervisor TerminateProcess alone: 3.7–5.5 ms. |

## Setup (all three facts)

- omp `18.20.2` (`C:\Users\<user>\AppData\Local\omp\omp.exe`), signed in. Model `anthropic/claude-haiku-4-5`,
  `--thinking minimal`, for the one model turn. The person's default model was not used, to keep the spend small.
  The facts do not depend on the model.
- Every omp ran under the **product's** `windowsAgentJob` supervisor. The probe imports
  `src/main/agentChat/windowsAgentJob.ts`, spawns PowerShell with its encoded supervisor and writes the launch frame
  first on stdin, the same way `startAgentProcess` does (`agentProcess.ts:218-224`). The argv is DM's GUI shape
  (`agentChatLaunch.ts` `ompArgs`): `--mode rpc-ui --cwd … --append-system-prompt … --config <overlay>
  --session-dir …`, plus OMP's own `--max-time 5m` and `--max-cost 0.4` (or `0.01` for sessions with no model
  request). The probe omits the `-e <extension>` pair, as the S5 probe did.
- Unique root `%TEMP%\dmlive-dk48xL` (final run), deleted afterwards (`cleanup.probeRootRemoved: true`). Probe
  `TEMP`/`TMP`: `<root>\temp`.
- Overlays: computer overlay `setupVersion: 3`, `startup.quiet: true`, `computer.enabled: true`; default overlay the
  same without the `computer:` block.
- Fixture: the repo's Electron fixture window `DM-1154 live-facts fixture`, launched and closed by the probe. No input
  was sent to any window. The agent's single eval cell took two silent screenshots and nothing else.
- Host desktop lock (`C:\Users\<user>\dmwork\desktop.lock`) held for every live run and released after it.

## Fact 1: screenshot location: PROVEN

Run `--fact temp` at 07:55:07–07:55:21Z (record `omp-live-facts.temp.json`), after the person restored the RDP
desktop. Just before it, `scripts/spike/desktop/screen.ps1` returned `result: ok`, session 2, 2560×1600,
`nonBlack: 3074` (the PNG was deleted). The agent ran one eval cell (`SHOT_PROMPT` in the probe). Its output, from
`facts.temp.agentReported`:

```text
tmpdir = TEMP = TMP = <HOME>\AppData\Local\Temp\dmlive-XAfgX6\temp
display: { path: "<HOME>\AppData\Local\Temp\dmlive-XAfgX6\temp\omp-computer-15e89a248c456758.png", width: 1280, height: 800 }
window:  { path: "<HOME>\AppData\Local\Temp\dmlive-XAfgX6\temp\omp-computer-15e89a249ec56759.png", width: 815, height: 503 }
```

File listings (`facts.temp.listings`):

| Folder | Before | After the turn |
| --- | --- | --- |
| probe `TEMP` (recursive) | none | `omp-computer-15e89a248c456758.png` (display, 601 606 bytes, 07:55:16.914Z); `omp-computer-15e89a249ec56759.png` (window, 34 677 bytes, 07:55:16.988Z) |
| real `%TEMP%` (top level, `omp-computer-*.png`) | none | none (`newInRealTemp: []`) |

- The eval worker inherits the launch's `TEMP`: `os.tmpdir()`, `process.env.TEMP` and `TMP` all show the probe
  folder.
- The silent **display** capture the fact names was saved as `omp-computer-*.png` in the probe `TEMP`
  (`routes.display = PROVEN`), and so was the silent **window** capture (`routes.window = PROVEN`). Nothing reached
  the real `%TEMP%`.
- So design §5.7 holds as written: pointing a launch's `TEMP`/`TMP` at the per-chat folder puts OMP's saved
  screenshots there. The fallback (sweeping `%TEMP%\omp-computer-*.png` created during the owner's session into the
  chat folder) is not needed.
- History: the 07:16Z–07:24Z runs could not settle this. On the undrawn RDP desktop the display capture threw
  `CaptureFailed … The handle is invalid. (0x80070006)` and wrote no file; only the window capture was saved, also
  under the probe `TEMP`.

## Fact 2: resume with the default overlay: PROVEN

Session 1 used the computer overlay and one model turn (fact 1's). It ended by the product's forced stop (fact 3,
with the eval worker alive). It was then relaunched with `--resume <id>` and the default overlay. No model request
was made. From the record (`facts.resume`):

| | Session 1 (computer overlay) | Resumed (default overlay) |
| --- | --- | --- |
| `get_state` `sessionId` | `01a24517-34bd-7348-aea0-d6ccb47813e6` | `01a24517-34bd-7348-aea0-d6ccb47813e6` (`sameSession: true`; `get_messages` returned the 5 earlier messages) |
| `/computer status` → `command_output.text` | `Computer use: enabled · prelude: active · configured: display=active, maxWidth=3840, maxHeight=2400, backgroundFallback=takeover` | `Computer use: disabled · prelude: inactive · configured: display=active, maxWidth=3840, maxHeight=2400, backgroundFallback=takeover` |
| `get_state` system prompt has ``The `computer` eval prelude is enabled.`` | `true` | `false` (prompt length 8114) |

The resumed session's redacted rpc lines (stdin and stdout, 16 frames) are in `facts.resume.rpcLines`. Computer use
is a property of the launch overlay, not of the session file, so design §3.4's invariant holds: every resume that
writes the default overlay comes back with control **off**. No fallback is needed. The same result was seen in the
previous two runs (07:18Z, 07:20Z), the first of which resumed after a graceful end instead of a forced stop.

## Fact 3: forced-stop timing of the real OMP tree: PROVEN (measured)

Each kill ran on a fresh computer-overlay omp under the owned job, after `ready` and a `get_state`. Times are
`performance.now()` from the kill call until each process of the tree, read from CIM before the kill, is gone. The
probe polls `process.kill(pid, 0)` on every event-loop turn. Three repetitions per route (`facts.kill.runs`):

| Route | OMP root gone (ms) | Whole tree gone (ms) | Other |
| --- | --- | --- | --- |
| **Product forced stop**: `taskkill /pid <supervisor> /t /f` (`processTree.ts`, as `AgentProcess.stop({ force: true })` runs it) | 113.7, 99.6, 105.4 | 114.2, 100.1, 105.9 | taskkill exited at 120, 105.6, 112.5 ms (code 0); supervisor `exit` seen at 124, 109, 117 ms |
| same, at the end of session 1 **with the eval (computer) worker alive** (5 processes) | 98.5 | 98.9 | taskkill exited at 104 ms; nothing survived |
| **Supervisor TerminateProcess alone** (job `KILL_ON_JOB_CLOSE`, `windowsAgentJob.ts:137`) | 5.2, 3.4, 3.5 | 5.5, 3.7, 3.9 | supervisor `exit` seen at 16, 11.8, 10.8 ms |
| **OMP root TerminateProcess alone** (design §6.2's O:204 narrowing) | 0.5, 0.5, 0.4 | 46.4, 46.7, 51.1 | the supervisor then drains the job and exits (seen at 53–58 ms) |

Compared with O:167 (135 ms for a bare `taskkill /T /F` of an OMP tree): the product route, under the job, ends the
real OMP tree in **100–114 ms**, inside design §6.2's 150 ms target, with no survivor in any run. Two faster routes
exist:

- **Terminating the job supervisor's process** ends the whole OMP tree in about **4–6 ms**. Closing the supervisor's
  only job handle kills every process in the job, without starting a `taskkill` process. This is the fastest route
  measured, about 20× faster than the product route. [INFERENCE] The kill ticket (`dc-kill`) can make it the
  control-off kill (`child.kill()` of the supervisor on Windows, which is TerminateProcess), keeping
  `killProcessTree` as the follow-up cleanup.
- Terminating the OMP root alone stops OMP itself in under 1 ms, which halts its input at once. The rest of the tree
  then needs the supervisor's drain, about 45–51 ms.

Earlier runs agreed: product route 85–102 ms, supervisor route 2.4–3.5 ms, root route 40–47 ms (07:18Z and 07:20Z
runs). In the 07:20Z run the product route with the eval worker alive took 130.9 ms. These figures come from one
loaded host, with four tickets running at once.

## Clock and cost

| Run (UTC, 2026-12-05) | What | Elapsed | Model spend (`get_session_stats.cost`) |
| --- | --- | --- | --- |
| 07:16:20–07:16:29 | shakedown `--fact kill --reps 1` (no model request), record not kept | 9.4 s | $0 |
| 07:16:41–07:17:18 | `--fact all`, first version: display capture failed; the marker check misread omp's array system prompt (fixed) | 36.8 s | $0.0356 |
| 07:18:35–07:19:04 | `--fact all` with the window capture beside the display capture; the window verdict misread a redacted path (fixed) | 29.3 s | $0.0083 |
| 07:20:21–07:20:52 | `--fact all`, session 1 ending by the timed forced stop | 31.0 s | $0.0088 |
| **07:24:35–07:25:09** | **`--fact all`, final script: the record for facts 2 and 3 (`omp-live-facts.json`)** | **33.7 s** | **$0.0088** |
| **07:55:07–07:55:21** | **`--fact temp` on the restored desktop, run once: the fact 1 record (`omp-live-facts.temp.json`)** | **14.0 s** | **$0.0080** (0.0079818) |
| **Total** | | **2 min 34 s of probe time, runs between 07:16:20 and 07:55:21** | **$0.0695** |

Both bounds held: 30 minutes and $1 per probe (`clock.withinBound: true`, `cost.withinBound: true` in both
committed records), and also across all runs together ($0.0695 of $1). The model spend is OMP's own session
accounting (`cost`, Haiku 4.5; 33 115 tokens in the 07:24Z run and 32 902 in the 07:55Z run, mostly cache reads).

## Global config unchanged

`~/.omp/agent/config.yml` SHA-256, before and after every run (`globalConfig` in both records; also checked by hand
before the first run):

```text
400ac657f93da433140cccc47bdeb3c4e79a39a4394e08069ac2e052d647cc37  (before = after, unchanged: true)
```

## Cleanup (c2)

- **Screenshots, 07:55Z run.** Its two `omp-computer-*.png` files in the probe `TEMP`
  (`omp-computer-15e89a248c456758.png`, display; `omp-computer-15e89a249ec56759.png`, window) were deleted
  (`cleanup.removedProbeScreenshots`). Afterwards `cleanup.shotsLeft` is `{ probeTemp: 0, realTempNew: 0 }`, and the
  probe root was removed (`probeRootRemoved: true`). A by-hand count of `%TEMP%\omp-computer-*.png` was 0 before and
  0 after the run.
- **Screenshots, earlier runs.** The 07:24Z run deleted its only capture, `omp-computer-15e8932560fcb02c.png`, with
  the same `shotsLeft` result. Run 1 wrote no file, and runs 2 and 3 each deleted their one probe-`TEMP` window
  capture. No capture was kept or committed.
- **Processes.** The probe records every process it started or saw in its trees. A spawned child is checked by its
  own handle. Any other process is checked by pid and start time together, so a reused pid is never mistaken for a
  probe process. 07:24Z run: 52 processes (11 job supervisors, 22 `conhost.exe`, 12 `omp.exe` (11 roots and 1 eval
  worker), the taskkill runs and the fixture's 4 Electron processes). 07:55Z run: 10 (1 job supervisor, 2
  `conhost.exe`, 2 `omp.exe` (root and eval worker), 1 taskkill, the fixture's 4 Electron processes). Both runs:
  `processes.probeStillAlive: []` and `processes.newOmpAfter: []`.
- **Process list before and after** (`omp|electron|powershell|bun|taskkill`):

  | Run | Before | After |
  | --- | --- | --- |
  | 07:24Z | powershell 5696 (DM app's Magos supervisor), omp 12024, omp 11016; powershell 8432 (the probe's own CIM query) | powershell 5696, omp 12024, omp 11016; powershell 6592 (the probe's own CIM query) |
  | 07:55Z | powershell 5696, omp 12024, omp 11016; powershell 3324 (the probe's own CIM query) | powershell 5696, omp 12024, omp 11016; powershell 11212 (the probe's own CIM query) |

  The only difference is the probe's own short-lived `Get-CimInstance` PowerShell. The fixture's Electron processes
  appear in no list.

## Limits

- Fact 1 needs a drawn desktop: the display capture fails on an undrawn RDP session (see its section).
- The fact 3 repetitions ran on omp before any eval, so the tree was supervisor, conhost, omp and conhost. The tree
  with the eval worker (5 processes) was timed once, by the product route, at the end of session 1.
- `--max-cost` is OMP's own cap, and the probe also reads OMP's own cost. The 30-minute bound is a harness timer that
  tree-kills every probe process it still owns.

Discoveries for the retro are in the attempt evidence.
