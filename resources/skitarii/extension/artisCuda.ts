import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { ArtisDraftGenerator } from './artisImages'

// ADR 0014: pins of the two consented archives and three weights, followed by the
// SHA-256 of each executable component extracted from those archives.
const INPUTS = {
  'sd.zip': 'a90bcee62d686bc1c00863085ad007b638fe9ec2d2dd666e1ef2dcedfbac22fb',
  'cudart.zip': 'fe20366827d357c00797eebb58244dddab7fd9a348d70090c3871004c320f38d',
  'flux.gguf': 'd1023499ef3f2f82ff7c50e6778495195c1b6cc34835741778868428111f9ff4',
  'qwen.gguf': 'f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a',
  'decoder.safetensors': 'ea4273f02d1fafbf8e1d1c2cf6018ed8748652eb0bf34f2dd91171f16f15ab62'
} as const
const RUNTIME = {
  'cublas64_12.dll': '9513540e4ec4c51ee9e7304138c2cc255c29a8c181f9e80c38efa25738becd99',
  'cublasLt64_12.dll': 'b199d1ff892a81b7fd3d57ba1781549609b41500b36008fef326038393ad46c7',
  'cudart64_12.dll': 'c2c9a9c22a9bcba90e261825968836787b331038047a26770cffb7a583c28344',
  'ggml-base.dll': 'b9b5cfe0d5d559a64a54ddec9b516a43981f671658825f4416c906e8ad967263',
  'ggml-cpu-alderlake.dll': '3c1cd9e6032b6d3416189610413c3fb82ec89e6769160924aba9d08b487fa89e',
  'ggml-cpu-cannonlake.dll': '7979c3cccc7dfe10480d1578251cc31d59b6d8e06e211936e8b974e7a47555b9',
  'ggml-cpu-cascadelake.dll': '219b19f7688fece4438bccf4453604bcad06984942d688fd0fd4f08a4677674b',
  'ggml-cpu-haswell.dll': '5c66de832a2e024257c372f5836847fc6d3218ef2a509855433357c1c5c6f799',
  'ggml-cpu-icelake.dll': 'bae58612d5ea9118f3092ea1ef60def61f9df64c0d13970b843e8991356b2321',
  'ggml-cpu-sandybridge.dll': '8a5c84a66d59955e156f92146cc24bbfe55e253e7d5fa8cf9cff04cfcabf1346',
  'ggml-cpu-skylakex.dll': '2beea952633452c5806aba85106495f69267a82f5a0ba394a97c4f758fabab86',
  'ggml-cpu-sse42.dll': '121d85bb448a9ef6a5d3f44c93215ba24c9bed1950730a329980c8c7ddf8b544',
  'ggml-cpu-x64.dll': '8967774f6bc5ff008ed9223d5c78c32ea223927142473c5c0dce2fc559075fc9',
  'ggml-cuda.dll': 'cac622668b86bab73dd229efe0cbf9cd6b54710e1d15d424e9daa52f1e6275f3',
  'ggml.dll': '7d09e8cf8a829ad6f34567d9ebc2d6c3441303713a8abfffe9c82f07b52f95d4',
  'libsharpyuv.dll': '8dd431d9db0d3b24f3238f5c24e9cf11979da887f6c84f735fb1b1d673d97066',
  'libwebp.dll': '2797bcff288103f810b0e0b7daaa08ec00fcb8c57a76e31abacf3ba48e60bc27',
  'libwebpdemux.dll': '78a0a5c8c32018d1b790351726b3efaa5aafc8282d61fcb4cff1377c7eea21fd',
  'libwebpmux.dll': '59e1c70c8c55cc242df137c5b6d02c6f290989c822a08962302597b86867bf80',
  'sd-cli.exe': 'c7cb1f8faacc210fdca7a4fd3dc6c0fe6703f4c59daafa61979cd4030405226c',
  'stable-diffusion.dll': '5ea0a5c01f64d4e64e32df94a9d49d0af151121a025b456efb173019c681e944',
  'webm.dll': '7d1764be78a760ac119b1516821fb2024ebdd49925cf792e6b20354061d7142a'
} as const
const run = promisify(execFile)

async function verifyFiles(dir: string, pins: Record<string, string>, signal?: AbortSignal) {
  for (const [name, expected] of Object.entries(pins)) {
    const file = join(dir, name)
    if (!(await lstat(file)).isFile()) throw new Error(`Pinned CUDA item is not a regular file: ${name}`)
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(file, { signal, highWaterMark: 4 * 1024 * 1024 })) hash.update(bytes)
    if (hash.digest('hex') !== expected) throw new Error(`Pinned CUDA hash mismatch: ${name}`)
  }
}

function parseGpuPreflight(gpu: string) {
  const [device, driver, free] = gpu.trim().split(',').map(field => field.trim())
  const freeMiB = Number(free)
  // Reserve 384 MiB outside the managed budget (ADR 0014 measured ~4.7 GiB).
  const budgetGiB = Math.min(13, Math.floor((freeMiB - 384) / 1024))
  if (!device || !driver || !Number.isFinite(budgetGiB) || budgetGiB < 5) {
    throw new Error('CUDA0 preflight requires at least 5504 MiB free VRAM')
  }
  return { device, driver, freeMiB, budgetGiB }
}

export const windowsCuda: ArtisDraftGenerator = {
  async prepare(signal) {
    // This is host configuration, never provided by tool arguments. Do not discover, install
    // or fall back to an arbitrary runner, shell, client home, or hosted service.
    if (process.platform !== 'win32' || process.arch !== 'x64') {
      throw new Error('Pinned CUDA concept generation is available on Windows x64 only')
    }
    const configured = process.env.DM_ARTIS_LOCAL_CUDA_ROOT
    const windows = process.env.SystemRoot
    if (!configured || !isAbsolute(configured) || !windows || !isAbsolute(windows)) {
      throw new Error('Configure the previously approved local CUDA assets before generating Artis drafts')
    }
    const root = await realpath(configured)
    const runtime = join(root, 'runtime')
    if (!(await lstat(runtime)).isDirectory()) throw new Error('Pinned CUDA runtime must be a real directory')
    const extra = (await readdir(runtime)).find(name => /\.dll$/i.test(name) && !Object.hasOwn(RUNTIME, name))
    if (extra) throw new Error(`Unpinned CUDA runtime library: ${extra}`)
    await verifyFiles(root, INPUTS, signal)
    await verifyFiles(runtime, RUNTIME, signal)
    const system = join(windows, 'System32')
    const executable = join(runtime, 'sd-cli.exe')
    return async ({ cwd, promptFile, output, index }) => {
      const env = {
        SystemRoot: windows, WINDIR: windows, PATH: system, TEMP: cwd, TMP: cwd, HOME: cwd, USERPROFILE: cwd,
        APPDATA: cwd, LOCALAPPDATA: cwd, CUDA_CACHE_DISABLE: '1'
      }
      const options = { cwd, env, signal, windowsHide: true, timeout: 10_000 }
      // NVML discovers its installed driver via ProgramFiles. The generator does not need it.
      const { stdout: gpu } = await run(join(system, 'nvidia-smi.exe'), [
        '-i', '0', '--query-gpu=name,driver_version,memory.free', '--format=csv,noheader,nounits'
      ], { ...options, env: { ...env, ProgramFiles: process.env.ProgramFiles } })
      const { device, driver, freeMiB, budgetGiB } = parseGpuPreflight(gpu)
      const engine = 'stable-diffusion.cpp 6f3aac6'
      const model = 'FLUX.2 Klein 4B Q4_0'
      const backend = 'cuda0'
      const seed = 42 + index
      const { stdout, stderr } = await run(executable, [
        '--mode', 'img_gen', '--diffusion-model', join(root, 'flux.gguf'), '--llm', join(root, 'qwen.gguf'),
        '--vae', join(root, 'decoder.safetensors'), '--backend', backend, '--max-vram', String(budgetGiB),
        '--width', '512', '--height', '512', '--steps', '4', '--sampling-method', 'euler', '--cfg-scale', '1',
        '--seed', String(seed), '--prompt-file', promptFile, '--output', output
      ], { ...options, timeout: 120_000 })
      if (!/loaded CUDA backend/.test(stderr + stdout) || !/CUDA0.+CUDA MMA/.test(stdout)) {
        throw new Error('Pinned generator did not report CUDA0 execution')
      }
      return { engine, model, backend, seed, device, driver, freeMiB, budgetGiB, pins: INPUTS, runnerSha256: RUNTIME['sd-cli.exe'] }
    }
  }
}
