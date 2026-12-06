# 0014 — Artis image generation: Windows route decisions

- **Status:** proposed; Windows investigation supplement for DM-1193
- **Date:** 2026-12-06 UTC
- **Scope:** this is native Windows evidence only. The prior `origin/work/artis-dm-1193` result is reference, not Windows evidence; none of its outputs or timings are used below.

## Decision

**GO for local CUDA concept drafts only. NO-GO for local turnaround and for an isolated, signed-in Codex default.** Stable-diffusion.cpp with FLUX.2 Klein used the actual RTX 5080 Laptop GPU and an init-image for four drafts, but the requested profile and rear angles did not materialize. Historical Codex runs in a scratch working directory with the normal Codex home produced three concepts and a useful four-view lantern set. Their tool containment is evidence; their working directory is not proof that the CLI's session and image cache were isolated.

At local setup, Windows 11 Home 10.0.26300 / X64 reported 16,858,812 KiB free RAM (~16.1 GiB), C: had 673,584,979,968 bytes free (~628 GiB), and `nvidia-smi` reported the RTX 5080 Laptop GPU, driver 617.42, 16,303 MiB total and 13,607 MiB free. Current free GPU memory after generation was 14,140 MiB. The package's CUDA device enumeration named the actual GPU and loaded `ggml-cuda.dll`; every generation explicitly selected `--backend cuda0` and logs show CUDA flash attention, CUDA diffusion execution, and no fallback. All temporary artifacts were contained in `%TEMP%\\DM-1193 GPU run\\`.

The five authorized artifacts were downloaded from the pinned URLs and verified byte-for-byte by exact byte count and SHA-256 before extraction/use: cudart ZIP 563,452,046 / `fe20366827d357c00797eebb58244dddab7fd9a348d70090c3871004c320f38d`; stable-diffusion.cpp CUDA ZIP 429,637,785 / `a90bcee62d686bc1c00863085ad007b638fe9ec2d2dd666e1ef2dcedfbac22fb`; FLUX.2 Klein Q4_0 2,460,378,560 / `d1023499ef3f2f82ff7c50e6778495195c1b6cc34835741778868428111f9ff4`; Qwen3-4B Q4_K_M 2,497,281,312 / `f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a`; and FLUX.2 small decoder 249,519,092 / `ea4273f02d1fafbf8e1d1c2cf6018ed8748652eb0bf34f2dd91171f16f15ab62`. The runner reports stable-diffusion.cpp commit `6f3aac6`; its bundled license file is MIT. FLUX.2 Klein 4B quantized card declares Apache-2.0; Qwen3-4B-GGUF card declares Apache-2.0; FLUX.2 small decoder card declares Apache-2.0. No additional gated terms were encountered. This is usable for commercial purposes subject to those licenses and applicable attribution/notice requirements.

Exact download sources used (all within the attempt-owned temp directory): `https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1199-6f3aac6/cudart-sd-bin-win-cu12-x64.zip`; `https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1199-6f3aac6/sd-master-6f3aac6-bin-win-cuda12-x64.zip`; `https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF/resolve/3b1f5a9dc3abb32238b053aeb3d823c30afdacbd/flux-2-klein-4b-Q4_0.gguf`; `https://huggingface.co/unsloth/Qwen3-4B-GGUF/resolve/22c9fc8a8c7700b76a1789366280a6a5a1ad1120/Qwen3-4B-Q4_K_M.gguf`; `https://huggingface.co/black-forest-labs/FLUX.2-small-decoder/resolve/a3efc24f613ef42d9428af62fdbd6f5fd8856c4a/full_encoder_small_decoder.safetensors`.

The runner's `--help` confirms `img_gen`, CUDA backends, `--init-img`, and init-image strength support. `--ref-image` help only lists Flux Kontext / MiniMax Ref2VA, so this Klein run used the supported init-image route, not a claim of a dedicated identity-preserving reference adapter. Inference works at 512×512, 4-step sampling with a 13 GiB managed VRAM cap. Local generation cost was $0, with no hosted endpoint or paid service.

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

`--ignore-user-config` skipped `$CODEX_HOME/config.toml` and the empty scratch cwd had no project config. `plugins`, `remote_plugin`, apps, computer use and browser-use features were explicitly disabled. The child environment removes `OPENAI_API_KEY` and `CODEX_API_KEY` case-insensitively, without printing values. No API-key call, paid image API, purchase, or external model endpoint was used. The installed CLI's help explicitly says authentication still uses `CODEX_HOME` when user config is ignored; it also lists `--ephemeral` as disabling session-file persistence, not redirecting generated image files.

**Observed session trace:** each of the seven run rollouts has `sandbox_policy: read-only`, `approval_policy: never`, and tool definitions named `functions`, `clock`, and `collaboration`; the one custom call is `exec`, whose code invokes `tools.image_gen__imagegen`. No `tools.exec_command`, browser, or MCP function call occurred. All seven CLI JSONL streams ended with `turn.completed` and exit code 0. The startup-config print probe in an empty temporary `CODEX_HOME` returned only `appServerVersion` and `configRequirements` (and a warning that PATH aliases cannot be created under TEMP); it did not return effective hook/config details, so no broader `config/read` claim is made. The containment evidence is the actual run argv and its session traces.

**Retry: session and cache placement.** From a Windows OMP worker, `where.exe codex.exe` selected the same native binary, and direct `codex.exe --version` printed `0.166.0`. In the same empty scratch cwd with API-key variables stripped, `codex.exe login status` exited 0, `Logged in using ChatGPT` (69 ms) with the normal home. With only `CODEX_HOME` switched to a freshly created empty temp directory, it exited 1, `Not logged in` (163 ms); the directory remained empty. The scratch-home case also warned that helper PATH aliases could not be created under TEMP. For the three historical concept thread IDs, the retry found their exact rollout filenames under `%USERPROFILE%/.codex/sessions/2026/12/05/` (local date) and one original PNG each under `%USERPROFILE%/.codex/generated_images/<thread_id>/`. All three original PNG hashes matched the board attachments. An empty cwd did not relocate either directory. No credentials were opened or copied, no login was initiated, and no new normal-home generation was performed. The supported scratch-home configuration could not use the existing sign-in. Until a signed-in session and its outputs are observed in a dedicated directory without credential copying, do not enable Codex as a default.

## Q1. Three fixed concept briefs and route comparison

The comparison uses three historical Windows Codex PNGs and three new native Windows CUDA PNGs. The retry recovered the three submitted Codex user messages from their exact, prior attempt-owned rollouts and wrote each as UTF-8 without a BOM or trailing newline. Those complete messages, including the ImageGen invocation instructions, went **unchanged** into the CUDA runner via `--prompt-file`. Hashes were verified before invocation. This pairs the same *submitted user input*; it does not assert that Codex forwarded the same text to the image backend or that the backends use the same conditioning, size or seed.

| Brief / output | Wall time | Pixels / bytes | SHA-256 | C2PA |
| --- | ---: | --- | --- | --- |
| Brass lantern (`lantern-concept.png`) | 26.557 s | 1312×1199 / 1,688,569 | `a21dbfd05f4a0e2feafb35b64137bb2cd7daf762e8995ce9da38c9dccdcd7bff` | `caBX` present |
| Moss-backed creature (`creature-concept.png`) | 25.900 s | 1536×1024 / 2,426,090 | `42d92ed40736930e19062999ad1bcebb9b3757fa4b9eee1a0666221f7be4febb` | `caBX` present |
| Blue-satchel courier (`courier-concept.png`) | 27.648 s | 1024×1536 / 1,843,549 | `46d06d884909c049e9cf54f20e43f92691d87fca6a61d1952c039114d22e6bc6` | `caBX` present |

Visual comparison: both lanterns are complete brass-and-glass props on light neutral backgrounds; the square latch is distinct in Codex, but CUDA drew a lock and loop detail instead. The new CUDA creature has a clear moss-covered back, but only four feet clearly read; some paws overlap in the Codex creature and the exact six-leg requirement is not reliably satisfied there either. Both couriers are head-to-toe with blue satchels; Codex makes the flap and strap more prominent and delivers a clearer three-quarter stance, while CUDA reads almost frontal. All are uncropped, with softly shaded/light neutral rather than transparent backgrounds.

**Exact-input CUDA retry:** stable-diffusion.cpp `6f3aac6`, FLUX.2 Klein Q4_0, Qwen3-4B Q4_K_M, pinned small decoder, 512×512, 4 Euler steps, CFG 1, seed 42, `--backend cuda0`, and `--max-vram 13`. All five retained files were rehashed and matched the consented byte counts and SHA-256 pins; no new downloads or installs. The three processes loaded `ggml-cuda.dll` and reported `CUDA0`, RTX 5080 Laptop GPU, compute capability 12.0 and CUDA MMA. At approximately 400 ms intervals `nvidia-smi` observed a minimum of 8,788 MiB free, from a pre-run range of 13,567–13,606 MiB free (whole-device samples, not per-process peak). Timing starts at process launch and ends at exit; it includes model loading, inference and image write.

| Brief | Shared UTF-8 prompt SHA-256 | New CUDA PNG SHA-256 (bytes) | CUDA wall time |
| --- | --- | --- | ---: |
| Lantern | `dded0109766f698ff38f83d056355cb192fdca6135773d20ef92b55b2eee8433` | `dc01fa655632c2f9ad6261d92ee4fc192a895503844076c200b770316d6d2741` (369,957) | 4.325 s |
| Creature | `e31c136d7e87c577871a56e97fb110bd5ae6a6c36a6c24aed52ef4a8129f3525` | `98199d330ce3ee559df5f604e54f3d21b1b2079d03bae5e64b2a51e787214a35` (366,957) | 3.371 s |
| Courier | `f47941b0247e49d4a249134808f9d3505a2ff2c859a149169d43cde8711a4038` | `c731aa629051beb3ed73c4323c451b5e1434bdcc0587bf70f88c35bb0676a923` (286,272) | 3.379 s |

The new CUDA outputs average 3.692 s wall time (11.075 s total, excluding time between processes); the historical Codex concept processes averaged 26.702 s. This is a workflow latency comparison, not a same-resolution model benchmark. No local output has a `caBX` chunk. The sanitized retry transcript preserves the three exact prompts, thread-to-output associations, timestamps, argv and GPU traces.

### Historical CUDA concepts (different prompt bytes)

| Local concept | PNG / SHA-256 / bytes | Sampling + VAE decode |
| --- | --- | ---: |
| Lantern | `lantern-concept.png`, `8d3ff221364090fc7328fbf50b3cdedfe149305a518ff09358a42d6215326f17`, 358,852 | 1.21 s + 0.554 s |
| Moss-backed creature | `creature-concept.png`, `9664425c08d1eabf50787c2e88c4df0f8e0f499e2106314d1a539ffc4f74f066`, 220,570 | 1.21 s + 0.562 s |
| Blue-satchel courier | `courier-concept.png`, `7b5bd88397695d15d9752acd0942b596fb1dcf4618012f692f802ed7aadd429e`, 329,368 | 1.34 s + 0.553 s |

These three older CUDA PNGs remain attached as historical evidence, not as the same-input comparison. Their prompt wording differed from Codex's, including camera and courier details. Their sampling plus decode averaged 1.81 s; their approximately 3–4 s process times were not recorded precisely. The historical lantern below is the init-image for the historical local turnaround drafts, not the new same-input CUDA lantern.

## Q2. Chosen concept and reference-conditioned four views

The chosen reference is the actual `lantern-concept.png` above. Its SHA-256 (`a21dbfd…dcd7bff`) is recorded as the identical input reference in all four view records. Each view used the `--image <reference>` argument and a prompt naming the camera orientation and identifying parts to retain. All outputs are the same 1312×1199 size, with C2PA `caBX` present.

| View | Wall time | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| Front (`lantern-front.png`) | 31.108 s | 1,328,283 | `c7a87d1fd24c6a16091279e614af7a08288e2a6b2096898bdf905e0e8e40bee3` |
| Side (`lantern-side.png`) | 27.889 s | 1,231,300 | `c76e6be869f24dfd0971e83849ab76a203ad868d7ccbdff283c6f4eae779317b` |
| Back (`lantern-back.png`) | 28.982 s | 1,602,781 | `5bf6a4c655466cd4be800be951c7657bcd4565135dc4ddec1ffd354575e88858` |
| Three-quarter (`lantern-3q.png`) | 31.296 s | 1,665,983 | `8f6bfd7f409d5caeb2b4bc5f7a100f8469f42f6c546c043d73ef4d086732cb42` |

Visual review: all four retain the brass palette, loop handle, vent band, shallow cap, glazed body and compact base. The front and three-quarter views clearly preserve the square front latch and match the reference closely. The side view is recognizably edge-on, with the handle reduced to a narrow upright bar and the latch seen at the front edge. The back view shows a rear glass panel and altered handle support/edge hardware; this is moderate detail drift, not an identical rear construction. Backgrounds are consistently light neutral, the whole object stays in frame, and subject scale/framing is broadly consistent. These are useful concept turnaround references, not dimensionally authoritative engineering views. The requested background choice was the flat-neutral option, not transparency.
### Local CUDA reference-conditioned set

The actual `lantern-concept.png` above (SHA-256 `8d3ff221364090fc7328fbf50b3cdedfe149305a518ff09358a42d6215326f17`) was used with `--init-img outputs/lantern-concept.png --strength 0.55` to generate all views. Same 512×512, 4 steps, seed 42 and CUDA0 backend.

| View | SHA-256 / bytes | Sampling + VAE decode |
| --- | --- | ---: |
| Front (`lantern-front.png`) | `5990d4effbb1b0789d92d520ac29aa173a93995a107ba5c4e835c332487ac185` / 360,938 | 1.19 s + 0.318 s |
| Side (`lantern-side.png`) | `fb9e539b0ef7a96dc9a0e1631a3ee8ce4a260f208b393be7e6af5ccf873a251b` / 363,230 | 1.19 s + 0.316 s |
| Back (`lantern-back.png`) | `b1daeda08c34a073d0ceeb18117c822a764947304ec0ff6058ab9ebb022f580f` / 370,684 | 1.19 s + 0.310 s |
| Three-quarter (`lantern-three-quarter.png`) | `da6bc5319971ee9dc7e090fa7b6fa3bf6ddc02ea3b81bd38144f10562e7b313e` / 367,381 | 1.19 s + 0.313 s |

All four drafts retained the brass palette, ring handle, glazing and circular base, with consistent framing and a light gray background. However the nominal front, side, back and three-quarter all still read as approximately the same front-right view: the front glazing and corner relationship remain visible even in the nominal side and back. Identity similarity is not evidence of angle control. This set is **draft-only**, not a production turnaround or an input to reconstruction.

## Q3. Latency, terms, cost and provenance

- **Historical latency:** Codex measured 25.900–27.648 s per concept (26.702 s mean) and 27.889–31.296 s per turnaround view (29.819 s mean), including CLI startup; 199.380 s total. Local concept sampling plus VAE decode averaged 1.81 s (not 1.64 s); the earlier full-process estimate was approximately 3–4 s per concept. Four local turnaround drafts each sampled in 1.19 s and decoded in 0.31–0.32 s. Do not compare sampling-only timings against hosted end-to-end timings.
- **Usage/cost:** Codex had no API key or paid API call; entitlement and remaining quota are account-specific. Local inference is $0 and sends no prompt/image to a hosted endpoint.
- **Licenses and output terms:** stable-diffusion.cpp bundles an MIT notice; the pinned FLUX.2 Klein 4B, Qwen3-4B and FLUX.2 small decoder identify Apache-2.0. Honor asset and dependency notices on redistribution; those licenses are not a warranty that generated images are copyrightable, unique or cleared of third-party rights. The NVIDIA runtime and BLAS DLLs are separately governed by the [CUDA 12 Toolkit EULA and Attachment A](https://docs.nvidia.com/cuda/archive/12.9.1/eula/index.html#attachment-a): the listed runtime/BLAS components can be distributed in a qualifying application subject to NVIDIA's requirements, not repackaged as an MIT or standalone SDK. This probe does not authorize bundling the CUDA ZIP. Under [OpenAI's Terms of Use](https://openai.com/policies/terms-of-use/), as between OpenAI and the user and to the extent permitted by law, the user owns the output; it may not be unique and third-party rights still apply. The historic run used existing ChatGPT entitlement with account-dependent quota, not a guaranteed free tier.
- **Provenance:** local logs identify CUDA and the model family, component loads, per-run generation timings and saved paths. PNG chunk parsing found `caBX` on all seven historical Codex PNGs and none on the ten CUDA PNGs (seven historical and three retry). This only records presence of a C2PA payload marker, not signature verification. The hosted image-model identifier and seed were not exposed in the records.

## Recommendation

Use the pinned CUDA runner as the verified free, private Windows **concept draft** option when a supported GPU and measured VRAM headroom are available. No unattended production turnaround or fully isolated signed-in default was verified. Codex is the quality candidate given the historical turnaround, conditional on a future supported, explicitly authorized and observed isolated signed-in setup; do not silently fall back to the normal Codex home or paid APIs. Use manually supplied, reviewed views when a usable turnaround is required and generator gates are unmet.

## Consequences for the build tickets

- **DM-1202 (concept and turnaround):** preserve an invocation seam in the skill/script, not a new MCP dependency. Fail closed if isolated signed-in output placement cannot be demonstrated; permit supplied concept/views. Keep the per-view reference, verify that side and rear really differ from the front, and reject cropped or inconsistent views. Keep the existing Darwin/arm64 resolver and fixtures; this research is not native Mac acceptance. Do not fold local turnaround into this ticket.
- **DM-1201 (local draft option):** keep the five exact consented size/hash pins, explicit `cuda0` and device logs, and check VRAM headroom before starting. Treat NVIDIA redistribution as a separate packaging decision. Do not imply the probe authorized installs on other machines.
- **DM-1203/DM-1204:** use the historical Codex lantern set as a visual example with hardware drift, not dimensional truth. Do not feed the nominal local side and back drafts into reconstruction.
- **DM-1207:** expose draft-only local status, hosted entitlement and isolation gates, and manual handoff. Keep originals in `ArtStaging/<asset>/concepts/` only after collecting them by the exact run/thread ID. Record generator, model/runtime pins, prompt bytes/hash, seed (or unknown), reference/output hashes, timestamps, dimensions, and C2PA presence; a metadata chunk is not a signature validation or visual guarantee.

## Evidence files

The seven historical Codex PNGs (including the chosen reference and four labeled views), seven historical CUDA PNGs, three new matched-input CUDA PNGs and sanitized Windows transcripts are Dark Mechanicus ticket evidence. Historical attachments were reused; no new Codex generation was performed. The retry transcript is the review source for exact prompts, archive verification, isolated-home results, return codes and GPU samples.
