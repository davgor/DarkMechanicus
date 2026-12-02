# Codex `app-server` over stdio: live probe (DM-1094)

Observed 2026-12-02 on the Windows host, driving the Codex Desktop MSIX's bundled CLI from Node. This report pins the wire
behaviour that `codexProtocol.ts`, the fake codex and DM-s7-launch / DM-s7-sessions are written against.

**O** = observed on the wire in this probe (the transcripts behind the goldens). **I** = inferred. **UNPROVEN** = not
observed inside the budget; anything the translator builds on it must be treated as a guess.

## Budget, provenance and containment of the probe itself

| Item | Value |
| --- | --- |
| Probe start (first `app-server` spawn) | **2026-12-02T17:19:18Z** |
| Probe end (last codex process stopped) | **2026-12-02T18:05:19Z** (46 min of the 60 min limit) |
| Model turns | **12 of 12** (log below) |
| CLI | `C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\app\resources\codex.exe`, `codex-cli 0.171.0-alpha.13.2`, package `OpenAI.Codex` 26.1120.6357.0, resolved by hand from `(Get-AppxPackage OpenAI.Codex).InstallLocation` + `app\resources\codex.exe` (DM-s7-locate's `locateCodex()` not merged yet) |
| Working folder | a unique temp git repo `%TEMP%\dm1094-repo-<random>` (one commit), never the person's folders |
| Spawn | `child_process.spawn(codex.exe, ['app-server', ...CODEX_CONTAINMENT_ARGS], { stdio: 'pipe' })` from `scripts/spike/codex/probe.mjs` (no shell) |
| Child env | `OPENAI_API_KEY` / `CODEX_API_KEY` removed; dummy `DM_SESSION_TOKEN=dmg_probe`. `~/.codex/auth.json` was never read. |
| Policies | `sandbox: workspace-write`, `approvalPolicy: on-request` by default; `untrusted` on approval turns; `read-only` once (turn 4). Never `danger-full-access` or `--dangerously-bypass-approvals-and-sandbox`. |
| Answers | every server request was answered by the harness (`probe.mjs` `DEFAULT_ANSWERS` / per-scenario handlers); nothing waited for a person |

Turn log (`%TEMP%/dm1094/turns.log`, written by `Probe.turn()` before each `turn/start`):

| # | UTC | Scenario | Purpose |
| --- | --- | --- | --- |
| 1 | 17:22:41 | turn_text | one streamed text turn |
| 2 | 17:25:48 | approval_command (attempt 1) | command approval → accept, `node -e` env check: node is not on the PowerShell PATH, so the command ran and failed (`CommandNotFoundException`) |
| 3 | 17:30:48 | approval_decline | command approval → decline |
| 4 | 17:33:50 | approval_file (attempt 1) | `read-only` + `untrusted`: the model refused ("workspace is read-only") without calling apply_patch; no approval |
| 5 | 17:37:00 | env_override → golden `approval_command` | command approval → accept, PowerShell env check, **no** override (`config: {}`) |
| 6 | 17:41:01 | interrupt | `turn/interrupt` after the first agentMessage item |
| 7 | 17:44:03 | steer | `turn/steer` after the first delta |
| 8 | 17:47:04 | question | `item/tool/requestUserInput` in plan collaboration mode |
| 9 | 17:50:06 | models | `turn/start` `model` + `effort` override |
| 10 | 17:53:21 | approval_file (attempt 2) | `workspace-write` + `untrusted`: file change approval + `turn/diff/updated` |
| 11 | 17:57:24 | resume | new process, `thread/resume`, one turn asking for the previous reply |
| 12 | 18:01:05 | permissions | granular policy with `request_permissions: true`; the model reported no such tool |

No-turn runs: `containment` (twice), `resume_light` + `lock_holder` (concurrent), `tui_resume` (twice).

## Final containment list (DM-s7-launch copies this exactly)

```js
export const CODEX_DISABLED_PLUGIN_IDS = [
  'computer-use@openai-bundled',
  'unified-computer-use@openai-bundled',
  'browser@openai-bundled',
  'chrome@openai-bundled',
]
export const CODEX_CONTAINMENT_ARGS = [
  ...CODEX_DISABLED_PLUGIN_IDS.flatMap((id) => ['-c', `plugins.${id}.enabled=false`]),   // UNQUOTED key
  '-c', 'mcp_servers.node_repl.enabled=false',
  '-c', 'computer_use.default_app_access="deny"',
  '-c', 'notify=[]',
]
```

Plus `disabledPluginIds: CODEX_DISABLED_PLUGIN_IDS` and `approvalsReviewer: 'user'` on **every `turn/start`**.

### Correction 1: the quoted plugin key in the candidate list does not work

The candidate `-c plugins."computer-use@openai-bundled".enabled=false` (passed literally from Node, quotes included) is
**not** applied to the plugin. Codex's `-c` dotted-path parser keeps the TOML quotes as part of the key, so it creates a
second, unrelated entry. O, `config/read` of the first containment run:

```json
"plugins":{"computer-use@openai-bundled":{"enabled":true}, "\"computer-use@openai-bundled\"":{"enabled":false}, …}
```

and `plugin/list` still reported `computer-use@openai-bundled enabled=true` (likewise for the other three), while
`mcpServerStatus/list` (thread-scoped) showed the computer-use server **connected**:

```json
{"name":"cua_repl","pluginId":"unified-computer-use@openai-bundled","runtimeStatus":"connected","tools":["turn_ended","js","js_reset"]}
```

That run's transcript is kept outside the repo (`%TEMP%/dm1094/runs/containment_quoted.wire.jsonl`). The unquoted
form `plugins.computer-use@openai-bundled.enabled=false` is the one that works (proof below).

### Correction 2: `disabledPluginIds` is a `turn/start` field, not a `thread/start` field

`ThreadStartParams` has no `disabledPluginIds` (neither in the stable nor the `--experimental` schema); sending it is
silently ignored, and the `thread/start` **response** reports `"disabledPluginIds":[]` (O, every run). `TurnStartParams`
has it, and the first `turn/start` that carries it is acknowledged with `thread/settings/updated`:

```json
{"method":"thread/settings/updated","params":{"threadId":"01a237c7-…","threadSettings":{"disabledPluginIds":["computer-use@openai-bundled","unified-computer-use@openai-bundled","browser@openai-bundled","chrome@openai-bundled"],…}}}
```

The setting persists with the thread: a later `thread/resume` in a new process returned the same four ids in its
`disabledPluginIds` (O, `resume.out.jsonl` line 4). The `-c` plugin overrides are what disable the plugins before the
first turn; `disabledPluginIds` on `turn/start` is the second layer.

### Containment proof from the server (unquoted list, run `containment`, exact argv)

Argv as Node passed it (O, transcript meta):

```json
["app-server","-c","plugins.computer-use@openai-bundled.enabled=false","-c","plugins.unified-computer-use@openai-bundled.enabled=false","-c","plugins.browser@openai-bundled.enabled=false","-c","plugins.chrome@openai-bundled.enabled=false","-c","mcp_servers.node_repl.enabled=false","-c","computer_use.default_app_access=\"deny\"","-c","notify=[]"]
```

- `config/read {includeLayers:true}`: the top layer is `{"type":"sessionFlags"}` with exactly
  `{"plugins":{"computer-use@openai-bundled":{"enabled":false},"unified-computer-use@openai-bundled":{"enabled":false},"browser@openai-bundled":{"enabled":false},"chrome@openai-bundled":{"enabled":false}},"mcp_servers":{"node_repl":{"enabled":false}},"computer_use":{"default_app_access":"deny"},"notify":[]}`,
  above the user layer `C:\Users\<user>\.codex\config.toml` and the system layer `C:\ProgramData\OpenAI\Codex\config.toml`.
  The effective config shows `node_repl.enabled=false` (its command is the MSIX `cua_node\bin\node_repl.exe`),
  `computer_use.default_app_access="deny"`, `notify=[]`.
- `plugin/list {cwds:[repo], marketplaceKinds:['local']}`: `browser@openai-bundled`, `unified-computer-use@openai-bundled`,
  `chrome@openai-bundled`, `computer-use@openai-bundled` → `enabled=false, installed=true`. The person's other plugins
  stay as configured (`documents`, `pdf`, `spreadsheets`, `presentations`, `template-creator`, `codex-app-tools`,
  `visualize` enabled).
- `mcpServerStatus/list {threadId}` after `thread/start`: `codex_app` (codex-app-tools, `disabled`, 0 tools),
  `codex_apps` (the person's ChatGPT connectors, 294 tools, left on as shipped), `node_repl` (`disabled`, 0 tools).
  **No `cua_repl`, no computer-use or browser server.** A name filter over all 297 tool names for
  `computer|browser|chrome|cua|repl|screen|click|mouse|keyboard|playwright|navigate` matched only
  `codex_apps/github.reply_to_review_comment` and `codex_apps/chatgpt_space.reply_page_comment` (false positives on "repl").
- `thread/start` response `disabledPluginIds`: `[]` (see correction 2); `thread/settings/updated` after the first
  `turn/start`: the four ids.

Operational note (O): `plugin/list` **without** `marketplaceKinds` fetched the remote curated catalog (19,142 plugins) and
took **120 s** and **57 MB** in one stdout line; with `marketplaceKinds:['local']` it took 0.9 s. Never call it unfiltered
on a chat's hot path; `agentProcess.ts`'s 8 MiB line cap would drop that line.

## Observations

### 1. Framing — **newline-delimited JSON in both directions** (O)

Every `stdout` byte of every run parsed as one JSON object per `\n`-terminated line: no `Content-Length` header, no
`\r\n`, no partial or non-JSON lines (checked on the raw byte captures `*.stdout.raw`). Requests were written as one
JSON line each and accepted. `agentProcess.ts`'s JSONL framer (`frame()` / `deliver()`) fits; **no framing layer is
needed**. Wire quirks the translator must accept:

- No `"jsonrpc":"2.0"` member on any frame, in either direction (the bundle's `JSONRPCMessage.json` does not require it).
- Server notifications carry an extra top-level `emittedAtMs` (epoch ms) next to `method`/`params`.
- Server-to-client requests use their own integer id space starting at **0** per connection (`"id":0` for the first
  approval), independent of the client's ids. After the client's response the server emits
  `serverRequest/resolved {threadId, requestId}`.
- Large single lines exist: `mcpServerStatus/list` ≈ 1.08 MB, unfiltered `plugin/list` ≈ 57 MB.

### 2. `initialize` / `initialized` (O)

```json
→ {"id":1,"method":"initialize","params":{"clientInfo":{"name":"dark_mechanicus_probe","title":"Dark Mechanicus probe","version":"0.0.0"},"capabilities":{"experimentalApi":true,"requiredHumanApproval":true}}}
← {"id":1,"result":{"userAgent":"dark_mechanicus_probe/0.171.0-alpha.13.2 (Windows 10.0.26200; x86_64) dumb (dark_mechanicus_probe; 0.0.0)","codexHome":"C:/fixture\\.codex","platformFamily":"windows","platformOs":"windows"}}
← {"method":"remoteControl/status/changed","params":{"status":"disabled",…}}
→ {"method":"initialized"}
← {"method":"account/updated","params":{"authMode":"chatgpt","planType":"pro","reason":"workspaceRoutingReady"}}
```

`requiredHumanApproval: true` (with `experimentalApi`) was accepted without error; no `humanCommand` approval ever
appeared, so its effect is **UNPROVEN**. The `userAgent` embeds `$TERM` (`dumb` here). Response time ~0.2–0.6 s.

### 3. `thread/start` (O)

```json
→ {"id":2,"method":"thread/start","params":{"cwd":"C:/fixture","sandbox":"workspace-write","approvalPolicy":"on-request","approvalsReviewer":"user","developerInstructions":"You are being driven by an automated protocol probe. …","disabledPluginIds":[…ignored…]}}
← {"id":2,"result":{"thread":{"id":"01a237c7-a863-7f73-9160-82ca45e22707","sessionId":"01a237c7-…","preview":"","ephemeral":false,"historyMode":"paginated","modelProvider":"openai","model":"gpt-6.2-astra","reasoningEffort":"medium","status":{"type":"idle"},"path":"\\\\?\\C:/fixture\\.codex\\sessions\\2026\\12\\02\\rollout-….jsonl","cwd":"C:/fixture","cliVersion":"0.171.0-alpha.13.2","source":"vscode",…,"turns":[]},"model":"gpt-6.2-astra","modelProvider":"openai","serviceTier":null,"disabledPluginIds":[],"cwd":"C:/fixture","runtimeWorkspaceRoots":["C:/fixture"],"instructionSources":[],"approvalPolicy":"on-request","approvalsReviewer":"user","sandbox":{"type":"workspaceWrite","writableRoots":[],"networkAccess":false,"excludeTmpdirEnvVar":false,"excludeSlashTmp":false},…}}
← {"method":"thread/started","params":{"thread":{…same thread…}}}
← {"method":"mcpServer/startupStatus/updated","params":{"threadId":"…","name":"codex_apps","status":"starting",…}}
```

The thread id is a UUIDv7 and equals `sessionId`; `thread.path` is the rollout file. The model is the user
config's (`gpt-6.2-astra`/`medium`), **not** `model/list`'s `isDefault` model (`gpt-6.2-sol`). The response `sandbox` is
an object (`{"type":"workspaceWrite",…}`), while the request takes the string `workspace-write`.

### 4. One streamed turn (O, golden `turn_text`)

```text
→ turn/start {threadId, input:[{type:"text",text:"Reply with exactly the word: pong"}], disabledPluginIds, approvalsReviewer:"user"}
← thread/settings/updated            (first turn only, carries disabledPluginIds)
← {"id":3,"result":{"turn":{"id":"01a237c7-a924-…","status":"inProgress","items":[],"itemsView":"notLoaded",…}}}
← thread/status/changed {status:{type:"active",activeFlags:[]}}
← turn/started {threadId, turn:{id,…,status:"inProgress"}}
← item/started   {item:{type:"userMessage",id,content:[{type:"text",text:…}]}}
← item/completed {item:{type:"userMessage",…}}
← item/started   {item:{type:"agentMessage",id:"msg_0fb9…",text:"",phase:"final_answer"}}
← item/agentMessage/delta {threadId,turnId,itemId:"msg_0fb9…",delta:"pong"}
← turn/moderationMetadata
← item/completed {item:{type:"agentMessage",text:"pong",phase:"final_answer"},contentTokenCount:2}
← thread/tokenUsage/updated {tokenUsage:{total:{totalTokens:18133,inputTokens:18128,cachedInputTokens:13952,cacheWriteInputTokens:0,outputTokens:5,reasoningOutputTokens:0},last:{…},modelContextWindow:258400}}
← account/rateLimits/updated
← thread/readState/changed
← thread/status/changed {status:{type:"idle"}}
← turn/completed {threadId, turn:{id,items:[<final agentMessage only>],itemsView:"summary",status:"completed",durationMs:3844}}
```

`agentMessage.phase` is `commentary` for interim messages and `final_answer` for the reply. Deltas are token-sized.
`turn/completed.turn.items` is a **summary** (only the final agentMessage), not the turn's full item list.

### 5. Approvals (O, goldens `approval_command`, `approval_decline`, `approval_file`)

Commands run through **Windows PowerShell 5.1** (`powershell.exe -Command "<cmd>"`). With `approvalPolicy: untrusted`:

```json
← {"method":"thread/status/changed","params":{"threadId":"…","status":{"type":"active","activeFlags":["waitingOnApproval"]}}}
← {"method":"item/started","params":{"item":{"type":"commandExecution","id":"exec-a63b…","command":"\"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe\" -Command 'if ($env:DM_SESSION_TOKEN) { …","cwd":"C:/fixture","processId":null,"source":"agent","status":"inProgress","commandActions":[{"type":"unknown","command":"if ($env:DM_SESSION_TOKEN) { 'set' } else { 'unset' }"}],…}}}
← {"method":"item/commandExecution/requestApproval","id":0,"params":{"kind":"command","threadId":"…","turnId":"…","itemId":"exec-a63b…","startedAtMs":…,"environmentId":"local","command":"…","cwd":"C:/fixture","commandActions":[…],"proposedExecpolicyAmendment":["C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe","-Command","if ($env:DM_SESSION_TOKEN) { 'set' } else { 'unset' }"],"availableDecisions":["accept",{"acceptWithExecpolicyAmendment":{"execpolicy_amendment":[…]}},"cancel"]}}
→ {"id":0,"result":{"decision":"accept"}}
← {"method":"serverRequest/resolved","params":{"threadId":"…","requestId":0}}
← item/commandExecution/outputDelta {delta:"set"} , {delta:"\r\n"}
← item/completed {item:{type:"commandExecution",status:"completed",exitCode:0,durationMs:170,source:"unifiedExecStartup",aggregatedOutput:"set\r\n",processId:"57225"}}
```

- `item/started` for the command arrives **before** the approval request; the request's `itemId` links them.
- **Decline:** `{"decision":"decline"}` was accepted even though `availableDecisions` listed only `accept`,
  `acceptWithExecpolicyAmendment` and `cancel`. The item completes with `"status":"declined"`, `exitCode:null`, and stderr
  logs `ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(\"rejected by user\")" }`.
  The model continued the turn (replied "declined"). The translator should not hide Deny when `decline` is missing from
  `availableDecisions`.
- Turn 2's accept ran `node -e …`; PowerShell could not find `node`, and that command took ~125 s from accept to
  `item/completed status:"failed"` (three `thread/tokenUsage/updated` in between) [I: unified-exec polling]. Commands
  inherit the person's PATH, not Dark Mechanicus's.
- **File change** (turn 10, `workspace-write` + `untrusted`): `item/started {item:{type:"fileChange",id:"exec-7549…",changes:[{path:"C:/fixture\\hello.txt",kind:{type:"add"},diff:"hello\n"}],status:"inProgress"}}`, then
  `{"method":"item/fileChange/requestApproval","id":0,"params":{"threadId":"…","turnId":"…","itemId":"exec-7549…","startedAtMs":…,"reason":null,"grantRoot":null}}`.
  **The approval carries no paths or diff**: the translator takes them from the `fileChange` item with the same `itemId`.
  `accept` → `item/completed status:"completed"` → `turn/diff/updated`.
- Turn 4 (`read-only` + `untrusted`) produced no approval: the model refused, saying the workspace was read-only. For
  file approvals use `workspace-write` + `untrusted`.

### 6. `item/tool/requestUserInput` (O in plan mode, golden `question`)

Default collaboration mode: not attempted separately. With `turn/start.collaborationMode = {mode:"plan", settings:{model, reasoning_effort:"low", developer_instructions:null}}`
(`collaborationMode` is an **experimental** `TurnStartParams` field, so it needs `experimentalApi: true`):

```json
← {"method":"thread/status/changed","params":{…,"status":{"type":"active","activeFlags":["waitingOnUserInput"]}}}
← {"method":"item/tool/requestUserInput","id":0,"params":{"threadId":"…","turnId":"…","itemId":"call_d1fb…","questions":[{"id":"colour","header":"Colour","question":"Which colour do you prefer?","isOther":true,"isSecret":false,"options":[{"label":"Red (Recommended)","description":"Choose red."},{"label":"Blue","description":"Choose blue."}]}],"isBlocking":true,"autoResolutionMs":null}}
→ {"id":0,"result":{"answers":{"colour":{"answers":["Red (Recommended)"]}}}}
← serverRequest/resolved → … agentMessage "Red" → turn/completed
```

Plan mode replaces the developer instructions with Codex's "# Plan Mode (Conversational)" prompt (seen in
`thread/settings/updated.collaborationMode.settings.developer_instructions`). No `item/started` was emitted for the
question's `itemId`. Whether the tool is offered in the **default** mode is **UNPROVEN**.

### 7. `turn/plan/updated` and `turn/diff/updated`

- `turn/diff/updated` (O): emitted after the fileChange item completed and again just before `turn/completed`, each with
  the turn's whole unified git diff:
  `{"method":"turn/diff/updated","params":{"threadId":"…","turnId":"…","diff":"diff --git a/hello.txt b/hello.txt\nnew file mode 100644\nindex 0000000..ce01362\n--- /dev/null\n+++ b/hello.txt\n@@ -0,0 +1 @@\n+hello\n"}}`.
- `turn/plan/updated`: **UNPROVEN.** Turn 4's model said "No plan tool is available"; in turn 10 it skipped the optional
  plan step. The `plan_diff` golden therefore uses the observed diff frames plus **synthetic** `turn/plan/updated` frames
  built from the schema (`TurnPlanUpdatedNotification`: `{threadId, turnId, explanation: string|null, plan:[{step, status: "pending"|"inProgress"|"completed"}]}`),
  in `plan_diff.synthetic.out.jsonl`. `item/plan/delta` exists in the schema too, also unobserved.

### 8. `turn/interrupt` (O, golden `interrupt`)

Sent right after the first agentMessage `item/started`:

```json
→ {"id":4,"method":"turn/interrupt","params":{"threadId":"…","turnId":"01a237d8-7184-…"}}
← item/agentMessage/delta {delta:"At"}
← {"id":4,"result":{}}
← thread/status/changed {status:{type:"idle"}}
← {"method":"turn/completed","params":{"threadId":"…","turn":{"id":"01a237d8-7184-…","items":[],"itemsView":"notLoaded","status":"interrupted","error":null,"durationMs":4956}}}
```

**58 ms** from request to `turn/completed` (60 ms to the harness). The open agentMessage item **never gets
`item/completed`**: the translator must close open items itself on `turn/completed`.

### 9. `turn/steer` (O, golden `steer`)

```json
→ {"id":4,"method":"turn/steer","params":{"threadId":"…","expectedTurnId":"01a237db-3786-…","input":[{"type":"text","text":"Stop counting now and reply only with the word STEERED."}]}}
← {"id":4,"result":{"turnId":"01a237db-3786-…"}}
← item/started / item/completed {item:{type:"userMessage",content:[{text:"Stop counting now …"}]}}   (same turnId)
← … agentMessage "STEERED" … turn/completed {status:"completed"}
```

The steer stays in the same turn. As with interrupt, the agentMessage that was streaming when the steer landed
**never received `item/completed`**; a new agentMessage item carried the answer.

### 10. Process exit, then `thread/resume` in a new process (O, golden `resume`)

Closing stdin ended `app-server` with exit code **0** in all but one run, 30–50 ms after the last frame. The exception
was turn 10's process: still running 10 s after stdin closed, so the harness killed it (`signal: SIGTERM`, i.e.
TerminateProcess). Cause **UNPROVEN**; the launcher needs the `processTree.ts` kill fallback.

A new process resuming turn 1's thread:

```json
→ {"id":2,"method":"thread/resume","params":{"threadId":"01a237c7-a863-…","cwd":"C:/fixture","approvalPolicy":"on-request","sandbox":"workspace-write","approvalsReviewer":"user"}}
← {"method":"deprecationNotice","params":{"summary":"Full-history hydration is deprecated for paginated threads; use `excludeTurns: true`, then page with `thread/turns/list` and `thread/items/list`.","details":null}}
← thread/status/changed {idle}
← {"id":2,"result":{"thread":{…,"preview":"Reply with exactly the word: pong","turns":[{"id":"01a237c7-a924-…","items":[{"type":"userMessage",…},{"type":"agentMessage","text":"pong",…}],"itemsView":"full","status":"completed"}]},…,"disabledPluginIds":["computer-use@openai-bundled",…]}}
← thread/goal/cleared
```

History is **not** replayed as `item/*` notifications; it comes back inside the response's `thread.turns` (full
items). The next turn answered "pong", so the model context survived the restart.

### 11. `model/list`, efforts, and `model`/`effort` overrides (O, golden `models`)

`model/list {}` → `{"data":[…8 models…],"nextCursor":null}`. Each has `id`, `model`, `displayName`, `description`,
`hidden`, `isDefault`, `supportedReasoningEfforts:[{reasoningEffort, description}]`, `defaultReasoningEffort`,
`inputModalities`, `supportsPersonality`, `serviceTiers`, …. Observed models: `gpt-6.2-sol` (isDefault), `gpt-6.2-astra`,
`gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, … (all `hidden:false`). Efforts on every model:
`low, medium, high, xhigh, max, ultra`.

`turn/start {model:"gpt-6.2-astra", effort:"low"}` produced `thread/settings/updated {model:"gpt-6.2-astra", effort:"low"}`
**before** `turn/started`, so the override applies to **that same turn**, not only the next one. It persists:
`thread/read` afterwards reports `reasoningEffort:"low"` (thread started at `medium`).

### 12. `codex resume --no-daemon <threadId>` (the TUI) (O)

Run in a ConPTY (node-pty under Electron's Node, 160×50) with the same containment `-c` list, no keystrokes:

- With the inherited `TERM=dumb`, the TUI stops at `WARNING: TERM is set to "dumb". Codex's interactive TUI may not work in this terminal. Continue anyway? [y/N]:`.
  **The terminal toggle must set `TERM=xterm-256color`** (or another real terminal) in the pty env.
- With `TERM=xterm-256color` it printed `>_ OpenAI Codex (v0.171.0-alpha.13.2)`, `Resuming session…`, then the app-server
  thread's history (`› Reply with exactly the word: pong` / `• pong  Worked for 3s`) and the model line
  `GPT-6.2-Astra medium · ~\AppData\Local\Temp\dm1094-repo-…`. **It opens the same thread** that app-server created.
- Processes (`Win32_Process` where name like `codex*`): before = the Codex Desktop app's own processes (app-server pid
  5264, exec-server 12444, code-mode-host 9996, computer-use-swift 13372, windows-sandbox-service 5596). During = those
  plus **one** `codex.exe resume --no-daemon …` (pid 15012). After the `taskkill /t /f` = the original set only. **No
  shared daemon was started, and none outlived the TUI.**

### 13. stderr and exit codes (O)

Normal runs write nothing to stderr. Seen: one `ERROR codex_core::tools::router … Rejected("rejected by user")` per declined
command, and on a lock conflict
`ERROR codex_core::session::session: failed to initialize thread persistence: thread-store conflict: thread <id> already has an active writer`
plus `ERROR codex_core::session: Failed to create session: …`. Lines are tracing-formatted
(`<RFC3339> LEVEL target: message`). Exit codes: 0 on stdin EOF (see 10 for the one exception).

### 14. `DM_SESSION_TOKEN` reachability — **reaches commands by default** (O)

With no `shell_environment_policy` anywhere (`config/read`: every field `null`) and no override (`config: {}` on
`thread/start`), the PowerShell command `if ($env:DM_SESSION_TOKEN) { 'set' } else { 'unset' }` printed **`set`**
(`aggregatedOutput:"set\r\n"`, turn 5; the value itself was never printed). The `*KEY*`/`*SECRET*`/`*TOKEN*` default
excludes did **not** apply at this version, so **no override is needed**. Corollary [I]: anything secret in the
child env reaches every command, which is why the launcher must keep stripping `OPENAI_API_KEY`/`CODEX_API_KEY`.

### 15. `thread/resume` light mode, unknown ids and the writer lock (O, golden `resume_errors`)

- `excludeTurns: true`: `thread.turns: []`, plus `initialTurnsPage`, `turnsBackwardsCursor` and `itemsBackwardsCursor`
  (`{"requestedThreadId":…,"rolloutOrdinal":19,"includeAnchor":true,"scope":{"kind":"turns"}}`). Response **2,489 bytes**
  against 3,169 bytes for the full resume of the same two-turn thread.
- **Unknown thread (valid UUID)** — pinned for DM-s7-sessions' fallback:
  `{"error":{"code":-32600,"message":"no rollout found for thread id 00000000-0000-7000-8000-000000000000"},"id":3}`
- Malformed id: `{"error":{"code":-32600,"message":"invalid session id: invalid character: expected an optional prefix of `urn:uuid:` followed by [0-9a-fA-F-], found `n` at 1"},"id":4}`
- **Held by another process** (a second `app-server` had resumed the thread): `{"error":{"code":-32600,"message":"thread 01a237c7-a863-7f73-9160-82ca45e22707 already has an active writer"},"id":2}`.
  Lock files: `~/.codex/thread-writer-locks/<threadId>.lock` (plus `.coordination.lock`). The lock went away when the
  holder exited; turn 11 resumed the same thread after turn 1's process had ended.
- All three errors share code **-32600**, so the fallback to a new thread must match the message prefix
  `no rollout found for thread id`, not the code. The active-writer error must **not** start a new thread.

### 16. Other server requests

Only `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` and `item/tool/requestUserInput` appeared.
`mcpServer/elicitation/request`, `item/tool/call`, `applyPatchApproval`, `execCommandApproval`,
`account/chatgptAuthTokens/refresh`, `attestation/generate`: **UNPROVEN** (none was triggered, and no MCP tool was
called). Notifications seen across all runs: `remoteControl/status/changed`, `account/updated`, `thread/started`,
`mcpServer/startupStatus/updated`, `thread/settings/updated`, `thread/status/changed`, `turn/started`, `item/started`,
`item/completed`, `item/agentMessage/delta`, `item/commandExecution/outputDelta`, `turn/moderationMetadata`,
`serverRequest/resolved`, `skills/changed`, `thread/tokenUsage/updated`, `account/rateLimits/updated`,
`thread/readState/changed`, `turn/diff/updated`, `turn/completed`, `thread/goal/cleared`, `deprecationNotice`.
Item types seen: `userMessage`, `agentMessage`, `reasoning` (empty `summary`/`content`), `commandExecution`, `fileChange`.

### 17. Permissions request — **UNPROVEN**

`approvalPolicy: {granular:{sandbox_approval:true, rules:true, skill_approval:true, request_permissions:true, mcp_elicitations:true}}`
with `sandbox: read-only` was accepted (echoed in `thread/settings/updated`), but the model said "The `request_permissions` tool is unavailable"
and no `item/permissions/requestApproval` arrived. From the schema only: params
`{threadId, turnId, itemId, startedAtMs, environmentId, cwd, reason, permissions}`; response
`{permissions:{fileSystem?, network?}, scope:"turn"|"session", strictAutoReview?}`.

## Fields the translator must treat as optional or variable

- `thread/start` result `disabledPluginIds` is `[]` even when containment is on; read the effective list from
  `thread/settings/updated` or the resume result.
- `turn/completed.turn.items` is a summary (`itemsView:"summary"`) or empty (`"notLoaded"`, on interrupt). Do not rebuild
  the transcript from it.
- Open items can end without `item/completed` (interrupt, steer).
- `item/fileChange/requestApproval` has `reason: null`, `grantRoot: null` and no paths or diff.
- `commandExecution`: `processId`, `exitCode`, `durationMs`, `aggregatedOutput` are `null` until completion (and stay
  `null` on decline); `source` changes from `agent` to `unifiedExecStartup`.
- `availableDecisions` may omit `decline` even though `decline` is honoured.
- Notifications carry a non-standard `emittedAtMs`; no `jsonrpc` member anywhere.
- `requestUserInput`: `autoResolutionMs` is null (deprecated in favour of `isBlocking`); `options` may be null by
  schema; `isOther` may be true.
- `thread.path` and `codexHome` are absolute user paths (redacted to `C:/fixture` in the goldens).

## Committed artifacts

- `src/main/agentChat/__fixtures__/codex/schema/`: `codex app-server generate-json-schema --out` at 0.171.0-alpha.13.2
  (stable surface, no `--experimental`; `collaborationMode` and the other experimental fields are therefore absent from it).
- Golden pairs (`<scenario>.in.jsonl` = what the client wrote to stdin, `.out.jsonl` = codex's stdout), produced by
  `node scripts/spike/codex/probe.mjs golden <run> <scenario>` with every user path replaced by `C:/fixture` and any
  `dmg_`/`at_`/`ka_` token masked (none occurred). Ids are as observed.

  | Scenario | Source run | Notes |
  | --- | --- | --- |
  | `turn_text` | turn 1 | |
  | `approval_command` | turn 5 | accept; PowerShell env check |
  | `approval_decline` | turn 3 | decline |
  | `approval_file` | turn 10 | fileChange approval + `turn/diff/updated` |
  | `question` | turn 8 | plan mode |
  | `plan_diff` | turn 10 | `plan_diff.in.jsonl` observed; **`plan_diff.synthetic.out.jsonl` = observed turn 10 frames + synthetic `turn/plan/updated`** |
  | `interrupt` | turn 6 | |
  | `steer` | turn 7 | |
  | `resume` | turn 11 | new process |
  | `resume_errors` | no turn | active writer, unknown id, malformed id |
  | `models` | turn 9 | `model/list` + override |
- `scripts/spike/codex/probe.mjs`: the harness, with the exported `CODEX_DISABLED_PLUGIN_IDS` / `CODEX_CONTAINMENT_ARGS`.
- `src/main/agentChat/__fixtures__/codex/fixtures.test.ts`: every golden line is JSON, matches the bundle's
  `JSONRPCMessage.json`, and contains no `dmg_`/`at_`/`ka_` token or `C:\Users\` path.
