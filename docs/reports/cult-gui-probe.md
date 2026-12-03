# Cult mechanisms under `omp --mode rpc-ui` (DM-1144 probe)

**Question.** Do the Skitarii extension's cult mechanisms work when a cult member runs as a GUI chat (`omp --mode rpc-ui`,
launched as `src/main/agentChat/agentChatLaunch.ts` builds it) instead of a PTY?

**Answer.** Mostly yes. Six of the eight mechanisms work unchanged once the GUI start writes what the terminal start
writes. Two of them need a host change, and neither needs an extension change:

| # | Mechanism | Verdict | Required change |
|---|-----------|---------|-----------------|
| 1 | Cult tools registered | **GO** | None: the GUI start already writes `cultRole` into the descriptor (`agentChatSessions.ts` `withDmClient`). |
| 2 | `interrupt` aborts a running turn | **GO** (abort); **NO-GO** (the later `resume`, as is) | Host: after writing `resume` to the control file, send rpc `{"type":"resume"}` (see 2b). |
| 3 | `shutdown` makes the process exit | **NO-GO** (as is) | Host: do not rely on it; end by closing stdin (7). rpc mode carries out `ctx.shutdown()` only after its next serial command. |
| 4 | Armed wake starts a turn with `CULT_WAKE_REMINDER` | **GO**, on a session not left paused | Covered by the change in 2b. |
| 5 | `cult-status.json` working → idle | **GO** | None. |
| 6 | Appended rules in the system prompt | **GO** | `startFiles` must pass `cultRules` (delta below). |
| 7 | Graceful end with no PTY | **GO**: close stdin | Replace Ctrl+D with `AgentProcess.stop()` (below). |
| 8 | Child pid for the crash ledger | **GO** on macOS/Linux; **unverified on Windows** (see 8) | Expose the GUI process pid to the supervisor; on Windows the pid is the job supervisor's. |

## Method and run

- Probe: `scripts/spike/cult-rpc-ui-probe.mjs` (run as `node scripts/spike/cult-rpc-ui-probe.mjs`). It makes one unique
  temp root (`$TMPDIR/dm-cult-rpc-ui-probe-*`). For each launch it writes the files main writes for a cult member:
  - a version 1 client descriptor with `cultRole` (`<chat>/dm-client/<generation>.json`);
  - an instructions file carrying cult rules with a marker line;
  - the OMP config overlay, and `cult-control.json` / `cult-wake.json` stamped with the launch's `chatId` and `epoch`.

  It then starts `omp` with exactly `ompArgs`:

  `--mode rpc-ui --cwd <work> --append-system-prompt <instructions> --config <config.yml> -e <worktree>/resources/skitarii/extension/index.ts --session-dir <sessions> --model anthropic/claude-haiku-5-5 --thinking low`

  The environment is filtered the way the headless `terminalEnv` filters it: no inherited `DM_*`, `PI_*`, `OMP_*`,
  `TERM`, `COLORTERM`. It adds `DM_SKITARII_CLIENT_DESCRIPTOR` and a dummy `DM_SESSION_TOKEN`. Before any command it
  sends main's init frames (`negotiate_protocol` 2, `set_ask_dialog`, `set_subagent_subscription`, `set_event_filter`,
  `get_state`).
- The descriptor pins a **fake `dm` CLI** written into the temp root. It serves `get_agent_mail_status`,
  `read_agent_inbox`, `get_agent_identity`, `acknowledge_agent_messages` and `cult_status` from `<root>/inbox.json`, so
  no real workspace, grant or mailbox was touched.
- Host: macOS 27.2 arm64, not Windows (a recorded orchestrator decision). omp/19.2.1, Node v24.8.0, worktree revision
  `6efec951`. Model `anthropic/claude-haiku-5-5`, the cheapest signed-in model with tools ($0.10/$0.50 per Mtok).
- Three runs:
  - Run 1 (23:32 to 23:38 UTC) found the shutdown and post-pause behaviour.
  - Run 2 (23:42 to 23:44) reordered the wake ahead of the pause and added a nudge after `shutdown`.
  - Run 3 (23:47:11 to 23:49:24) added launches G and H and is **the evidence run**. Its full timeline is in
    `docs/reports/cult-gui-probe/timeline.txt` and its machine results in `docs/reports/cult-gui-probe/results.json`.

  The verdicts are the same in all three runs.

Launches in run 3:

| Launch | Role | What it exercises |
|--------|------|-------------------|
| A | magos | Tools, rules and status at start; wake; interrupt; control-file resume; busy `shutdown` |
| B | acolyte | Tools, rules and status at start; idle `shutdown` |
| C | magos | Idle stdin close |
| D | magos | Busy stdin close (`sleep 25` running) |
| E | magos | Busy rpc `abort`, then stdin close |
| F | – | Looks for an rpc exit/quit command (none exists, so it did not launch) |
| G | magos | Pause → control resume → **rpc `resume`** → wake |
| H | magos | Pause → a person's prompt → wake |

Probe output (run 3, verbatim):

```
[PASS] 1-tools (A): magos: 14/14 role tools in get_state.dumpTools; missing []; unexpected []; ...
[PASS] 6-rules (A): rules marker in get_state.systemPrompt: yes, at offset 14970 of 15111 chars; ...
[PASS] 5-status (A): after session_start (get_state answered): cult-status.json = idle
[PASS] 8-pid (A): spawn pid=92359; its command line names the chat's --session-dir (cultLedger marker): true; group members: 1
[PASS] 4-wake (A): unarmed mail started a turn within 8 s: false; armed at +9011 ms; agent_start 1832 ms later; reminder: custom/dm-cult-wake at +10893 ms; peer body: toolResult/- at +13294 ms; reply "received"; turn ended: true
[PASS] 5-status (A): on agent_start (+14996 ms): cult-status.json = working
[PASS] 2-interrupt (A): interrupt written at +15740 ms during `sleep 25`; agent_end 126 ms later; bash ended at +15862 ms isError=true; prompt_result status=aborted; paused aside: custom/dm-cult-control
[PASS] 5-status (A): 1 s after the aborted turn's agent_end: cult-status.json = idle
[FAIL] 2-interrupt (A): resume after the pause: message custom/dm-cult-control at +17822 ms; agent_start not within 10 s
[FAIL] 4-wake (A): wake armed after pause+resume (no prompt in between): agent_start not within 10 s
[FAIL] 3-shutdown (A): busy (`sleep 25` running: true): no exit within 5 s of the write; after a get_state sent at +5003 ms: exited 26 ms later, code=0 signal=null
[PASS] 8-pid (A): after exit, live members of group 92359: []
[PASS] 1-tools (B): acolyte: 8/8 role tools in get_state.dumpTools; missing []; unexpected []; ...
[PASS] 6-rules (B): rules marker in get_state.systemPrompt: yes, at offset 14846 of 14989 chars; ...
[PASS] 5-status (B): after session_start (get_state answered): cult-status.json = idle
[PASS] 8-pid (B): spawn pid=92909; its command line names the chat's --session-dir (cultLedger marker): true; group members: 2
[FAIL] 3-shutdown (B): idle: no exit within 5 s of the write; after a get_state sent at +5001 ms: exited 16 ms later, code=0 signal=null
[PASS] 7-graceful-end (C): idle, stdin closed: exited 19 ms later, code=0 signal=null
[PASS] 7-graceful-end (D): busy (`sleep 25` running, tool started: true), stdin closed: exited 60 ms later, code=0 signal=null; bash ended at +3 ms isError=true
[PASS] 7-graceful-end (E): busy (tool started: true), rpc abort answered after 68 ms, then stdin closed: exited 85 ms later, code=0 signal=null
[FAIL] 7-graceful-end (F): get_available_commands lists no exit or quit command: there is no rpc exit command to send
[PASS] 2-interrupt (G): after the control-file resume, rpc resume answered ok; agent_start 55 ms later
[PASS] 4-wake (G): wake armed after pause, control resume and rpc resume: agent_start at +34842 ms
[PASS] 4-wake (H): wake armed after pause then a person prompt: agent_start at +8689 ms
```

`FAIL` lines are the probe's own strict checks. The verdicts above read them: F is "no such command", which is
expected, and the replacement is 7.

## 1. Cult tools registered: GO

`get_state.dumpTools` (rpc-ui has no `get_commands`; OMP serves `get_available_commands` for slash commands only, and
`dumpTools` for tools) lists every tool of the descriptor's role and no other `cult_*` tool:

- Magos (A): `cult_conclude_run, cult_create_worker_type, cult_dismiss_acolyte, cult_list_acolytes, cult_list_jobs,
  cult_list_worker_types, cult_order_all, cult_petition, cult_record_synthesis, cult_retire_worker_type, cult_shrine,
  cult_status, cult_summon_acolyte, cult_withdraw_job`, plus `dm_agent_identity, dm_agent_peers, dm_call, dm_inbox_ack,
  dm_inbox_read, dm_message_send`.
- Acolyte (B): `cult_conclude_service, cult_list_jobs, cult_record_fact_check, cult_record_job, cult_record_resume,
  cult_record_verdict, cult_shrine, cult_status` plus the same `dm_*` tools.

The tools come from `cultMembership` → `attachMessaging`, which reads `cultRole` from the descriptor named by
`DM_SKITARII_CLIENT_DESCRIPTOR`. On the GUI path that variable is already set: `environmentFor` passes
`paths.omp.dmClient` to `terminalEnv`. `withDmClient` (`agentChatSessions.ts` :845-861) already passes
`chat.cultRole` to `writeLaunchDmClient`, so **the GUI descriptor already carries `cultRole`**; the ticket's premise
that it does not is out of date for this file. `issue` also already sets `cultMember: true` on the grant.

## 2. `interrupt` aborts a running turn: GO; the following `resume`: NO-GO as is

Abort (A, run 3 timeline):

```
+ 15740 ms  tool_execution_start   bash {"command":"sleep 25"}
+ 15740 ms  probe                  wrote cult-control.json [interrupt seq 1] while bash ran (tool started: true; status working)
+ 15862 ms  tool_execution_end     bash isError=true
+ 15863 ms  message_start          toolResult Command aborted
+ 15866 ms  message_end            custom/dm-cult-control [Dark Mechanicus desktop] The person paused this cult. Stop and wait; you will be told when it resumes.
+ 15866 ms  agent_end              yielded=true
+ 15867 ms  prompt_result          status=aborted agentInvoked=true
```

The turn ended 126 ms after the write: the watcher polls every second, and this write landed just before a poll. The
fixed `PAUSED` aside was recorded. Run 1 measured 681 ms and run 2 116 ms.

**2b. Resume does not start a turn.** After the pause, the control file's `resume` aside is shown but no turn starts,
within 10 s or ever:

```
+ 16870 ms  probe                  wrote cult-control.json [resume seq 2] after the pause
+ 17822 ms  message_end            custom/dm-cult-control [Dark Mechanicus desktop] The person resumed this cult. Continue your current task.
  (no agent_start until the probe's next prompt at +39877 ms)
```

Cause, read from omp 19.2.1's bundled `agent-session`:

1. In rpc mode the extension context's `abort` is `() => session.abort({ reason: "Interrupted by user" })`.
2. A user-interrupt abort sets `autoResumeSuppressed = true`.
3. While it is set, `sendCustomMessage(..., { deliverAs: 'aside', triggerTurn: true })` only emits
   `message_start`/`message_end` (`#Ue`) and starts no turn. This is OMP's "Esc stops auto-continue" rule.
4. Only a user prompt (`#Vt` with a non-aside delivery), `resume` or `abort_and_deliver_queue` clears the flag.

The wake (4) is gated the same way.

Host fix, measured (G):

```
+  3779 ms  message_end            custom/dm-cult-control [Dark Mechanicus desktop] The person resumed this cult. Continue your current task.
+  3779 ms  sent                   {"type":"resume"}
+  3834 ms  agent_start
+  3838 ms  message_end            developer <system-notice> Continue. MUST resume most recent intent; ...
+  5081 ms  tool_execution_start   bash {"command":"sleep 25"}
+ 30658 ms  message_end            assistant done
```

The rpc `resume` started the turn 55 ms after it was sent. The member continued the aborted task, and the next armed
wake worked (4). A person's ordinary prompt also clears the pause (H).

**Required change (host, s4-sessions/DM-1146):** when the supervisor resumes a GUI member, send rpc
`{"type":"resume"}` to its process right after `control.send(chatId, { action: 'resume' })`. The control-file aside
stays the member's notice. `resume` answers "Nothing to resume" only for a session with no conversation, and a paused
member always has one. No extension change is needed. Alternative, not measured: the extension could deliver
`RESUMED` with `pi.sendUserMessage`, which clears the flag. That would change the message's attribution on the PTY path
too, so the host-side fix is recommended.

[INFERENCE, not probed] The interactive TUI uses the same `AgentSession`, so a PTY member is likely held the same way
after an `interrupt`. See Discoveries.

## 3. `shutdown` makes the process exit: NO-GO as is

The extension carried out `shutdown`: the busy turn was aborted (`bash` ended 593 ms after the write, `agent_end`, then
`prompt_result status=aborted`). **The process did not exit**, idle or busy, until the host sent its next command:

```
A (busy):  +41311 ms wrote [shutdown seq 3]  ...  +41906 ms agent_end  ...  +46313 ms sent get_state  +46339 ms exit code=0 signal=null
B (idle):  + 2230 ms wrote [shutdown seq 1]  ...  + 7231 ms sent get_state  + 7247 ms exit code=0 signal=null
```

In run 1, with no follow-up command, launch A was still running 35 s after the write and the probe killed it.
Launch B stayed up for the whole 15 s window.

Cause, from omp 19.2.1's bundled `rpc-mode`:

1. The rpc extension binding's `onShutdown` only sets `shutdown.requested = true` and disposes dictation.
2. The exit itself is `RpcShutdownCoordinator.checkShutdownRequested()`. It runs only `afterSerialCommand` (after the
   next host command) or when a tracked background task settles, then drains and calls `performShutdown`, which ends
   with `process.exit(0)`.
3. Nothing triggers it on its own.

Exit code 0; time to exit is 16-26 ms after the next command.

**Required change (host):** the GUI graceful end must not wait on `shutdown` alone. Close stdin (7), or, if the control
file's `shutdown` is kept, follow it with any rpc command (`get_state`). Closing stdin is simpler and covers both
cases. No extension change is needed.

## 4. Armed wake starts a turn with `CULT_WAKE_REMINDER`: GO (on a session not left paused)

On a fresh session (A, before any abort):

```
+  1009 ms  probe                  peer mail queued in the fake inbox; no wake armed
+  2837 ms  extension_ui_request   notify {"message":"Skitarii mail: 1 new message from Probe acolyte.","notifyType":"info"}
+  9011 ms  probe                  armed cult-wake.json wake=1
+ 10843 ms  agent_start
+ 10893 ms  message_end            custom/dm-cult-wake [Dark Mechanicus desktop] New Skitarii mail from a member of your cult run is waiting. ...
+ 13203 ms  tool_execution_start   dm_inbox_read {"unacknowledgedOnly":true}
+ 13297 ms  message_end            user Skitarii mail data (JSON). ... { "messages": [ { "id": "msg_p ...
+ 14902 ms  message_end            assistant received
```

- Unarmed mail started no turn in 8 s; the extension only raised the mail status and notification.
- The armed wake started a turn 1.8 s later. The watcher polls every 2 s.
- The turn opened with exactly the fixed reminder (`dm-cult-wake`, never peer text). The peer body then arrived as
  inert mail data, and the member replied.

After a control-file pause and resume, the reminder is shown at +30859 ms but no turn starts. This is the 2b cause, and
the 2b fix restores the wake: G woke at +34842 ms after rpc `resume`, and H woke after a person's prompt. While a run is
paused, main arms no wake (`cultWake.ts`: running runs only), so this matters only after resume.

## 5. `cult-status.json` flips working → idle: GO

On A: `idle` once `session_start` finished (when `get_state` answered), `working` at `agent_start` (+14996 ms), and
`idle` 1 s after the aborted turn's `agent_end`. Acolyte B also wrote `idle` at start. In rpc-ui, `ctx.agent.kind` is
`main` for the member's session, so `attachCultStatus` writes on the GUI path unchanged.

## 6. Appended rules in the system prompt: GO (needs the startFiles delta)

The marker line written to the instructions file shows in `get_state.systemPrompt` near its end:

- Magos: offset 14970 of 15111 characters.
- Acolyte: offset 14846 of 14989 characters.

The line reads: `"CULT-PROBE-RULES-MARKER-DM1144: you are the magos of a probe cult run. ..."`.

`--append-system-prompt <instructions>` already reaches rpc-ui. Today the GUI `startFiles` does not put the rules into
that file; see the delta below.

## 7. Graceful end with no PTY: GO, by closing stdin

| Case | Action | Exit |
|------|--------|------|
| C, idle | `stdin.end()` | 19 ms, code 0 |
| D, busy (`sleep 25` running) | `stdin.end()` | 60 ms, code 0; `bash` aborted 3 ms after the close |
| E, busy | rpc `abort` (answered in 68 ms), then `stdin.end()` | 85 ms after the abort, code 0 |
| F | rpc exit command | none exists: `get_available_commands` (84 commands) has no `exit` or `quit` |

This matches OMP's contract (`rpc.md`, Startup): on stdin close, pending requests are rejected, accepted commands are
drained, the session is disposed, and the process exits 0. In run 1, the same cases exited in 13, 47 and 60 ms.

## 8. Child pid for the crash ledger: GO on macOS/Linux; Windows unverified

- The spawned child's `pid` is omp itself. Its command line (`ps -o command= -p <pid>`) names the chat's
  `--session-dir`: the `cultLedger.ts` `endLeftover` marker matched, true for A and B.
- The child leads its own process group (`detached: startsOwnGroup()`, as `startAgentProcess` spawns it). After A
  exited, its group had no live members left.

Two host gaps:

1. **The GUI start returns no pid.** `AgentChatSessions.start` returns a snapshot; `JsonlProcess.pid` exists, but
   `Entry` does not expose it. `cultSupervisor.track` needs `launched.start.pid` for `ledger.addProcess`.
2. **Windows, unverified on this host.** `startAgentProcess` spawns `powershell.exe -EncodedCommand <job supervisor>`
   (`windowsAgentJob.ts`), so `AgentProcess.pid` is PowerShell's. PowerShell's command line does not contain the
   session folder, so `endLeftover` would refuse to kill it [INFERENCE from the code; not run on Windows]. Two things
   cover a crash anyway [INFERENCE]:
   - The job is `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, so omp dies with its supervisor.
   - omp exits on stdin EOF (7) when main's pipe closes.

   Options for the ledger on Windows:
   - (a) Have the supervisor report omp's own `ProcessId`; `ProcessInformation` already holds it. Recommended.
   - (b) Match the ledger marker against the supervisor's child.
   - (c) Record no GUI pid on Windows and rely on the job close.

## Exact deltas for s4-sessions

### `startFiles` (`src/main/agentChat/agentChatSessions.ts` :816-827)

Pass the cult rules exactly as the terminal does (`cultRulesOf`, `terminalSessions.ts` :572-574). A missing rules file
must fail the start.

```diff
   private async startFiles(entry: Entry, folder: string, reach: ReachTarget[] | undefined, repairCheckout: string | undefined): Promise<TerminalFiles> {
     const { chat } = entry, { deps } = this
     const cli = deps.cliFor(chat.folder)
+    const cultRules = chat.cultRunId === undefined ? {} : { cultRules: await this.step(entry, readCultRules(deps.userData, chat.id)) }
     const paths = await this.step(entry, writeTerminalFiles({ userData: deps.userData, chatId: chat.id, platform: deps.platform,
       folder, cli, role: chat.role, allowSave: chat.allowSave, orchestratesRun: chat.runId !== undefined,
       nameFirstPrompt: chat.titleStatus === 'pending', skitariiMail: launchHasMailbox(entry.protocol, chat.folder, reach),
-      transferEpicId: chat.transferEpicId, cardId: chat.cardId, conversation: chat.conversation, reach }))
+      transferEpicId: chat.transferEpicId, cardId: chat.cardId, conversation: chat.conversation, reach, ...cultRules }))
```

Nothing else in `startFiles` changes:

- `skitariiMail` is already `launchHasMailbox(...)`, which is true for a cult member: an OMP chat with a folder
  (`run.workDir`) and no reach. The ticket's "`skitariiMail:false`" does not hold for this code.
- `writeOmpFiles(..., { fresh: false, role })` already writes the Magos overlay for an `orchestrator` chat.
- The descriptor already carries `cultRole` (1).

Optional: `installSkitariiTheme` is irrelevant without a TUI.

### Launch spec (`agentChatLaunch.ts` `ompArgs`, `environmentFor`)

**No argument change.** The probe ran exactly `ompArgs`'s shape and every mechanism that depends on the launch worked:

- `--append-system-prompt <instructions>` carries the rules;
- `-e <extension>` and `--config <overlay>` reach the extension;
- `--session-dir <chat sessions>` is the crash-ledger marker;
- `--model` is the member's model;
- `DM_SKITARII_CLIENT_DESCRIPTOR` comes from `paths.omp.dmClient`, and `headless: true` drops `TERM`/`COLORTERM`.

The first message is the chat's `firstPrompt` (charter or mission), as `firstMessageFor` already sends.

Keep the launch without `--no-ui`, as `ompArgs` has it and the probe ran it. `--no-ui` was not probed: it makes
`ctx.hasUI` false and drops extension presentation updates (`rpc.md`), such as the mail status and notifications the
GUI shows.

### Host side: required for mechanisms 2, 3 and 8

1. **Resume:** after `control.send(chatId, { action: 'resume' })`, send rpc `{"type":"resume"}` to a GUI member's
   process (2b). This also covers the supervisor's `resendPause` → later resume.
2. **Ending:** see the Ctrl+D replacement below (3, 7).
3. **Pid:** expose the live `AgentProcess.pid` from the GUI start, as the terminal start returns `{ state: 'running',
   pid }`, so `cultSupervisor.track` can `ledger.addProcess`. On Windows, see 8.

## Replacement for Ctrl+D

The terminal ending (`cultLauncher.ts` `gracefulEnd`) has four steps:

1. Write the control file's `shutdown`.
2. Type `\x04` after `EXIT_KEYS_AFTER_MS` (2 s).
3. Wait up to `GRACEFUL_EXIT_MS` (5 s).
4. Kill the tree (`killPtyTree`).

For a GUI member, replace steps 2 to 4 with the GUI process's own stop, `AgentProcess.stop()` (`agentProcess.ts`
`shutdown`). It ends stdin, kills the tree after 3 s and is bounded at 5 s:

- **Recommended:** `endMember(chatId, { graceful: true })` for a GUI member does the following:
  1. Optionally write `shutdown` to the control file. The watcher then stops and the busy turn is aborted.
  2. Call `entry.process.stop()` at once, which ends stdin.
  3. omp drains, disposes the session and exits 0. Measured: 19 ms idle, 60 ms busy, 85 ms after an `abort`.
  4. `stop()` kills the tree (`killProcessTree`) if omp is still running 3 s later, and returns by 5 s in all cases.
     These are the same bounds as today's 5 s.
- Do **not** wait for the control-file `shutdown` to end the process on its own. In rpc mode it never does until
  another command arrives (3). If the control-file step is kept and the stdin close is delayed (for example the 2 s
  Ctrl+D slot), send `{"type":"get_state"}` after `shutdown`: the process then exits in 16-26 ms.
- An ungraceful end stays `stop({ force: true })`: an immediate tree kill.

## Limits and cleanup (c3)

- **Active time:** about 55 minutes from the first heartbeat (23:03 UTC) to this report. The three probe runs took
  5 min 44 s, 1 min 43 s and 2 min 13 s of wall time.
- **Model cost: $0.0114 measured, under the USD 3 limit.** It is summed from rpc `get_session_stats` cost across the
  three runs: $0.0051, $0.0019 and $0.0044. This is a lower bound: each launch's last stats were read before its final
  aborted turn ended. Launches B, C and F made no model turn.
- **Temp root:** each run deleted its temp root. `results.json` records `tempRootRemoved: true` for runs 1, 2 and 3,
  and no `dm-cult-rpc-ui-probe-*` folder remained in `$TMPDIR` afterwards.
- **Processes:** the probe signals only children it started, by their own process group (`kill(-pid)`). It did so once,
  in run 1, for launch A, the shutdown case that never exited. No other process was touched.
- **Not covered:**
  - a real Windows host (mechanism 8's Windows gap and `windowsAgentJob` are code-read only);
  - the real `dm` CLI and the real cult commands: the fake CLI answers mail only, so `cult_*` tools were checked as
    registered, not called;
  - petitions, `wind_down` and `conclude`. These use the same aside path as `resume`, so after a pause they need the
    same rpc `resume`. Without a pause they start turns as the wake did [INFERENCE].
