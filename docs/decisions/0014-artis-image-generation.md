# 0014 — Artis image generation: Codex ImageGen by default, local FLUX.2 [klein] 4B as the fallback

- **Status:** proposed (DM-1193 investigation; the orchestrator adopts it when it accepts the ticket)
- **Date:** 2026-12-04
- **Decision: GO** for route (a). Every required question has an observed answer below. Route (c) is GO as the fallback, with the limits in [Q2](#q2-turnaround-consistency).

## Context

Artis turns a prompt into **concept images**, lets the deciding party (the person in a top-level chat, the Magos when
summoned) pick one, and then makes a **four-view turnaround** (front, side, back, three-quarter) of that pick for the
image-to-3D step (DM-1194/DM-1203). This record chooses the generator. The candidates were:

- **(a)** the person's signed-in **Codex CLI ImageGen**, driven the way `scripts/antics/imagegen.mjs` does it
  ([0010](0010-antics-art.md), [probe](../reports/antics-imagegen-probe.md));
- **(b)** hosted paid image APIs: out of scope (person, 2026-12-04). Recorded only as a future seam;
- **(c)** a local model on Apple Silicon with weights licensed for commercial use. Two were run:
  **FLUX.1 [schnell]** (Apache-2.0, text only) and **FLUX.2 [klein] 4B** (Apache-2.0, text and reference-image
  editing), both through **mflux** (MIT) on MLX. FLUX.1 [dev], FLUX.1 Kontext [dev] and FLUX.2 [klein] 9B are
  non-commercial and were excluded.

Every image, provenance file and metadata file is committed under
[`docs/reports/artis-image-generation/`](../reports/artis-image-generation/) (23 MB, full-size originals).

## Host and pins

Recorded 2026-12-04 between 22:15 and 22:47 UTC (about 32 minutes of the 150-minute limit) on the person's Mac, from
the shell of an OMP task subagent (`Acolyte:DM-1193`), worktree `work/artis-dm-1193` from
`sprint/artis-modelling-persona-s1` at `bc863076`.

| Item | Command | Observed |
| --- | --- | --- |
| OS | `sw_vers` | macOS 27.2.1, build 26B131 |
| Arch / CPU / RAM | `uname -m`, `sysctl -n machdep.cpu.brand_string hw.memsize` | arm64, Apple M1 Max, 68 719 476 736 bytes (64 GB) |
| Node | `node --version` | v24.8.0 |
| System Python | `python3 --version` | 3.9.6 (too old for mflux, which needs >= 3.11) |
| Codex | `codex --version` (0.02 s) | `codex-cli 0.173.0-alpha.4.1` |
| Codex sign-in | `codex login status` | `Logged in using ChatGPT`; `auth_mode: chatgpt`, no `OPENAI_API_KEY` stored; plan claim `pro` (only that claim was decoded, no token was printed) |
| API keys in env | `env \| cut -d= -f1 \| grep -i -E 'api_key\|openai\|codex'` | none |
| Codex binary | `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex` | a 328-byte `sh` shim that `exec`s `../CodexCLI.app/Contents/MacOS/codex` (290 MB Mach-O) |
| Probe uv | `uv-aarch64-apple-darwin.tar.gz` from `github.com/astral-sh/uv/releases/latest`, sha256 `9e859ab62a9ad9a37ad8f33bb6982fd1529f1d6cd166355b77eb30fec703a5e5` | `uv 0.13.13 (f213d1e48 2026-12-04)` |
| Probe Python | `uv venv --python 3.12` (uv-managed, in scratch) | 3.12.16 |
| mflux | `uv pip install mflux==0.24.0 "huggingface_hub[cli]"` (10 s) | mflux 0.24.0, mlx 0.32.5, mlx-metal 0.32.5, torch 2.15.0, transformers 5.24.1, safetensors 0.8.0, hf 1.33.0 |
| FLUX.1 [schnell] weights | `hf download dhairyashil/FLUX.1-schnell-mflux-4bit` (143 s) | rev `0e0b247ac48b8bf86fd5b440813b7da5854e238b`, Apache-2.0, not gated, 9.6 GB (mflux 4-bit export of `black-forest-labs/FLUX.1-schnell` rev `169573f5…`) |
| FLUX.2 [klein] 4B weights | `hf download black-forest-labs/FLUX.2-klein-4B --revision e7b7dc27f91deacad38e78976d1f2b499d76a294 --include model_index.json scheduler/* text_encoder/* tokenizer/* transformer/* vae/* LICENSE.md` (209 s) | Apache-2.0, not gated, 15 GB; transformer sha256 `9f29f9edcfdae452a653ffb51a534ca4decd389952c225724ff3b94042612a6e` |

Isolation: everything for route (c) lived in `$TMPDIR/artis-probe-at_01m91hx5jretpxbvth786539q9/` with
`UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `UV_TOOL_DIR`, `HF_HOME` and `XDG_CACHE_HOME` pointed inside it. Nothing was
installed into `/Applications`, `~/.omp`, `~/.claude`, `~/.codex` or the repository. The scratch folder (about 26 GB)
was removed at the end of the probe (see [Cleanup](#cleanup)).

The host was shared with other workers during the probe (load average 23–36), so the local timings below are upper
bounds.

## Q1. The three fixed prompts

The three prompts: a **hard-surface prop** (a stylised brass servo-skull desk lantern, the sprint's acceptance subject),
an **organic creature** (a teal-and-orange salamander with mossy back plates) and a **stylised character** (a young
blacksmith with goggles, apron, boots and hammer). Each asked for one whole subject, three-quarter view, about 75 % of the
frame, on a flat neutral light grey background, with no text. The Codex prompt files also carry the wrapper's closing
instruction (use only `image_gen`, no shell, reply with the path), and the local prompts are the same subject and
framing text without it.

![Concepts by route](../reports/artis-image-generation/concepts-by-route.png)

Rows: Codex ImageGen, FLUX.1 [schnell] 4-bit, FLUX.2 [klein] 4B 8-bit. Columns: prop, creature, character.

### (a) Codex ImageGen

Command (one per prompt, run one at a time from the OMP subagent's bash):

```text
node scripts/antics/imagegen.mjs --prompt-file prompts/<name>.txt --out $SCRATCH/codex/out --name <name> \
     --provenance $SCRATCH/codex/out/provenance.json --log $SCRATCH/codex/logs/<name>.log
```

The wrapper resolved Codex by its third route, `config CODEX_CLI_PATH`
(`/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`): there is no `codex` on
PATH and the `appx` route is Windows-only. The exact argv is recorded in
[`codex/provenance.json`](../reports/artis-image-generation/codex/provenance.json) (`argv`); it is the 0010 contained
argv with `mcp_servers={"computer-use"={enabled=false},"node_repl"={enabled=false}}` and the person's 10 plugins
disabled.

| Prompt | Provenance id | Wall time | Size | sha256 | C2PA | Input / cached / output tokens |
| --- | --- | --- | --- | --- | --- | --- |
| prop | `01a24320-f263-71d2-a30c-be400b2e8302/exec-87aa140a-682f-4f16-a156-44f62f68836d.png` | 25.8 s | 1254×1254 RGBA | `6eb01e3a104305244d68a3a6e9914f0e3cc935f968e9855cbfdfc31848c47f2b` | present | 33 116 / 27 520 / 280 |
| creature | `01a24321-579e-7d73-b13c-67b7172e104a/exec-2650f7bd-c0fb-4c12-9331-6b071ecdbb29.png` | 35.7 s | 1254×1254 RGBA | `0007bbc3d1e8edd9b580a8dc97afdc6b43ad109f3ca62612d3be8c97e85cf2ed` | present | 33 278 / 27 520 / 296 |
| character | `01a24321-e3ba-7991-9fe8-598831edaf9e/exec-da8302c9-adb7-47d8-97e7-90336f4b65ec.png` | 29.3 s | 1254×1254 RGBA | `6737573b6892330c071cdad3f2f51f723d4c1d7b69ff30557d1f55cce9287499` | present | 33 185 / 27 520 / 312 |

Inspection: all three follow the brief closely. The lantern has the skull, the glowing lantern core, riveted brass and
iron plates, the top handle and the weighted base; the creature has the curled tail, wet teal-and-orange skin, mossy
plates and friendly eyes; the blacksmith has the goggles, apron, rolled sleeves, boots and belt hammer in a neutral
A-pose that suits modelling. Each is whole, centred, unclipped, evenly lit, on a flat grey (#CACACA–#CBCBCB, not the
#D0D0D0 asked) with no floor or text. ImageGen chose **1254×1254**, not the 1024×1024 the prompt asked for; the
backgrounds are opaque because `image_gen` was called with `transparent_background:false` for a flat-colour request.

### (c) Local: FLUX.1 [schnell] 4-bit and FLUX.2 [klein] 4B

```text
mflux-generate       --model $W/schnell4bit --base-model schnell        --steps 4 --seed 42 --width 1024 --height 1024 --prompt "<text>" --output out/<name>.png --metadata
mflux-generate-flux2 --model $W/klein4b     --base-model flux2-klein-4b --quantize 8 --steps 4 --seed 42 --width 1024 --height 1024 --prompt "<text>" --output out/klein-t2i-<name>.png --metadata
```

| Model | Prompt | Generation time (mflux) | Wall time | Peak MLX memory | sha256 |
| --- | --- | --- | --- | --- | --- |
| FLUX.1 [schnell] 4-bit | prop | 101.4 s | 113.8 s | 19.08 GB | `d38574158391432d6eeb1b31653d4eb5d7d4f18abf5b54329b251e858471e3cf` |
| FLUX.1 [schnell] 4-bit | creature | 92.0 s | 96.4 s | 19.08 GB | `313c33a4e72889a1cc9aeedc35e8b383ca02fddfb1eae7c26f03d57aa77d864b` |
| FLUX.1 [schnell] 4-bit | character | 106.4 s | 110.6 s | 19.08 GB | `d95c7c163f4132d8aa7bbdb41576a5596e6768bc443c99693c06005795d87624` |
| FLUX.2 [klein] 4B 8-bit | prop | 52.6 s | 54 s | 9.22 GB | `f00eefb5f0f01e35f30dea2aaaef962ca3e18a635d1e9da27de2761928259c99` |
| FLUX.2 [klein] 4B 8-bit | creature | 51.9 s | 54 s | 9.22 GB | `232bc05c4cc87e2f67fba7b49bcc091c48f5c736161d2ba62c73cd7a03935f26` |
| FLUX.2 [klein] 4B 8-bit | character | 57.2 s | 59 s | 9.22 GB | `0b7b0f4014b371680051549c0b968e80b02ff31022adc57003c525e3bb0fd089` |

Each image's settings (model, base model, quantisation, seed, steps, size, time, prompt) are in the `*.metadata.json`
file beside it.

Inspection:

- **FLUX.1 [schnell]**: usable but clearly weaker. The lantern is a plain gold skull on a stand: no lantern core, few
  plates, red eyes. The creature is small in the frame (about 35 %), its back plates are sparse and the tail is not
  curled. The character has his hands on his hips, not the neutral pose asked. All three have a soft floor shadow and a
  graded background, not a flat one.
- **FLUX.2 [klein] 4B**: better than schnell, below Codex. The lantern is a dark iron helmet-skull with the glow inside
  the jaw, not a lantern core, and it has a ring, not a handle. The creature's tail curls over its head and its body is
  partly frog-like. The character is close to the brief, with a neutral pose. The backgrounds are flat grey with a faint
  shadow.

**Q1 result:** Codex ImageGen gave the best prompt adherence on all three subjects, in about a third of the local time.

### Codex from inside an OMP task subagent: the containment holds

Every Codex run in this record ran from the bash tool of an OMP task subagent (its environment carries `PI_SESSION_ID`,
`OMPCODE`, `OMP_BASH_SESSION` and the Skitarii variables). Checked four ways:

1. **Effective config** — `codex app-server` `config/read` over JSON-RPC (stdio), from an empty folder, without and
   with the wrapper's overrides (the `--disable <feature>` flags passed as the equivalent `-c features.<name>=false`,
   since `app-server` was given config overrides only):

   ```text
   default:   notify=[".../SkyComputerUseClient","turn-ended"], mcp_servers={node_repl:true, computer-use:false},
              all 10 plugins true, features.remote_plugin=true
   contained: notify=[], mcp_servers={computer-use:false, node_repl:false}, all 10 plugins false,
              features {apps, browser_use, browser_use_external, computer_use, in_app_browser, plugins, remote_plugin} all false
   ```

2. **Model-visible tools** — `codex debug prompt-input <contained args> 'hi'` from an empty folder: the
   `mcp__node_repl`, `mcp__cua_repl`, `js`/`js_reset` and all `mcp__codex_apps__*` tools that the default prompt lists
   are gone; 84 826 bytes of prompt input fall to 68 990. The `imagegen` system skill is still offered.
3. **What each run did** — every session rollout (`~/.codex/sessions/…/rollout-…-<session id>.jsonl`) has
   `sandbox_policy: read-only`, `approval_policy: never`, cwd a fresh `$TMPDIR/imagegen-*` folder, and exactly **one**
   tool call: a code-mode `exec` whose only action is `await tools.image_gen__imagegen({...})`. No `exec_command`
   (shell) call appears in any of the eight runs, and no `imagegen-*` folder was left in `$TMPDIR` afterwards.
4. **No API key** — none in the subagent's environment or in `auth.json`; the wrapper also deletes `OPENAI_API_KEY`
   and `CODEX_API_KEY` from the child.

**Answer:** yes, the Codex route works from inside an OMP subagent, and the containment flags still hold there. The OMP
host's own sandbox did not interfere: Codex read `~/.codex` and wrote `~/.codex/generated_images` and `~/.codex/sessions`
normally.

## Q2. Turnaround consistency

The reference is the Codex lantern concept (`codex/prop.png`, sha256 `6eb01e3a…`). Two Codex shapes were tried: one
**2×2 sheet** in a single run, and **four per-view runs**, each with the concept as `--ref` and a prompt that lists the
parts to keep and asks for a transparent background. The local route ran the same four per-view prompts through
FLUX.2 [klein] 4B's reference editing (`mflux-generate-flux2-edit --image-paths codex/out/prop.png --quantize 8 --steps
4 --seed 42`). FLUX.1 [schnell] cannot take a reference image (its only reference tools, Kontext and Redux, need the
non-commercial [dev] weights), so it got a prompt-only sheet.

### Codex, four per-view runs (recommended shape)

![Codex turnaround views on a checkerboard](../reports/artis-image-generation/turnaround-codex-views.png)

| View | Provenance id | Wall time | Alpha (corners; alpha 0) | Subject bbox (px) | Height | Min margin | Base y |
| --- | --- | --- | --- | --- | --- | --- | --- |
| front | `01a24323-be24-70a3-b79d-2a4803cb11bb/exec-dfd6c418-…` | 40.1 s | 0,0,0,0; 69.7 % | (338,56)-(915,1176) | 89.4 % | 56 | 1176 |
| side | `01a24324-5af4-7c72-b41d-c86ac1044e76/exec-57b5a57c-…` | 37.2 s | 1,0,0,0; 76.1 % | (353,62)-(891,1154) | 87.2 % | 62 | 1154 |
| back | `01a24324-ecb1-71f0-a0d0-d5829ca6ebd3/exec-fd04c055-…` | 51.1 s | 0,0,0,0; 70.8 % | (334,46)-(919,1168) | 89.6 % | 46 | 1168 |
| three-quarter | `01a24325-b4ab-7861-97ea-63bcbedf2f15/exec-76cc7870-…` | 36.2 s | 0,0,0,0; 71.2 % | (335,41)-(898,1182) | 91.1 % | 41 | 1182 |

All four are 1254×1254 RGBA with C2PA. The rollouts show the model passed `transparent_background:true` itself for
these runs. Full ids and sha256 are in `codex/provenance.json`.

- **Identity drift: low.** Front, back and three-quarter keep the skull and teeth, the glowing eye socket on the
  viewer's left, the brass monocle lens on the viewer's right, the riveted brass and iron plates, the side gear boss,
  the ribbed hoses, the wrapped-grip handle, the caged amber core and the stepped base. The back view invents a
  plausible back (a brass spine plate, vents, the hoses entering the skull) and the front adds the matching second gear
  boss. The three-quarter view is almost a cut-out of the reference, which is what a reference view should be.
  **One real drift:** in the side view the handle is drawn as a single upright post with a knob, not the edge-on bail
  of the other views; that would model as a different part. The side view's monocle sits on the face side, which reads
  as the skull's right; the prompt's "right side" was ambiguous.
- **Background: true alpha.** Corners are alpha 0 (one corner pixel 1), 70–76 % of each canvas is fully transparent,
  and nothing is painted behind the object. This is what image-to-3D wants without a matting step.
- **Framing: consistent, tighter than asked.** The subject is 87–91 % of the canvas height, not the 75 % asked; margins
  are 41–62 px, not 80. The horizontal centre is 0.49–0.50 in every view, the bottom of the base sits at y 1154–1182
  (within 2.3 %) and the subject heights are within 4 % of each other, so the views share a scale closely enough to
  align. No view is clipped.

### Codex, single 2×2 sheet

[`codex/turnaround/sheet.png`](../reports/artis-image-generation/codex/turnaround/sheet.png) (53.3 s,
`01a24322-ed79-7e63-85fc-81fc367fad5e/exec-d2b4c7ff-…`, sha256 `ef1cb754…`): the four views agree with each other and
with the per-view runs, including the same post-shaped handle in the side view. But the sheet is opaque flat grey
(`transparent_background:false`), its 1254 px canvas leaves about 600 px per view, and the views must be cropped out.
**Use per-view runs**; the sheet is only a quick preview.

### Local FLUX.2 [klein] 4B, four per-view reference edits

![klein turnaround views](../reports/artis-image-generation/turnaround-local-klein-views.png)

| View | Generation time | Wall time | Peak MLX memory | sha256 |
| --- | --- | --- | --- | --- |
| front | 105.0 s | 107 s | 10.05 GB | `8b6923eac6a9b61535cd64e079da399acc23e4b6d6e2e0293c8675a0def183b0` |
| side | 110.5 s | 113 s | 10.05 GB | `69e051554e1b5d943b729912b9a1f1e078bf18ab9d56115fa26c39ac1a644ae6` |
| back | 115.4 s | 119 s | 10.05 GB | `1932824815623e2988678c75885178e3571c40db6c3031f39ffdffb8ce93a690` |
| three-quarter | 113.1 s | 117 s | 10.05 GB | `9ca0e478e21f13244ea3d001f4ab901b334f56100b236b937432bf7eadaa2a39` |

- **Identity drift: moderate.** Front and three-quarter keep the reference well (the three-quarter is again close to a
  copy). The **side view is wrong**: it shows two gear bosses side by side on the back of the skull like a second pair
  of eyes, with the face turned away. The back view is plausible (iron plates, hoses, handle). Materials drift toward
  rustier iron in every view.
- **Background: opaque flat grey (about #C8CBCE), no alpha.** mflux writes RGB; image-to-3D would need a matting step.
- **Framing:** consistent across the four (measured against the corner colour): subject 89.8–90.5 % of the height,
  38–42 px margins, base line at y 960–965, horizontal extent within 12 px; no clipping.

### Local FLUX.1 [schnell], prompt-only sheet

[`local-flux1-schnell/turnaround-sheet.png`](../reports/artis-image-generation/local-flux1-schnell/turnaround-sheet.png)
(93.4 s): a different lantern from the concept (there is no reference input), and the four cells disagree: two side
views face opposite ways and the "back" view still shows the face. **Not usable for a turnaround.**

## Q3. Latency, cost, rate limits, terms and provenance

| | (a) Codex ImageGen | (c) FLUX.2 [klein] 4B (mflux) | (c) FLUX.1 [schnell] (mflux) |
| --- | --- | --- | --- |
| Latency per image (observed) | 25.8–53.3 s wall incl. Codex start-up (concepts 26–36 s; per-view turnaround 36–51 s) | 52–57 s text-to-image, 105–119 s reference edit, 1024², 4 steps, 8-bit | 96–114 s, 1024², 4 steps, 4-bit |
| One-time setup | none (ChatGPT app ships Codex; person signed in) | ~16 GB: uv-managed Python 3.12 venv 1.2 GB + weights 15 GB (209 s download here) | ~11 GB: venv + 9.6 GB weights (143 s) |
| Memory | remote | 9.2–10.1 GB peak | 19.1 GB peak |
| Marginal cost | $0 beyond the person's ChatGPT plan (Pro here); no API billing (no key) | $0 (local compute) | $0 |
| Rate limits | Session rollouts report `rate_limits.primary` `used_percent: 0.0` over a 10 080-minute (weekly) window after all eight runs, `credits.balance: "0"`, `plan_type: pro`, `rate_limit_reached_type: null`. No limit or quota text in any run's events or stderr. The CLI reports no per-image quota; the limit is the plan's shared Codex usage. | none (machine-bound; one image at a time) | none |
| Output terms | OpenAI [Terms of Use](https://openai.com/policies/terms-of-use/), "Ownership of content" (read 2026-12-04): "you (a) retain your ownership rights in Input and (b) own the Output. We hereby assign to you all our right, title, and interest, if any, in and to Output." It also notes output "may not be unique". | Weights Apache-2.0 ([model card](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B): "Open weights available for commercial use under the Apache 2.0 license"); Apache-2.0 places no condition on outputs. mflux is MIT. | Weights Apache-2.0 (`black-forest-labs/FLUX.1-schnell`); mflux MIT. The 4-bit export (`dhairyashil/…`) is declared Apache-2.0. |
| C2PA / embedded provenance | Every output carries a C2PA manifest (`caBX` chunk): claim generator "OpenAI Media Service API", signed by OpenAI OpCo, LLC (SSL.com C2PA chain, OpenAI TSA timestamp), action `c2pa.created` with `softwareAgent` `{name: ChatGPT, version: gpt-image}` and `digitalSourceType` `trainedAlgorithmicMedia`, then `c2pa.converted`. Any edit or re-encode drops it ([0010](0010-antics-art.md)). | No C2PA. With `--metadata`, mflux embeds XMP/EXIF/IPTC (`xmp:CreatorTool` "MFLUX 0.24.0", the prompt, seed, steps, model) and writes a `.metadata.json` beside the image. | Same as klein. |

The Codex run does not report the image model's id: the session's `model` is the person's Codex chat model
(`gpt-6-astra`, from their `config.toml`), and the image model appears only as the C2PA `softwareAgent` (`gpt-image`).
The model also **rewrites the prompt** before `image_gen` sees it, so the effective prompt must be taken from the rollout
(the wrapper's `imageGenCalls`), as 0010 already does.

### (b) Paid hosted APIs: the seam, from documentation only

No paid call was made. The one that would plug in is the **OpenAI Images API** (`POST /v1/images/edits` with one or more
reference images for the turnaround, `POST /v1/images/generations` for concepts), because it is the same GPT Image
family Codex ImageGen uses, so prompts, the reference-image turnaround and the C2PA check carry over unchanged. Its
[image generation guide](https://developers.openai.com/api/docs/guides/image-generation) (read 2026-12-04) prices
output per image token (it lists $30 per million billable image-output tokens for GPT-Image-2.6, with quality and size
setting the token count) and supports transparent backgrounds. The seam:

- the generator is a named backend of the one Artis image tool (`generator: "codex-imagegen" | "mflux" |
  "openai-images"`), with the same inputs (prompt, references, role, output path) and the same provenance record;
- the API key would be held by the app with Electron `safeStorage`, as `src/main/telegram.ts` and
  `src/main/github/accountStore.ts` already hold secrets, and passed to the generator only in its child environment,
  never in argv, logs or provenance. `src/core/storedSecrets.ts` already redacts a stored field whose name ends in
  `apiKey`/`api key`;
- the person turns it on explicitly; it is never an automatic fallback from Codex (0010's rule that a usage limit is
  reported, not worked around by a billed route, stays).

## Q4. What Artis needs as a tool

- **A skill script, not an MCP server.** One Node script (`artis-imagegen.mjs`) shipped with the `artis-concepts`
  skill in the Skitarii extension package (DM-1196's layout) and run by Artis through its shell, in both forms:
  `concepts --asset <name> --count <n> --prompt-file <f>` and `turnaround --asset <name> --ref <concept.png>`. A
  generation is one 25–55 s blocking call with file outputs, which a script handles fine. Both a top-level Artis chat
  and a summoned `skitarii-artis` subagent have a shell, and the containment logic stays in one tested file. An MCP tool
  would add the per-chat overlay (DM-1200) and a long-running server for no gain; it can wrap the same script later.
- **One implementation.** Move the contained-run core of `scripts/antics/imagegen.mjs` (argv, config parsing,
  `childEnv`, session-id pick-up, `imageGenCalls`, `pngFacts`) into the shipped script and have the dev-time Antics
  wrapper import it, rather than keeping two copies.
- **Where outputs live:** `ArtStaging/<asset>/concepts/concept-<n>.png`,
  `ArtStaging/<asset>/turnaround/{front,side,back,threequarter}.png`, and one `ArtStaging/<asset>/provenance.json`
  array appended per image. Codex's originals stay in `~/.codex/generated_images/<session id>/` as 0010 describes.
- **Provenance fields** (one record per image): `asset`, `role` (`concept` | `turnaround-front` | `-side` | `-back` |
  `-threequarter`), `generator` (`codex-imagegen` | `mflux`), `generatorVersion` (`codex-cli 0.173.0-alpha.4.1` |
  `mflux 0.24.0`), `model` (Codex: the session model plus the C2PA `softwareAgent`; local: Hugging Face repo id,
  revision sha and quantisation), `prompt` (as given), `effectivePrompt` (Codex: the rollout's `image_gen` call),
  `references` (`file`, `sha256`), `seed` (local only), `id` (Codex: `<session id>/exec-<uuid>.png`), `file`, `sha256`,
  `width`, `height`, `alpha` (corner alpha and alpha-0 share), `c2pa`, `argv`, `startedAt`, `finishedAt`,
  `durationMs`, `usage` (Codex token usage and `rate_limits`).

## Recommendation

1. **Default: Codex ImageGen through the contained wrapper**, for both concepts and the turnaround. Concepts: one run
   per concept (default three), on a flat neutral background. Turnaround: **four per-view runs** with the picked concept
   as `--ref`, each asking for a transparent background and naming the orientation by the object's own parts (for
   example "the side where the monocle is faces the camera") rather than "right side". Check each view after generation
   (corner alpha 0, subject not clipped, base line within about 5 % of the other views) and regenerate a failing view
   once before showing it to the deciding party. Observed: best adherence, true alpha, low drift, 26–53 s per image, no
   marginal cost, C2PA on every output, and it works from an OMP subagent with containment intact.
2. **Fallback: local FLUX.2 [klein] 4B through mflux 0.24.0 (Apache-2.0)**, only when Codex is missing, signed out or at
   its usage limit, and only after the deciding party agrees, because it needs a ~16 GB one-time install and gives
   visibly weaker concepts and a less reliable side view. Its turnaround needs a background-matting step before
   image-to-3D (or an image-to-3D route that mattes its input; DM-1194 decides). FLUX.1 [schnell] is **rejected**: weaker
   than klein, twice the memory, and no reference input, so no turnaround from a chosen concept.
3. **Last resort: no generation.** Ask the deciding party for reference images and import them into
   `ArtStaging/<asset>/concepts/` with provenance `generator: "supplied"`.
4. **Later, not now: the paid OpenAI Images API** through the seam in [(b)](#b-paid-hosted-apis-the-seam-from-documentation-only),
   enabled explicitly by the person.

## Consequences for the build tickets

- **DM-1202 (concept and turnaround tool).** Tools: the skill script above over the contained Codex run; four per-view
  turnaround runs, not a sheet; the post-generation alpha/clip/base-line check with one retry per view; the provenance
  fields above. **New requirement found here:** `resolveCodex` has no macOS app route; it found Codex only because the
  person's `config.toml` sets `CODEX_CLI_PATH`. Add the route
  `/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex` (spawn the binary, not the
  `bin/codex` shell shim) before the config route, with a unit test. Expect 1254×1254 output whatever size is asked;
  do not assert 1024. Test cases to add: the stub-generator test also checks the four turnaround file names, the
  `--ref` hash in each record and the alpha check rejecting an opaque view. **Size:** stays **medium** with Codex only.
  Adding the klein fallback (uv-managed Python, mflux pin, 15 GB weights behind a confirmation naming source, revision
  and app-owned location, plus a matting step) makes it **large**; recommended as its own follow-up ticket or Kanban
  card rather than widening DM-1202.
- **DM-1203 (image-to-3D).** Inputs are 1254×1254 RGBA PNGs with true alpha, subject about 90 % of the height and the
  base on a common line; the front view (or the three-quarter, which is closest to the concept) is the single-image
  input and the four views the multi-view input. Watch the side view for the handle drift seen here.
- **DM-1204 (self-check skill).** Compare the model's renders against the concept and the front/three-quarter views,
  which drift least; treat the side and back views as Codex's inventions, not ground truth.
- **DM-1201 (installer).** Nothing for the default route. If the klein fallback is taken, it reuses the uv and Python
  3.11+ the image-to-3D route needs, so the installer should install uv once for both.
- **DM-1207 (runbook).** State that Artis's image step needs the ChatGPT app's Codex signed in, that runs count
  against the person's Codex usage, and where the originals and session rollouts stay (`~/.codex`).
- **New risks.** Codex ships as an alpha CLI inside the ChatGPT app and its flags, paths and `image_gen` behaviour can
  change with an app update (mitigation: the wrapper's argv and containment are unit-tested and the macOS path is
  resolved on every run). The image model id is not reported except in C2PA. A non-Pro plan may hit Codex usage limits
  sooner than observed here.

## Cleanup

`rm -rf $TMPDIR/artis-probe-at_01m91hx5jretpxbvth786539q9` removed the uv binary, the uv-managed Python, the venv, both
weight sets, the logs and the scratch outputs; afterwards `ls -d $TMPDIR/artis-probe-*` found nothing and no
`$TMPDIR/imagegen-*` folder remained. Codex keeps its own originals in `~/.codex/generated_images/<session id>/` and
its session rollouts in `~/.codex/sessions/`, as on every Codex run.
