# 0015 — Artis image-to-3D: Blender-only modelling ships first, TRELLIS.2 (trellis-silicon) waits for a measured run

- **Status:** accepted for the fallback (route d); the TRELLIS.2 default is **unverified**, blocked on two person steps
- **Date:** 2026-12-04
- **Ticket:** DM-1194 (Artis epic, sprint 1 research)

## Context

Artis turns a concept or turnaround image into a 3D model, then finishes it in Blender. Four routes were in scope:
(a) Microsoft TRELLIS.2 on Apple Silicon through `sanchez-kim/trellis-silicon`, (b) hosted Tripo (paid, out of scope
for now: the person, 2026-12-04), (c) Stability AI's Stable Fast 3D, and (d) no generator: Artis models the subject in
Blender from the images. Hunyuan3D 2.1 is excluded (territory clause that reaches output; on the gamedev deny-list).
Rigging and animation are out of scope.

The probe ran on the person's Mac in a per-attempt scratch folder (`$P` below, `$TMPDIR/artis-probe-<attempt>/`) with
isolated uv, Python, Hugging Face, XDG and Torch caches. Nothing was installed into `/Applications`, `~/.omp`,
`~/.claude`, `~/.codex` or the repository, and no paid service was called. The scratch folder, including every
downloaded weight, was removed at the end (see [Cleanup](#cleanup)).

### Host and tool versions (recorded before probing)

| Item | Observed |
|---|---|
| `sw_vers` | macOS 27.2.1, build 26B131 |
| `uname -m` / CPU / memory | arm64 / Apple M1 Max / 68,719,476,736 bytes (64 GB) |
| Free disk on `/` | 405 GB |
| `xcode-select -p` | `/Library/Developer/CommandLineTools` (no `/Applications/Xcode.app`) |
| `xcodebuild -version` | `xcode-select: error: tool 'xcodebuild' requires Xcode, but active developer directory '/Library/Developer/CommandLineTools' is a command line tools instance` |
| `xcrun -f metal` | `xcrun: error: unable to find utility "metal", not a developer tool or in PATH` |
| `~/.cache/huggingface/token` | absent (checked 16:11, 16:17, 16:21, 16:29 and just before submitting) |
| git | 2.54.0 (Apple Git-157) |
| System `python3` | 3.9.6 (not used) |
| uv (scratch) | 0.13.13, `uv-aarch64-apple-darwin.tar.gz` sha256 `9e859ab62a9ad9a37ad8f33bb6982fd1529f1d6cd166355b77eb30fec703a5e5` (matches the release's `.sha256`) |
| Python (uv-managed) | CPython 3.11.18, `torch 2.12.1`, `torch.backends.mps.is_available() == True` |
| Blender (scratch) | 5.3.0 (build 2026-11-10), `blender-5.3.0-macos-arm64.dmg` sha256 `2d802b54766741e612cead50b03ebbc8eb64dadc71eda932573d256b8a784720` (matches `download.blender.org/release/Blender5.3/blender-5.3.0.sha256`), signed by Team ID `68UA947AUU`, bundled Python 3.13.13 |

## Question 1 — Licences: allow/deny table

Read from the licence files and model cards on 2026-12-04 (Hugging Face API `cardData`, GitHub `license.spdx_id`, the
licence texts themselves). "Allow" means Artis may use it for the person's work, including commercial output. Pins are
the exact revisions the probe fetched.

| Route | Component | Pin | Licence | Code | Weights | Output (commercial) | Notes |
|---|---|---|---|---|---|---|---|
| (a) | `sanchez-kim/trellis-silicon` | `eaae74ab54e355653c4ab8cc10c27e7461857564` (2026-11-17) | MIT | **allow** | — | — | the Mac port, the CLI and the patches |
| (a) | `microsoft/TRELLIS.2` code | `75fbf0183001ed9876c8dbb35de6b68552ee08bd` (pinned by `setup.sh`) | MIT | **allow** | — | — | upstream README also names nvdiffrast and nvdiffrec (rows below) |
| (a) | `microsoft/TRELLIS.2-4B` weights | HF `af44b45f2e35a493886929c6d786e563ec68364d` | MIT (not gated) | — | **allow** | **allow** | 16.24 GB repo; the `512` pipeline loads 9.65 GB of it |
| (a) | `microsoft/TRELLIS-image-large` (sparse-structure decoder) | HF `25e0d31ffbebe4b5a97464dd851910efc3002d96` | MIT (not gated) | — | **allow** | **allow** | one 148 MB checkpoint is loaded |
| (a) | `facebook/dinov3-vitl16-pretrain-lvd1689m` | HF `ea8dc2863c51be0a264bab82070e3e8836b02d51` | DINOv3 License (Meta, 2025-08-19), gated `manual` | — | **allow, conditional** | **allow** | Grant §1.a: use, reproduce, distribute, modify, worldwide, royalty-free. Meta makes no claim on outputs; §5.a: you own derivatives. Conditions: the person accepts the licence on Hugging Face (never the agent); redistribution must carry the licence (Artis never redistributes the weights, each machine downloads them with its own token); §1.b.v forbids ITAR and military, weapons, nuclear and espionage uses, and Trade Control targets; §5.b ends the licence if you sue Meta over the materials. |
| (a) | `ZhengPeng7/BiRefNet` background remover | HF `e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4` | MIT (not gated) | **allow** | **allow** | **allow** | `trellis-silicon` replaces upstream's RMBG-2.0 with this at a pinned revision (`trust_remote_code`) |
| (a) | `briaai/RMBG-2.0` | — | CC BY-NC 4.0, gated | — | **deny** | **deny** | upstream `pipeline.json` default; only used if `REMBG_MODEL=briaai/RMBG-2.0` is set. Artis must never set it. |
| (a) | Metal kernels `mtlgemm` `c2e5d3f`, `mtlmesh` `5e67493`, `mtlbvh` `fe6660b`, `mtldiffrast` `db3186b`, `trellis2-apple` (o-voxel) `6055b86`, `utils3d` `9a4eb15` | as listed | MIT (each repo's `LICENSE`) | **allow** | — | **allow** | `mtldiffrast` is an MIT reimplementation that is API-compatible with nvdiffrast, not a copy of it |
| (a) on CUDA | `NVlabs/nvdiffrast` (imported by upstream `o-voxel/postprocess.py` on CUDA) | — | NVIDIA Source Code License (1-Way Commercial) §3.3: "may be used ... non-commercially ... research or evaluation purposes only" | **deny** | — | **deny** (when it bakes the texture) | not installed on the Mac path. It matters for the Windows/CUDA story (Question 5) |
| (b) | `tripo-cli` (npm) | 0.11.5 (2026-12-03) | MIT, Node >= 22.12 | **allow** | hosted, not distributed | paid plan: **allow** (Terms §5.2.2: Paid Content is yours, commercial use allowed, not used for training). Free plan: **deny** (§5.2.1, terms of 2026-11-13: Free Outputs are public by default and their rights are waived to everyone, so they are neither private nor exclusive. Tripo's own help page still says that "Tripo retains all rights" for free users, which conflicts with the terms. Either reading rules out free use.) | paid route, out of scope now (the person, 2026-12-04) |
| (c) | `Stability-AI/stable-fast-3d` code | `main` (last push 2025-01-22) | Stability AI Community License (2024-07-05) | **deny as default** | — | — | commercial use needs registration with Stability AI, ends at USD 1M annual revenue, and requires a NOTICE file plus "Powered by Stability AI" on product docs or UI (§IV.a) |
| (c) | `stabilityai/stable-fast-3d` weights | HF `f0c9a8ffd62cb1bbc8a7a53c9f87a0be1b6be778` | same licence, gated `auto` | — | **deny as default** | conditional: §IV(iii) you own outputs, but §IV.b forbids using outputs to train foundation models, and the revenue cap and registration apply | the README marks MPS as "experimental", needs `PYTORCH_ENABLE_MPS_FALLBACK=1` and an OpenMP runtime from a third-party site (mac.r-project.org) |
| (d) | Blender | 5.3.0 | GPL-2.0-or-later | **allow** (run as a separate program) | — | **allow** (GPL §0: "the output from the Program is covered only if its contents constitute a work based on the Program") | the bpy scripts Artis writes are its own work |
| excluded | Hunyuan3D 2.1 | — | Tencent Hunyuan community licence | **deny** | **deny** | **deny** | on the gamedev deny-list (territory clause). Not re-read here. |

**Commercial use of route (a) output:** allowed. Every component on the Mac path is MIT except DINOv3, which places
no restriction on owning or commercially using generated meshes beyond the trade-control and military-use limits in
§1.b.v. The output carries no attribution duty. The person must not switch the background remover to RMBG-2.0.

## Question 2 — TRELLIS.2 on the Mac: blocked on the DINOv3 token (the Metal path is also blocked on Xcode)

### Install (observed)

```sh
# scratch env (sanitised: $P = $TMPDIR/artis-probe-<attempt>)
export PATH=$P/bin:/usr/bin:/bin:/usr/sbin:/sbin UV_CACHE_DIR=$P/cache/uv UV_PYTHON_INSTALL_DIR=$P/cache/uv-python \
  UV_NO_CONFIG=1 HF_HOME=$P/cache/hf HF_TOKEN_PATH=$HOME/.cache/huggingface/token XDG_CACHE_HOME=$P/cache/xdg \
  XDG_CONFIG_HOME=$P/config TORCH_HOME=$P/cache/torch
git clone https://github.com/sanchez-kim/trellis-silicon.git $P/trellis-silicon
git -C $P/trellis-silicon checkout eaae74ab54e355653c4ab8cc10c27e7461857564
cd $P/trellis-silicon && /usr/bin/time -l env SKIP_METAL=1 bash setup.sh
```

Observed: exit 0, **21.48 s real** (clones, a CPython 3.11.18 download, and 78 locked packages from
`requirements.lock` into a fresh uv cache), and `All patches applied.` followed by
`WARNING: Not logged into HuggingFace.` Footprint after setup: `.venv` 1001 MB, uv cache 957 MB, uv Python 78 MB.
Dependency pins: TRELLIS.2 `75fbf01`, `mtlbvh` `fe6660b`, `mtlmesh` `5e67493`, `trellis2-apple` `6055b86`, `utils3d`
`9a4eb15`, `mtldiffrast` `db3186b` and `mtlgemm` `c2e5d3f` (both unpinned upstream; HEAD at clone time). With
`SKIP_METAL=1` none of the Metal packages is built.

### Generation run (observed: stops at the gated DINOv3 download)

```sh
cd $P/out && /usr/bin/time -l env SPARSE_CONV_BACKEND=none $P/trellis-silicon/.venv/bin/trellis-silicon \
  brighella_input.png --output noauth_probe
```

Input: `assets/brighella_input.png` in trellis-silicon, the project's public-domain (CC0) sample "Brighella on a
pedestal" (Met Museum 201769), 512×512 RGB, sha256 `66f5ab29548203ebe7e4634e6eda1df63bd8029bf444955accd95f83d3152ac0`.

Observed output (paths sanitised):

```text
Loading pipeline...
[SPARSE] Conv backend: none; Attention backend: naive
Warning: You are sending unauthenticated requests to the HF Hub. Please set a HF_TOKEN to enable higher rate limits and faster downloads.
[ATTENTION] Using backend: naive
httpx.HTTPStatusError: Client error '401 Unauthorized' for url 'https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m/resolve/main/config.json'
...
OSError: You are trying to access a gated repo.
Make sure to have access to it at https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m.
401 Client Error. (Request ID: Root=1-6b133d00-3a13e4603527c1ea12525661;a33c9d7b-7689-49e9-bd66-9946f3d59aab)
Cannot access gated repo for url https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m/resolve/main/config.json.
Access to model facebook/dinov3-vitl16-pretrain-lvd1689m is restricted. You must have access to it and be authenticated to access it. Please log in.
      237.26 real        39.28 user        26.56 sys
         12477202432  maximum resident set size
         15267787616  peak memory footprint
```

Exit 1 after 237 s. Most of that time went on downloading the ungated `512` checkpoints. The peak memory footprint was
already **15.27 GB** while the flow models loaded, before any sampling, which agrees with upstream's 16.9-18.5 GB for
a full `512` run on an M5/32 GB. No mesh was produced, so **wall time, peak memory during generation, face count,
non-manifold and open-boundary edges and texture resolution are not measured.**

### Weights: downloads and sizes (observed)

The CLI fetches every weight on first run through `huggingface_hub` into `$HF_HOME/hub`. To fetch them ahead of time
(`hf` is in the `.venv`):

```sh
hf download microsoft/TRELLIS.2-4B --revision af44b45f2e35a493886929c6d786e563ec68364d \
  --include 'pipeline.json' 'ckpts/ss_flow_img_dit_1_3B_64_bf16.*' 'ckpts/shape_dec_next_dc_f16c32_fp16.*' \
  'ckpts/tex_dec_next_dc_f16c32_fp16.*' 'ckpts/slat_flow_img2shape_dit_1_3B_512_bf16.*' 'ckpts/slat_flow_imgshape2tex_dit_1_3B_512_bf16.*'
hf download microsoft/TRELLIS-image-large --revision 25e0d31ffbebe4b5a97464dd851910efc3002d96 --include 'ckpts/ss_dec_conv3d_16l8_fp16.*'
hf download ZhengPeng7/BiRefNet --revision e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4   # observed 13.4 s
hf download facebook/dinov3-vitl16-pretrain-lvd1689m --revision ea8dc2863c51be0a264bab82070e3e8836b02d51  # needs the token
```

| Repository (snapshot) | Bytes on disk, observed | Status |
|---|---|---|
| `microsoft/TRELLIS.2-4B` (`512` subset: 5 checkpoints + `pipeline.json`) | 9,650,631,092 | downloaded, then removed |
| `microsoft/TRELLIS-image-large` (`ss_dec_conv3d_16l8_fp16`) | 147,592,391 | downloaded, then removed |
| `ZhengPeng7/BiRefNet` | 444,584,990 | downloaded, then removed |
| `facebook/dinov3-vitl16-pretrain-lvd1689m` | 1.21 GB per the HF tree API | **401, not downloaded** |
| **Total, `512` pipeline** | **~11.45 GB** | adding the two `*_1024` flow models (2.58 GB each) for `1024` / `1024_cascade` gives ~16.6 GB |

### Exact person steps that unblock it

1. **DINOv3 licence (both paths):** sign in at <https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m> and
   accept the DINOv3 License. Then create a **read** token and run `hf auth login`, or save it to
   `~/.cache/huggingface/token`. The agent never accepts the licence or handles the token text.
2. **Metal path only:** install Xcode (Mac App Store or developer.apple.com), open it once and accept its licence (or
   run `sudo xcodebuild -license accept` yourself). Point the developer directory at it with
   `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`, then run
   `xcodebuild -downloadComponent MetalToolchain`. Today `xcodebuild` refuses to run (see the host table).

### Reproduce command for DM-1203 (run unchanged once step 1 is done)

```sh
set -euo pipefail
P=$TMPDIR/artis-probe-<attempt>; mkdir -p $P/bin $P/out
curl -sSL -o $P/uv.tar.gz https://github.com/astral-sh/uv/releases/download/0.13.13/uv-aarch64-apple-darwin.tar.gz
echo "9e859ab62a9ad9a37ad8f33bb6982fd1529f1d6cd166355b77eb30fec703a5e5  $P/uv.tar.gz" | shasum -a 256 -c
tar -xzf $P/uv.tar.gz -C $P/bin --strip-components=1
export PATH=$P/bin:/usr/bin:/bin:/usr/sbin:/sbin UV_CACHE_DIR=$P/cache/uv UV_PYTHON_INSTALL_DIR=$P/cache/uv-python \
  UV_NO_CONFIG=1 HF_HOME=$P/cache/hf HF_TOKEN_PATH=$HOME/.cache/huggingface/token XDG_CACHE_HOME=$P/cache/xdg \
  XDG_CONFIG_HOME=$P/config TORCH_HOME=$P/cache/torch
git clone https://github.com/sanchez-kim/trellis-silicon.git $P/trellis-silicon
git -C $P/trellis-silicon checkout eaae74ab54e355653c4ab8cc10c27e7461857564
(cd $P/trellis-silicon && SKIP_METAL=1 bash setup.sh)          # must end with "HuggingFace auth: OK"
cp $P/trellis-silicon/assets/brighella_input.png $P/out/
cd $P/out && /usr/bin/time -l env SPARSE_CONV_BACKEND=none $P/trellis-silicon/.venv/bin/trellis-silicon \
  brighella_input.png --seed 42 --pipeline-type 512 --texture-size 1024 --output brighella_skipmetal
# Metal path (after step 2), in a fresh clone at $P/trellis-silicon-metal:
#   (cd $P/trellis-silicon-metal && bash setup.sh)   # expect mtlbvh/mtldiffrast/cumesh/flex_gemm/o_voxel: OK
#   /usr/bin/time -l $P/trellis-silicon-metal/.venv/bin/trellis-silicon brighella_input.png --seed 42 --output brighella_metal
# Renders and mesh statistics (from a DarkMechanicus checkout; Blender 5.3.0 as recorded above):
#   Blender -b --factory-startup -P docs/reports/artis-image-to-3d/render_views.py -- brighella_skipmetal.glb brighella_skipmetal
```

Repeat the run with the DM-1193 concept `docs/reports/artis-image-generation/codex/prop.png` from
`origin/work/artis-dm-1193` at `44f5bce0f2ab9e3d29a542d9f727094f30f61e86` (sha256
`6eb01e3a104305244d68a3a6e9914f0e3cc935f968e9855cbfdfc31848c47f2b`). Its flat `#D0D0D0` background goes through BiRefNet.
Each run has a 40-minute limit. `render_views.py` prints one `STATS {...}` line: faces, triangles, vertices after
welding UV-seam splits, non-manifold edges, open-boundary edges, texture sizes and the bounding box in metres. It also
writes `<prefix>_front/_threequarter/_side.png`.

## Question 3 — Renders and the cleanup each route needs

**TRELLIS.2: no GLB, so no renders** (blocked as above). Expected cleanup, from upstream's measurements on an M5/32 GB
and **not observed here**: at the `512` default the Metal path exports about 187K faces with 0 open-boundary and
94-361 non-manifold edges. The `SKIP_METAL=1` path skips the hole fill and the remesh, so its GLB keeps the decoder's
open boundaries (trellis-silicon README, Limitations). For a "~20k triangles" brief Artis would therefore need: Decimate
(collapse) from ~187K to the budget, plus a texture re-bake or a normal map from the dense mesh; on the SKIP_METAL path,
hole fill or a voxel remesh first; Merge by Distance, then recalculated normals; real-world scale and origin at the base
centre, since the output has no physical units (unverified until the run).

**Blender-only baselines (observed):** the shared `render_views.py` imports each GLB, welds the vertices that glTF
splits on seams, then counts and renders.

| Baseline | Faces (tris) | Vertices (welded) | Non-manifold | Open boundary | Textures | Bounding box (m) | Cleanup it needs |
|---|---|---|---|---|---|---|---|
| Brighella | 16,728 | 8,403 | 0 | 0 | none (Principled colours only) | 0.118 × 0.118 × 0.250 | none for validity; a UV unwrap and bake if textures are wanted |
| Servo-skull lantern | 19,248 | 9,693 | 48 | 20 | none | 0.156 × 0.158 × 0.301 | the boolean eye sockets and the curve-pipe caps leave a few open or non-manifold edges: Fill Holes on the pipe ends, or a Voxel Remesh of the skull shell, before glTF-Validator |

## Question 4 — Blender-only baseline (route d), 30-minute time-box

Two subjects, each built only with bpy in headless Blender 5.3.0 (`-b --factory-startup -P`). The agent wrote each
model as a script from the reference image, the way Artis would through the Blender MCP's code tool. Scripts:
[`baseline_brighella.py`](../reports/artis-image-to-3d/baseline_brighella.py) (lathe/screw pedestal, skin-modifier
limbs, a flared coat shell, primitive head and mask) and
[`baseline_lantern.py`](../reports/artis-image-to-3d/baseline_lantern.py) (lathe base and cage, sphere skull with
boolean eye sockets, torus and cylinder augmetics, a bezier pipe, an emissive barrel). Both end with modifiers applied,
smooth or auto-smooth shading, one joined object, origin at the base centre and a GLB export.

| Subject | Reference | Time-box | Agent time used (wall clock) | Build | GLB |
|---|---|---|---|---|---|
| Brighella on a pedestal | trellis-silicon `brighella_input.png` (CC0) | 30 min | 16:15:50 → 16:17:16 export, one refinement pass, final renders 16:20 (under 5 min) | 2.81 s real, 177 MB peak footprint | 389,752 bytes, sha256 `e5db4049…85306` |
| Servo-skull desk lantern | DM-1193 `codex/prop.png` @ `44f5bce` | 30 min | 16:19:25 → 16:19:28 export, renders 16:20 (under 5 min including the script) | under 3 s | 496,944 bytes, sha256 `5a7270b8…08775` |

Renders (EEVEE, 768 px, orthographic, front / three-quarter / side; reference on the left of each sheet):

![Brighella: reference, then Blender-only front, three-quarter and side](../reports/artis-image-to-3d/brighella_baseline_sheet.jpg)

![Servo-skull lantern: DM-1193 concept, then Blender-only front, three-quarter and side](../reports/artis-image-to-3d/lantern_baseline_sheet.jpg)

Single views: `docs/reports/artis-image-to-3d/{baseline,lantern_baseline}_{front,threequarter,side}.jpg`.

**Assessment.** Both baselines read as their subject in silhouette and colour blocking, are game-ready in size
(16.7K and 19.2K triangles) and in real metres, and have clean origins. They are stylised blockouts, not finished art:
no sculpted surface detail, no UVs or textures, and simplified anatomy (the Brighella's coat is a shell and its pose is
generic). A minute or two of scripted modelling buys this level. The rest of the 30-minute box would go to edge
bevels, a UV unwrap and procedural materials baked to textures, but not to surface detail comparable to a generator's.
For organic subjects TRELLIS.2 should clearly beat it on surface detail and texture fidelity (upstream sample renders;
not observed here). For hard-surface props like the lantern, the bpy route already holds the budget, gives clean
topology and keeps every part editable.

## Recommendation

1. **Default route for sprint 1: Blender-only modelling from the concept and turnaround (route d).** It is the only
   route measured end to end on this Mac today, needs no gated licence, no Xcode and no 11-17 GB download, its output
   is unencumbered (GPL output clause), and it works the same on Windows.
2. **TRELLIS.2 through trellis-silicon becomes the default for organic and character subjects once it is measured on
   this Mac (unverified now).** It is pinned at `eaae74a`, uses the `512` pipeline and the Metal path when the toolchain
   is present, with `SKIP_METAL=1` as the slower path that leaves open boundaries. Adopt it only if the DM-1203 rerun of
   the command above finishes within 40 minutes, peaks under 32 GB, and gives a GLB that imports into Blender and whose
   three renders read as the subject. Until then route (d) is the default; afterwards it is the fallback (no token,
   under 24 GB memory, Windows, a failed generation, or hard-surface props where bpy wins).
3. **Install (the TRELLIS route), app-owned and per user:** a uv binary pinned by sha256 and a uv-managed CPython 3.11
   under the app's data folder (e.g. `~/Library/Application Support/<app>/artis/image-to-3d/`); the trellis-silicon
   clone at `eaae74a` with its `.venv` (~1.0 GB) built by `SKIP_METAL=1 bash setup.sh` (or `bash setup.sh` when
   `xcrun -f metal` succeeds); `UV_CACHE_DIR` inside that folder, deleted after the install (957 MB); `HF_HOME` inside
   that folder (`hub/` ~11.45 GB for `512`), never the person's global cache. The token is only **read**, through
   `HF_TOKEN_PATH=~/.cache/huggingface/token` from the person's own `hf auth login`; it is never copied, logged or
   stored by the app. The installer confirms the ~13 GB total and checks free space and at least 24 GB of memory first.
   Xcode stays a person step.
4. **Exposure to Artis: a managed one-shot process, not an MCP server.** Artis calls one app-owned wrapper command,
   for example `artis-image-to-3d <image> --out <dir> [--seed N]`. The wrapper sets the env above, runs
   `trellis-silicon` once with a 40-minute timeout and one run at a time per machine (each run takes 15-18 GB), and
   writes a provenance JSON (trellis-silicon commit, weight revisions, seed, Metal or SKIP_METAL, wall time, peak
   memory from `/usr/bin/time -l`). Artis then imports the GLB through the Blender MCP for cleanup and self-check
   (`render_views.py`-style stats and renders). A resident MCP or Gradio server would hold 15 GB of model memory
   between calls for no gain; the README measured resident mode as slower on 32 GB.
5. **Windows story:** TRELLIS.2 upstream supports only Linux with an NVIDIA GPU of 24 GB or more (README: "currently
   tested only on Linux"). Upstream's CUDA texture bake imports nvdiffrast, whose licence allows only non-commercial
   use, so the CUDA route is **denied** for commercial output unless an MIT rasteriser replaces it. On Windows Artis
   therefore uses route (d). The later hosted route is Tripo through `tripo-cli` 0.11.5 (`tripo mcp`, Node >= 22.12),
   following the gamedev plan: API key in the app's secret store, off until the person enables it per folder, behind
   the app-owned default-deny cap proxy with a per-chat generation cap. It must run on a **paid** plan, since Free
   Outputs are public and waived. That route stays closed while the person has paid services off.
6. **Not adopted:** Stable Fast 3D (the community licence's registration, USD 1M revenue cap and "Powered by Stability
   AI" attribution, experimental MPS, an OpenMP runtime from a third-party site); Hunyuan3D 2.1 (deny-list); RMBG-2.0
   (non-commercial).

## Consequences for the build tickets

- **DM-1203 (turnaround to 3D model):** build route (d) as the shipping path. Add the TRELLIS route behind a
  capability check (token file present, at least 24 GB of memory, Metal toolchain optional) and make its first step
  the reproduce command above, recording the measurements this ticket could not take. Size: medium → **large** if both
  routes land in this sprint; otherwise keep it medium and move the TRELLIS wrapper to a follow-up ticket gated on the
  person steps. New risks: the person steps are outstanding; an 11-17 GB first download; 15.3 GB already in use while
  loading; `mtldiffrast` and `mtlgemm` are unpinned upstream (pin them in the wrapper).
- **DM-1201 (Blender and MCP installer):** if the TRELLIS route is adopted, the installer (or a sibling capability)
  also owns the uv binary, the trellis-silicon env and the weights, with the size confirmation above. It never accepts
  the DINOv3 or Xcode licence; Xcode stays a person step listed in the runbook.
- **DM-1204 (modelling and self-check skills):** encode the bpy blockout workflow used here (lathe/screw for turned
  parts, skin + subsurf for limbs, booleans for sockets, origin at the base, metres) and the self-check: weld seam
  vertices before counting non-manifold and open edges, then front, three-quarter and side renders.
  `render_views.py` is a starting point.
- **DM-1208 (glTF-Validator gate):** the baseline GLBs were not run through glTF-Validator here. The lantern's 48
  non-manifold and 20 open edges are a ready test case for the cleanup step.
- **DM-1207 (runbook):** document the two person steps and the disk and memory needs of the TRELLIS route.

## Cleanup

`$P` (trellis-silicon clone and `.venv`, uv and its caches, the uv Python, the Hugging Face cache with
~10.2 GB of weights, Blender 5.3.0 and its dmg, all scratch outputs) was deleted with `rm -rf` at the end of the
attempt. Kept in the repository: the three bpy scripts and the baseline renders under
[`docs/reports/artis-image-to-3d/`](../reports/artis-image-to-3d/).
