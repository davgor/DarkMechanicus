# 0014 — Artis image generation: Windows evidence (Codex and local CUDA GO)

- **Status:** proposed; Windows investigation supplement for DM-1193
- **Date:** 2026-12-06 UTC
- **Scope:** this is native Windows evidence only. The prior `origin/work/artis-dm-1193` result is reference, not Windows evidence; none of its outputs or timings are used below.

## Decision

**GO for both contained Codex ImageGen and a free local CUDA route on Windows.** Codex produced the original three concepts and four reference-conditioned lantern views; that proof and its attachments are retained unchanged. This attempt completed the previously missing local comparison using stable-diffusion.cpp CUDA and FLUX.2-klein-4B, with an actual CUDA0 NVIDIA GeForce RTX 5080 Laptop GPU backend. All seven local PNGs were generated on this machine, with the lantern concept used as the actual init-image reference for four views. The earlier local NO-GO statements below are superseded by the measured results in this supplement.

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

**Local route: GO; measured on Windows, not inferred from Mac.** The same three concept briefs were generated by stable-diffusion.cpp commit `6f3aac6` with FLUX.2 Klein Q4_0 and Qwen3-4B Q4_K_M, 512×512, 4 steps, CFG 1, seed 42, `--backend cuda0`, and `--max-vram 13`. The corrected lantern prompt is “A stylized brass desk lantern with a square latch on the front, visible glass chamber and metal frame, complete hard-surface prop concept, centered, neutral light gray studio background”; the creature and courier prompts request respectively a moss-backed six-legged forest creature with visible legs and a full-body courier with prominent blue satchel. All three outputs are actual local CUDA PNGs, centered on neutral light-gray studio backgrounds.

| Local concept | PNG / SHA-256 / bytes | Sampling + VAE decode |
| --- | --- | ---: |
| Lantern | `lantern-concept.png`, `8d3ff221364090fc7328fbf50b3cdedfe149305a518ff09358a42d6215326f17`, 358,852 | 1.21 s + 0.554 s |
| Moss-backed creature | `creature-concept.png`, `9664425c08d1eabf50787c2e88c4df0f8e0f499e2106314d1a539ffc4f74f066`, 220,570 | 1.21 s + 0.562 s |
| Blue-satchel courier | `courier-concept.png`, `7b5bd88397695d15d9752acd0942b596fb1dcf4618012f692f802ed7aadd429e`, 329,368 | 1.34 s + 0.553 s |

Measured image compute time (sampling plus VAE decode) averages 1.64 s per concept; full wall-clock command duration was approximately 3–4 seconds per process, including model initialization and PNG save. Input encoding is separately reported around 0.6 s. Raw logs, prompts, command parameters and PNGs are retained under `%TEMP%\\DM-1193 GPU run\\outputs\\`; seven evidence PNGs are attached. These local CLI timings are not equivalent to Codex's hosted end-to-end timing. Pixel review: creature is recognizably moss-backed and six-legged; courier is full-body with prominent blue bag; corrected lantern is a brass/glass prop with a small visible square latch.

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

Pixel inspection found the same brass lantern, ring handle, square frame, glazing and circular base in all four images, with consistent framing, subject size and neutral gray background. Front and three-quarter retain the latch at the front; side is not a strict orthographic profile (still shows substantial front glass); back retains similar construction with minor hardware variation. Useful reference-conditioned concept views, not engineering-accurate orthographic views. The CLI documents `--ref-image` for Flux Kontext/MiniMax Ref2VA, not Klein; these used its `--init-img` path.

## Q3. Latency, terms, cost and provenance

- **Latency:** Codex measured 25.900–27.648 s per concept (26.702 s mean) and 27.889–31.296 s per turnaround view (29.819 s mean), including CLI startup. Seven runs took 199.380 s total. The local route measured 1.64 s average sampling+decode and about 3–4 s full command wall-clock per concept; four turnaround views each sampled in 1.19 s and decoded in 0.31–0.32 s.
- **Usage/cost:** Codex had no API key or paid API call; entitlement and remaining quota are account-specific. Local inference is $0 and sends no prompt/image to a hosted endpoint.
- **Licenses:** stable-diffusion.cpp bundled MIT license; FLUX.2 Klein 4B and Qwen3-4B model cards say Apache-2.0; FLUX.2 small decoder card says Apache-2.0. Apply license notices/terms for commercial use.
- **Provenance:** local logs show the CUDA backend/model family, component loads, per-run generation timings and saved paths; SHA-256, bytes and settings are listed above. No local C2PA manifest check was done. Existing Codex provenance remains recorded above.

## Recommendation

Use contained signed-in Codex ImageGen as the quality-oriented default for polished concepts and reference-conditioned views; retain its previous actual proof and attachments unchanged. Use local stable-diffusion.cpp CUDA / FLUX.2 Klein as a free, private, low-latency fallback and for repeated local drafts when 512px/4-step quality is acceptable. It is now a demonstrated route, not a pending install. Codex consumes the existing account entitlement and future limits remain account-specific; local inference has no usage charge or network inference. Neither route is universally superior: inspect quality, framing and drift before downstream use. No paid hosted fallback is authorized.

## Consequences for the build tickets

- **DM-1202 (concept and turnaround):** preserve the skill/script seam and four separate reference-conditioned per-view runs. This Windows proof shows that `--ignore-user-config`, `--sandbox read-only`, explicit feature disables and case-insensitive API-key stripping keep the actual image step usable without reading user config. Prefer this no-user-config mode for the art-only CLI path; keep the actual run-owned session id, prompts, reference hash, output hash, C2PA check and timestamps in provenance. Add an output check for non-empty image, framing and view drift; do not treat a C2PA chunk as a visual-quality guarantee. Codex-only work remains medium; do not bundle an unproven GPU stack into it.
- **DM-1201 / local fallback:** Windows setup is proven with the five consented, size/hash-pinned files, the RTX 5080 CUDA0 backend, ~13 GiB VRAM budget and actual outputs. Keep the local CLI/model path as the free fallback; retain explicit `--backend cuda0` and logs/device checks to prohibit silent CPU fallback. Local inference is $0; selected models/runtime identify Apache-2.0/MIT licenses. Carry required license notices. Do not extrapolate to other GPUs or higher resolutions.
- **DM-1203/DM-1204:** use the attached concept and four views as a reference-quality example, but keep the noted back/side hardware drift in downstream self-checks; these images are not engineering truth.
- **DM-1207:** Codex mode requires signed-in ChatGPT/Codex and uses its account-specific allowance, writes originals to Codex sessions, and never falls back to paid APIs. Offer the verified local CUDA route as an explicit free fallback; retain device, model, prompt, settings, reference and output-hash provenance.

## Evidence files

Local run's seven PNGs and per-image CLI logs are retained in `%TEMP%\\DM-1193 GPU run\\outputs\\` and PNGs attached to this attempt. Codex originals and proof/attachments remain the earlier attempt's evidence and were not regenerated. The Windows OMP containment findings above remain unchanged.
