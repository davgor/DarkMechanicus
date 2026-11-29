# Antics ImageGen probe: can an agent drive the person's signed-in Codex ImageGen unattended?

Recorded on 2026-11-29 (UTC) for the agent-chat epic, Sprint 6 (ticket DM-1072), on the Windows execution host. Branch `work2/dm-1072`, started from `origin/sprint/agent-gui-s6` at `6125f588`.

## Decision: **GO**

An agent on this host runs `codex exec` non-interactively, Codex's built-in `image_gen` tool generates the PNG, the file lands in `%USERPROFILE%\.codex\generated_images\<session id>\exec-<uuid>.png`, and the wrapper finds it through the session id that `codex exec --json` reports. A reference-image run kept the mascot's identity, and a framing edit of that output kept identity, poses and true alpha. No API key was set, read or used: Codex is signed in with ChatGPT (subscription), and the wrapper deletes `OPENAI_API_KEY` and `CODEX_API_KEY` from the child environment.

The art tickets use `scripts/antics/imagegen.mjs` (see [The wrapper](#the-wrapper)).

## Prior evidence

The Cults epic (`ep_01m7gnwzbth5hqr5jjf9vf48v9`, branch `origin/sprint/cults-s1`, now on `main`) already generated the Magos, Acolyte `salute`/`type` and chamber atlases with ImageGen through `codex exec -i <image> …`. Its record is [docs/mascot-sprites.md](../mascot-sprites.md) (sections "Magos atlases (DM-661)", "Acolyte salute and type (DM-662)" and "Chamber scenery (DM-662)"). This probe reuses that invocation: image inputs with `--image`, the identity reference `build/mechanicus-cute-master.png`, and the mascot's 78 % framing-edit prompt. What is new here: the contained flags, deleting the API keys from the child environment, picking the output by session id, and the sha256 and C2PA records. Before this probe `%USERPROFILE%\.codex\generated_images` did not exist on this host, so the Cults originals are not kept locally any more. Only their file names and session ids in `docs/mascot-sprites.md` remain.

## Steps

All times are UTC, 2026-11-29. Generation times are the wrapper's own `startedAt`/`finishedAt` around the `codex exec` child.

### 1. Find Codex

| Route (in order) | Command | Result |
| --- | --- | --- |
| 1. PATH | `where codex` | `INFO: Could not find files for the given pattern(s).` (also not on the Git Bash PATH) |
| 2. MSIX app package | `(Get-AppxPackage OpenAI.Codex).InstallLocation` + `\app\resources\codex.exe` | `C:\Program Files\WindowsApps\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\app\resources\codex.exe` (package version 26.1120.6357.0) **← used** |
| 3. Config | `CODEX_CLI_PATH` in `~/.codex/config.toml` | Same path (not needed) |

- `codex.exe --version` → `codex-cli 0.171.0-alpha.13.2` (0.41 s).
- `codex.exe login status` → `Logged in using ChatGPT`.
- Plan tier: `pro`. This is the `chatgpt_plan_type` claim of the stored sign-in. Only that claim was printed, and no token was printed or copied.
- `@openai/codex` was not installed. The path contains the app version, so the wrapper resolves it again on every run.

### 2. Unattended run, and the exact argv

The prompt goes on stdin (`-`), and reference images come last so that `--image` takes nothing else. Exact argv of the final runs, as recorded in their provenance:

```text
codex.exe exec --json --skip-git-repo-check --sandbox read-only --color never
  -c mcp_servers={"node_repl"={enabled=false}}
  -c plugins={"codex-app-tools@openai-bundled"={enabled=false},"browser@openai-bundled"={enabled=false},"unified-computer-use@openai-bundled"={enabled=false},"chrome@openai-bundled"={enabled=false},"visualize@openai-bundled"={enabled=false},"computer-use@openai-bundled"={enabled=false},"documents@openai-primary-runtime"={enabled=false},"pdf@openai-primary-runtime"={enabled=false},"spreadsheets@openai-primary-runtime"={enabled=false},"presentations@openai-primary-runtime"={enabled=false},"template-creator@openai-primary-runtime"={enabled=false}}
  -c notify=[]
  --disable plugins --disable remote_plugin --disable apps --disable computer_use
  --disable browser_use --disable browser_use_external --disable in_app_browser
  - [--image <ref.png>]...
```

Environment: the parent environment with `OPENAI_API_KEY` and `CODEX_API_KEY` deleted (matched case-insensitively). Working directory: a fresh, empty `%TEMP%\imagegen-*` folder, removed after the run, so a trusted repository's `.codex/config.toml` (this repository's defines the Dark Mechanicus MCP servers) can never load. The evidence runs below ran from the probe folders outside any repository, and the proof run after the review fixes ran from the temp folder. No `--dangerously-*`, `--approve-for-me`, `workspace-write` or `danger-full-access` flag is passed. The person's `config.toml` is only read, to list its MCP servers and plugins; it is never written. If it defines an MCP server in a form the wrapper cannot read (an inline table, dotted keys, a `[mcp_servers]` table or a spaced header), the wrapper refuses to run instead of running with that server enabled.

**Containment checked by Codex itself, before the runs.** `codex app-server` with the same overrides was asked `config/read` (JSON-RPC over stdio). It returned the effective config:

```text
notify = []
mcp_servers = {"node_repl":{"enabled":false}}
plugins = {all 11 configured plugins: {"enabled":false}}
features = {"apps":false,"browser_use":false,"browser_use_external":false,"computer_use":false,"in_app_browser":false,"plugins":false,"remote_plugin":false,…}
```

Without overrides the same call returns the person's `notify` (`…\codex-computer-use.exe turn-ended`), `node_repl` enabled and all 11 plugins enabled. `codex debug prompt-input` with the overrides shows that the model sees no `mcp__node_repl`/`mcp__cua_repl` tools, no computer-use or browser tools, and only the `imagegen`, `openai-docs`, `skill-creator` and `skill-installer` system skills.

*Found and fixed during the probe.* A dotted override such as `-c plugins."browser@openai-bundled".enabled=false` does **not** disable the plugin. `config/read` showed that it creates a new key whose name keeps the literal quotes (`"\"browser@openai-bundled\""`), and the real plugin stays enabled. The wrapper therefore passes one inline table per section (`-c plugins={"<id>"={enabled=false},…}`), which Codex merges into the configured table. `-c mcp_servers={}` does not remove servers either (it merges as well). The first three generations (attempt 1, below) ran with the dotted form, and also **without `--disable remote_plugin`**, which was added at the same time. They were still contained by `--disable plugins`, and `debug prompt-input` showed no plugin tools. The three evidence runs were repeated with the corrected argv.

Step 2 prompt (`--name grid`, no reference):

> Use the built-in image_gen tool exactly once to generate one PNG image: canvas exactly 1536x1024 pixels, fully transparent background (alpha 0 everywhere outside the shapes), a simple test grid of 3 columns by 2 rows of 512x512 cells, each cell containing one centered filled circle of a different flat colour (red, orange, yellow, green, blue, purple) with a thin dark outline, at least 60 transparent pixels between each circle and its cell edges. No text. Do not run shell commands, do not write or copy files, and do not use any tool other than image_gen. When done, reply with one line: the generated image's file path.

Result: exit code 0, **31.8 s**, `turn.completed` usage `input_tokens 31472 (cached 29696), output_tokens 301`. The `--json` stream held only `thread.started`, `turn.started`, two `agent_message` items and `turn.completed`. The session rollout (`~/.codex/sessions/…/rollout-…-<session id>.jsonl`) shows the tool use that the stream does not: **one `functions.exec` code-mode call per run**, and its only action was `await tools.image_gen__imagegen({…})` (with `referenced_image_paths` for the reference and edit runs). There was no shell command and no file change. This holds for all six runs. That call carries the model's **rewritten** prompt, not the prompt file verbatim (for example, it turned "at least 60 transparent pixels" into explicit circle centres and a 180 px radius). The wrapper therefore records those calls as `imageGenCalls` next to `prompt`. The model's final message was the generated file's path.

### 3. Where the output lands, and the provenance id

- **Directory:** `%CODEX_HOME%\generated_images\<session id>\` (here `C:\Users\davgo\.codex\generated_images\…`). `<session id>` is the `thread_id` of the run's first JSONL event, `{"type":"thread.started","thread_id":"01a224df-326a-7ea2-9825-322c15c4be9b"}`.
- **File name:** `exec-<uuid>.png`, as in the mascot's provenance.
- **Provenance id:** `<session id>/exec-<uuid>.png`, for example `01a224df-326a-7ea2-9825-322c15c4be9b/exec-84c2dc24-4ab0-4b00-967e-5eed4c9709fb.png`. The wrapper reads the directory named by the session id and never picks files by modification time. Each run's directory held exactly one PNG.

### 4. Reference image (identity)

Reference `build/mechanicus-cute-master.png` (sha256 `7d30eed5e3e9…`), `--name wave`. Prompt (the DM-662 Acolyte opening, with a wave action):

> Use the built-in image_gen tool exactly once. The attached image is the identity reference: the chibi red-hooded tech-priest mascot. Create a polished 2D six-frame animation atlas of this same mascot, keeping the big red hood with ivory stepped trim, dual green and gold lenses, dark respirator and segmented tubes, red robe with ivory hem, brass skull cog clasp, dark gloves and gold-edged boots, same identity, proportions and painted style. Action: a gentle idle wave loop (1 relaxed, 2 right hand rising, 3 hand raised waving left, 4 hand waving right, 5 hand lowering, 6 relaxed). Layout: canvas exactly 1536x1024 pixels, 3 columns by 2 rows of 512x512 cells, one complete full-body character per cell, row-major, fully transparent background (alpha 0 outside the character, no floor, no shadow, no checkerboard), nothing clipped. No text. Do not run shell commands, do not write or copy files, and do not use any tool other than image_gen. When done, reply with one line: the generated image's file path.

Result: exit 0, **40.5 s**. Inspection: all six cells show the master's character. It keeps the red hood with the ivory step border, the green left lens and gold right lens in brass rims, the grilled grey respirator, the segmented tubes, the skull-cog clasp with its hanging key, the red robe with the ivory step hem, dark gloves and gold-edged boots, in the same painted chibi style and proportions. **Identity kept.** Two weaknesses, recorded for the art tickets: the wave reads as a hand raised near the face rather than an open-palm wave (attempt 1 drew open palms), and the hood reaches 13 px from the cell top, which is why the mascot pipeline adds a framing edit.

### 5. Framing edit

The only input and edit target is the step-4 output (`wave.png`, sha256 `cc897246c86b…`), `--name wave-framed`. Prompt (the mascot's `idle.png` framing prompt):

> Use the built-in image_gen tool exactly once to edit the attached image, which is the only input and the edit target. Preserve the six wave poses and all character details, identity, pose differences, 3x2 grid, colors and canvas. In every 512x512 cell uniformly shrink the complete pose to about 78%, center it, and leave at least 28 transparent pixels on all four sides, especially above the hood and under the boots. Keep the 1536x1024 canvas. Do not crop, redraw, duplicate, rotate, flip, or change gestures. Preserve genuine transparent alpha outside the character. […same closing as step 2]

Result: exit 0, **31.2 s**. The subject height (alpha > 16) went from 446 px to 389 px (87 %). The edit kept the poses, the gestures and the identity, and the margin rose from 13 px to 46 px on every side. Attempt 1's edit shrank to 77 % (468 → 360 px).

### 6. Alpha (decoded with `node:zlib`)

Decoded with `decodePng` from `scripts/mascotFrames.mjs`. Bounds are per 512 × 512 cell with alpha > 16. "Band max" is the highest alpha in each cell's 20 px edge band.

| Image | Size, type | Corner alpha | alpha 0 | Cell bounds (cell 1) | Min margin | Band max | Centre alpha |
| --- | --- | --- | --- | --- | --- | --- | --- |
| grid (step 2) | 1536×1024 RGBA (colour type 6) | 0, 0, 0, 0 | 53.6 % | (69,82)-(456,474) | 37 px | 0–1 | 254 |
| wave (step 4) | 1536×1024 RGBA | 0, 0, 0, 0 | 59.7 % | (79,13)-(433,459) | 13 px | 254 (hood near the top edge) | 253 |
| wave-framed (step 5) | 1536×1024 RGBA | 1, 0, 1, 2 | 38.8 % | (102,46)-(406,435) | 46 px | 2–4 | 253 |

All three images have true alpha: the corners and backgrounds are transparent, the subjects are opaque, and nothing is painted on the background. The magenta composites attached as evidence show it. Observed limits: ImageGen never writes alpha 255 (subjects peak at 253–254). The edit left faint haze (alpha 1–4) in the margins, invisible but present. The Magos pipeline removed this kind of haze with a background-cleanup edit (docs/mascot-sprites.md). The grid kept 37 px of margin where 60 was asked for.

### 7. No API key

- The host environment has no `OPENAI_API_KEY` or `CODEX_API_KEY`: not in the agent shell (`env` names), and not in the User or Machine environment (`[Environment]::GetEnvironmentVariable` returned false for both names in both scopes).
- `~/.codex/auth.json` has `auth_mode: chatgpt`, and its `OPENAI_API_KEY` field is empty. `codex login status` prints `Logged in using ChatGPT`.
- The wrapper deletes both variables from the child environment, whatever their case (`childEnv`). `imagegen.test.mjs` sets both in the parent and checks that the stub never sees either.
- The runs used the skill's **built-in `image_gen`** mode, which needs no `OPENAI_API_KEY`. The skill's fallback (`scripts/image_gen.py`, which needs a key) was never used: no run had a shell-command item, and the sandbox is read-only.

## Runs and observed limits

Seven ImageGen generations count toward the S6 ceiling of 180: 5 generations and 2 edits. The seventh is the proof run after the review fixes (temp working folder, fail-closed MCP parsing, `imageGenCalls`).

| Run | Provenance id | Time | Output sha256 | C2PA (`caBX`) |
| --- | --- | --- | --- | --- |
| attempt 1, step 2 | `01a224db-cd4a-77d1-b631-51ae678f1224/exec-8a805696-3be3-4da3-a03b-2bb7f8a66bfb.png` | 31.9 s | `63be3a45…` | present |
| attempt 1, step 4 | `01a224dc-8a7a-7a82-a40f-842cad8b497f/exec-ab75bf64-c3c1-4368-87da-276fa2886cc3.png` | 41.7 s | `267a9281…` | present |
| attempt 1, step 5 | `01a224dd-5b0b-7e42-9a54-d624bc30909c/exec-8286ae8c-061c-48fd-ba39-d05fece9504c.png` | 34.2 s | `b3849120…` | present |
| **evidence**, step 2 `grid` | `01a224df-326a-7ea2-9825-322c15c4be9b/exec-84c2dc24-4ab0-4b00-967e-5eed4c9709fb.png` | 31.8 s | `a5e4f0f3343c84103195c01d9385a524eee03be21649e4b09f8b5c4445605f44` | present |
| **evidence**, step 4 `wave` | `01a224df-b130-7b11-8e9f-b82e8c99c215/exec-6ef4d4ff-1c6d-4b2e-9d0f-ded474b42c4c.png` | 40.5 s | `cc897246c86bbb0bed3c5ab010fe77b15355161ff64189795892d0b1a771db5d` | present |
| **evidence**, step 5 `wave-framed` | `01a224e0-5219-76b2-9114-50319ac0e8a0/exec-d7192720-81d2-4c5d-b02e-efe366e317c6.png` | 31.2 s | `2221bbccd2d0df1f15d21676905abf3fbadab893ed098569798bfe7fdff44000` | present |
| **proof after review fixes**, step 2 `grid` | `01a224f3-a752-7e10-a427-c930f55b8ebe/exec-a6b16383-4ca5-45f6-8af6-3052c3de82ac.png` | 26.8 s | `8c6a1ca2b019bc6c53bd0ba465db567c2727c66c6231e497a12d9c59504a98b1` | present |

- **Time per image:** 27–42 s wall time, including Codex start-up. Runs went one at a time. The proof run started Codex in `%TEMP%\imagegen-*`. Afterwards no `imagegen-*` folder was left in `%TEMP%`, its record held one `imageGenCalls` entry, and its PNG is 1536×1024 RGBA with transparent corners and a 55 px margin.
- **Usage and rate limits:** no rate-limit, usage-limit or quota text appeared in any run's events or stderr. Each turn reported about 31–38 k input tokens (29–32 k cached) and 300–430 output tokens. The CLI reports no image quota.
- **C2PA:** every output carries a `caBX` chunk (the C2PA manifest). The wrapper records `c2pa: true|false` for each file.
- **Ownership:** OpenAI's [Terms of Use](https://openai.com/policies/terms-of-use/), "Ownership of content": "As between you and OpenAI, and to the extent permitted by applicable law, you (a) retain your ownership rights in Input and (b) own the Output. We hereby assign to you all our right, title, and interest, if any, in and to Output."
- **Copies:** the wrapper copies the PNG unchanged (output sha256 = source sha256 in every record). The originals stay in `generated_images`.

## The wrapper

`scripts/antics/imagegen.mjs` (development time only; the app never runs it):

```text
node scripts/antics/imagegen.mjs --prompt-file <file> --out <dir> [--ref <png>]... [--name <base>]
     [--provenance <json>] [--log <file>] [--codex <exe>]
```

- Resolves Codex the same way on every run: PATH (only `codex.exe`, or `codex` on POSIX; an npm `codex.cmd` shim cannot be spawned without a shell), then the `OpenAI.Codex` app package, then `CODEX_CLI_PATH`. `--codex` overrides the resolution, for the tests' stub.
- Runs the contained argv above in a fresh empty temp folder (removed afterwards), with the prompt file on stdin, each `--ref` as `--image`, and the API keys deleted from the child environment. It refuses to run if `config.toml` defines an MCP server in a form it cannot read.
- Takes the session id from `thread.started` and copies every PNG in that session's directory into `--out`. With `--name`, the copy is `<name>.png` (`<name>-<n>.png` when there are several); without it, the copy keeps its `exec-<uuid>.png` name. It fails when no PNG is there.
- Appends one record per PNG to the `--provenance` JSON array (default `<out>/provenance.json`): `id`, `sessionId`, `sourceFile`, `sourceSha256`, `outFile`, `outSha256`, `width`, `height`, `c2pa`, `codexVersion`, `codexPath`, `codexRoute`, `argv`, `prompt`, `promptFile`, `imageGenCalls` (the code of each `image_gen` call in the session rollout, which holds the prompt ImageGen actually received), `references` (file and sha256), `startedAt`, `finishedAt`, `durationMs`, `usage`. With `--log`, it also saves the raw JSONL and stderr.
- Art tickets: record the sha256 of the committed file as well. If a committed asset is not a byte-for-byte copy, its hash differs from `outSha256`.

`scripts/antics/imagegen.test.mjs` runs the wrapper against a stub Codex (a Node script that writes a PNG into its session directory and a rollout file, and prints the events). It never calls Codex. It covers:

- argument parsing and the contained argv;
- an empty config;
- refusing MCP definitions it cannot read (inline table, `[mcp_servers]`, dotted keys, spaced headers, a sub-table of an unknown server);
- the three lookup routes in order, the ignored `codex.cmd` shim, and the error when all routes fail;
- deleting the API keys;
- the stub starting in an empty temp folder outside the repository, which is gone afterwards;
- reading the session id and the rollout's `image_gen` calls;
- the PNG and C2PA facts;
- copying into `--out` and appending to the provenance file while ignoring a newer PNG in another session;
- failing when no PNG landed.

## Not exercised

- **"Codex missing or not signed in" (NO-GO path).** Codex is present and signed in on this host, so the NO-GO branch was not run. If all three routes fail, the wrapper throws `Codex CLI not found on PATH, in the OpenAI.Codex app package or as CODEX_CLI_PATH in config.toml`. A non-zero `codex exec` exit (for example after a sign-out) throws with the exit code and the end of stderr. What a signed-out exec actually prints is unobserved.
- The `notify` hook was checked as empty in the effective config (`config/read`). That the hook process never started during the runs was not observed separately.
