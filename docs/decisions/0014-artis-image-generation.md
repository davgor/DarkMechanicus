# 0014 — Artis image generation: Windows evidence (Codex GO, local GPU NO-GO)

- **Status:** proposed; Windows investigation supplement for DM-1193
- **Date:** 2026-12-06 UTC
- **Scope:** this is native Windows evidence only. The prior `origin/work/artis-dm-1193` result is reference, not Windows evidence; none of its outputs or timings are used below.

## Decision

**GO for contained Codex ImageGen on this Windows OMP child. NO-GO for a local GPU route in this attempt.** Codex produced three concepts and four reference-conditioned lantern views, all with run-specific PNGs, C2PA chunks and recorded hashes. The exact Codex executable ran directly (no shell), in fresh empty temporary working directories, with the user Codex configuration ignored, plugins and browser/computer/app features disabled, read-only sandbox, and API-key environment names stripped case-insensitively. The actual session rollouts show `read-only`, `approval_policy: never`, one `functions.exec` call that invokes ImageGen, and no shell, browser or MCP function call.

The machine has an NVIDIA GeForce RTX 5080 Laptop GPU (16,303 MiB total) but only 2,115 MiB free at initial inventory (later samples were 2,977 and 2,619 MiB). No local image-generation runner or model was found in the checked command/cache locations. Installing/downloads needs the exact source, hash, size, destination and the person's confirmation; none was requested or performed. Therefore no local image, local latency, local model pin, or local inference backend is claimed. The hardware/driver are identified; a Windows CUDA or other inference backend was not exercised.

## Host, discovery and containment

| Check | Command / route | Observed |
| --- | --- | --- |
| OS / architecture | `Get-CimInstance Win32_OperatingSystem`; `RuntimeInformation.OSArchitecture` | Windows 11 Home 10.0.26300, build 26300, 64-bit / X64 |
| Runtime | `node --version`; `npm --version`; `uv --version` | Node v24.16.0; npm 11.13.0; uv 0.12.11 x64 Windows |
| Codex discovery | `where.exe codex.exe` | `C:\Users\davgo\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe` on PATH; this was the executable used. `Get-Item` size: 371,735,856 bytes. The OpenAI.Codex Appx package was also present (26.1123.13983.0), but was not the selected route. |
| Codex executable / sign-in | direct `codex.exe --version`; `codex.exe login status` | `codex-cli 0.166.0`; `Logged in using ChatGPT`. No account credential, auth file or config value was printed or inspected. |
| Local GPU inventory | `nvidia-smi --query-gpu=name,driver_version,memory.total,memory.free --format=csv` | NVIDIA GeForce RTX 5080 Laptop GPU, driver 617.42, 16,303 MiB total. Free-memory samples: 2,115 MiB initially, then 2,977 and 2,619 MiB. A separate `--query-compute-apps=pid,process_name,used_memory` listed active desktop/application contexts with memory reported `[N/A]`; they were not stopped and GPU capacity is not treated as exclusive. |
| Local runner / weights availability | `Get-Command stable-diffusion.cpp,sd-cli,stable-diffusion-cpp,mflux`; enumerate `$USERPROFILE\\.cache\\huggingface\\hub` and local-program names | No runner command or Hugging Face model-cache entries in those locations. This is a bounded check, not a whole-disk search. No download or install was attempted. |

Codex was invoked from the Windows OMP task shell using a Node `spawn` of the resolved `.exe` (not a `.cmd`/`.ps1` shim and not shell interpolation). Each invocation used a unique empty `%TEMP%` working directory whose name contains spaces. Common argv:

```text
C:\Users\davgo\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe
exec --json --skip-git-repo-check --sandbox read-only --color never --ignore-user-config
--disable plugins --disable remote_plugin --disable apps --disable computer_use
--disable browser_use --disable browser_use_external --disable in_app_browser -
[--image <reference PNG>]
```

`--ignore-user-config` was chosen to avoid reading or disclosing user configuration; the empty scratch cwd also had no project config. This means no user-configured MCP servers, plugins or notification hook were loaded. `plugins`, `remote_plugin`, apps, computer use and browser-use features were explicitly disabled. The child environment removes `OPENAI_API_KEY` and `CODEX_API_KEY` with case-insensitive name matching; values were never displayed. Codex retained the already signed-in ChatGPT auth path, which `login status` confirmed. No API-key call, paid hosted image API, purchase, or external model endpoint was used. The CLI's own help confirmed `--ignore-user-config` and the containment flags are supported.

**Observed session trace:** each of the seven run rollouts has `sandbox_policy: read-only`, `approval_policy: never`, and tool definitions named `functions`, `clock`, and `collaboration`; the one custom call is `exec`, whose code invokes `tools.image_gen__imagegen`. No `tools.exec_command`, browser, or MCP function call occurred. All seven CLI JSONL streams ended with `turn.completed` and exit code 0. The startup-config print probe in an empty temporary `CODEX_HOME` returned only `appServerVersion` and `configRequirements` (and a warning that PATH aliases cannot be created under TEMP); it did not return effective hook/config details, so no broader `config/read` claim is made. The containment evidence is the actual run argv and its session traces.

## Q1. Three fixed concept briefs and route comparison

The fixed briefs were (1) a stylized brass desk lantern with a square latch, (2) a moss-backed six-legged forest creature, and (3) a stylized courier with a blue satchel. Full prompts are preserved in the per-run provenance files; images and prompts were generated in `%TEMP%\\DM 1193 Artis Win\\` and remain available as evidence attachments. Codex was run once per prompt; no retries.

| Brief / output | Wall time | Pixels / bytes | SHA-256 | C2PA |
| --- | ---: | --- | --- | --- |
| Brass lantern (`lantern-concept.png`) | 26.557 s | 1312×1199 / 1,688,569 | `a21dbfd05f4a0e2feafb35b64137bb2cd7daf762e8995ce9da38c9dccdcd7bff` | `caBX` present |
| Moss-backed creature (`creature-concept.png`) | 25.900 s | 1536×1024 / 2,426,090 | `42d92ed40736930e19062999ad1bcebb9b3757fa4b9eee1a0666221f7be4febb` | `caBX` present |
| Blue-satchel courier (`courier-concept.png`) | 27.648 s | 1024×1536 / 1,843,549 | `46d06d884909c049e9cf54f20e43f92691d87fca6a61d1952c039114d22e6bc6` | `caBX` present |

Visual review: the lantern is a complete brass-and-glass prop with a plainly visible square front latch; the creature reads as a moss-backed animal, although overlapping legs make the six-leg count less immediately legible; the courier is full-body with a large blue satchel. All are centered on pale neutral backgrounds without text or extra objects. The backgrounds are softly shaded rather than exact flat fills; the lantern nearly fills the frame vertically.

**Local route: NO-GO.** No local generation runs exist, so the local route has no three-prompt PNG set, timing, provenance, license/revision pin, or measured inference backend to compare. Do not substitute prior Mac outputs. Hardware capability alone is not a local generation result. The free-memory headroom observed here was also much lower than the card's total VRAM; no CPU fallback or remote substitute was attempted.

## Q2. Chosen concept and reference-conditioned four views

The chosen reference is the actual `lantern-concept.png` above. Its SHA-256 (`a21dbfd…dcd7bff`) is recorded as the identical input reference in all four view records. Each view used the `--image <reference>` argument and a prompt naming the camera orientation and identifying parts to retain. All outputs are the same 1312×1199 size, with C2PA `caBX` present.

| View | Wall time | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| Front (`lantern-front.png`) | 31.108 s | 1,328,283 | `c7a87d1fd24c6a16091279e614af7a08288e2a6b2096898bdf905e0e8e40bee3` |
| Side (`lantern-side.png`) | 27.889 s | 1,231,300 | `c76e6be869f24dfd0971e83849ab76a203ad868d7ccbdff283c6f4eae779317b` |
| Back (`lantern-back.png`) | 28.982 s | 1,602,781 | `5bf6a4c655466cd4be800be951c7657bcd4565135dc4ddec1ffd354575e88858` |
| Three-quarter (`lantern-3q.png`) | 31.296 s | 1,665,983 | `8f6bfd7f409d5caeb2b4bc5f7a100f8469f42f6c546c043d73ef4d086732cb42` |

Visual review: all four retain the brass palette, loop handle, vent band, shallow cap, glazed body and compact base. The front and three-quarter views clearly preserve the square front latch and match the reference closely. The side view is recognizably edge-on, with the handle reduced to a narrow upright bar and the latch seen at the front edge. The back view shows a rear glass panel and altered handle support/edge hardware; this is moderate detail drift, not an identical rear construction. Backgrounds are consistently light neutral, the whole object stays in frame, and subject scale/framing is broadly consistent. These are useful concept turnaround references, not dimensionally authoritative engineering views. The requested background choice was the flat-neutral option, not transparency.

## Q3. Latency, terms, cost and provenance

- **Latency:** Codex measured 25.900–27.648 s per concept (26.702 s mean) and 27.889–31.296 s per turnaround view (29.819 s mean), including CLI startup. Seven runs took 199.380 s total. They ran sequentially. The local route has no timing.
- **Usage:** `turn.completed` events reported 39,187–45,240 input tokens and 261–373 output tokens per run. The streams did not include rate-limit fields or a per-image price; remaining plan quota/tier was not inspected. These are signed-in Codex usage, not API token billing evidence.
- **Marginal cost:** no API key was passed and no paid API endpoint was called; no per-call API charge was incurred. The account's subscription entitlement/remaining quota was not inspected, so ongoing plan cost and future limits remain account-specific. The first-party signed-in use was authorized for this attempt.
- **Output terms:** OpenAI [Terms of Use](https://openai.com/policies/terms-of-use/) (published Jan. 1, 2026) state that, between the user and OpenAI and to the extent permitted by law, the user owns Output; they also note outputs may not be unique and the user must have rights to provided Input. Region-specific terms may apply. Local model terms are not claimed because no model was installed or run.
- **Provenance:** each record includes Codex CLI version/path, exact argv, session id, prompt file/text, reference file and hash (for turnaround), start/finish timestamps, duration, output file, SHA-256, byte count, dimensions and C2PA-chunk presence. No seed or image-model identifier was exposed by this CLI record. Original generated files are in their run-owned Codex session directories; copies and records are in the attempt-owned temp directory. The source outputs were not edited or re-encoded.
- **Candidate local route:** `origin/work/artis-dm-1193` previously explored FLUX.2 [klein] 4B/mflux on Mac, but that is not Windows evidence and its MLX backend is not the Windows NVIDIA backend. This attempt made no local model/runner selection or license pin. The actual Windows inference backend is therefore **none demonstrated**; NVIDIA GPU/driver hardware is not a generator backend.

## Recommendation

Use contained signed-in Codex ImageGen as the Windows default for concepts and reference-conditioned views: it produced all seven actual outputs from the OMP child, with the expected C2PA chunk, low latency and useful visual consistency. Treat the route as consuming the existing ChatGPT/Codex entitlement, not as an unlimited or quota-free paid API. Do not install or silently fall back to a local model yet. The local route is NO-GO until a commercially permitted Windows NVIDIA runner/model is selected, the human is shown exact URLs, revisions, SHA-256 hashes, download sizes and destinations, and the person confirms the install. No hosted paid API fallback is authorized.

## Consequences for the build tickets

- **DM-1202 (concept and turnaround):** preserve the skill/script seam and four separate reference-conditioned per-view runs. This Windows proof shows that `--ignore-user-config`, `--sandbox read-only`, explicit feature disables and case-insensitive API-key stripping keep the actual image step usable without reading user config. Prefer this no-user-config mode for the art-only CLI path; keep the actual run-owned session id, prompts, reference hash, output hash, C2PA check and timestamps in provenance. Add an output check for non-empty image, framing and view drift; do not treat a C2PA chunk as a visual-quality guarantee. Codex-only work remains medium; do not bundle an unproven GPU stack into it.
- **DM-1201 / local fallback:** no Windows install or fallback ticket should proceed without presenting exact download source, revision/hash, size, destination and terms for human confirmation. The 16,303 MiB hardware capacity is distinct from the 2,115–2,977 MiB free headroom observed during this attempt. Any model's VRAM/offload fit and Windows backend must be measured after consent; do not rely on the Mac's MLX memory/timing.
- **DM-1203/DM-1204:** use the attached concept and four views as a reference-quality example, but keep the noted back/side hardware drift in downstream self-checks; these images are not engineering truth.
- **DM-1207:** document that the route requires the signed-in Codex/ChatGPT app, consumes its account-specific usage allowance, writes originals to the Codex session directory, and never falls back to paid APIs. A local fallback is not available on this Windows host from the evidence here.

## Evidence files

All seven original PNG copies, prompts, per-run JSON provenance and raw CLI event logs are in `%TEMP%\\DM 1193 Artis Win\\` during this attempt; the PNGs and sanitized transcript are attached to the ticket evidence. The separate browserless trace inspection was performed against the seven session ids recorded in the provenance files and emitted only policy/tool-name summaries.
