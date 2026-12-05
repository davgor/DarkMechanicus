# forge-world.json rename refusals on Windows · DM-1065

**Decision: keep the bounded backoff in `replaceForgeFile`.** The recorded refusals came from a kernel handle (System, PID 4) on the manifest. Dark Mechanicus's own publish caused it: `createForge` hard-linked a temporary file into place, then deleted the temporary name. Sprint 4 isolated that holder with a handle lister and a recorded A/B, then fixed it in `8f9e9611` with regression tests. DM-1065 re-tested on the same host, with holders captured at every refusal. The current writers produced no refusal in 46,486 standalone renames or in 12 instrumented runs of the forge test files. No handle of Dark Mechanicus's own process can be open on the manifest during its own rename. The only holders this re-test could produce were brief readers in other processes, such as a git child or a second node process, and the bounded backoff outlasts them.

## The refusal

`replaceForgeFile` (`src/core/repo/forgeManifest.ts`) renames a fully written temporary file over `forge-world.json` with `renameSync`. On Windows, libuv's `fs__rename` ([`src/win/fs.c`](https://github.com/libuv/libuv/blob/v1.x/src/win/fs.c)) calls `MoveFileExW` with `MOVEFILE_REPLACE_EXISTING`. NTFS refuses that with `ERROR_ACCESS_DENIED`, which Node reports as `EPERM`, while another handle is open on the target. This includes a reader that allows deletion. The reader control below opens the manifest with Node's `openSync(file, 'r')`, which libuv opens with `FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE`, and the rename is still refused.

Recorded refusals:

- **DM-918, 2026-11-23:** a local run of `forgeService.test.ts` failed in the force-retirement scenario while replacing `forge-world.json` ([runbook](../runbooks/auto-update.md#local-windows-eperm-during-verification)).
- **Sprint 2:** `forgeService.test.ts` failed 1 of 29 runs on the base revision.
- **Sprint 3 acceptance gate (DM-767), 2026-11-27:** no git child was in flight, the owner had closed, CPU was at 17% and Defender real-time protection was on. A 300-cycle Restart Manager loop in `%TEMP%` found no refusal. Sprint 3 widened the backoff from 300 ms to `RENAME_PAUSES_MS`, which is 50, 100, 200, 400, 800 and 1,000 ms (2,550 ms in all).

All three predate Sprint 4's fix. Before it, `createForge` wrote `<uuid>.tmp`, hard-linked that file as `forge-world.json` and deleted the `.tmp` name.

### Sprint 4's capture

The Sprint 4 acceptance gate (run `rn_01m8dkxc4sq5042d6k76q2r5x3`, DM-768) failed `forgeService.setup.test.ts`: `updateForge`'s rename onto `forge-world.json` was refused (`EPERM`) for the whole 2,550 ms. Commit `8f9e9611` ("Forge: publish a new forge-world.json by rename, not a hard link, so its next rewrite is not refused", 2026-11-27) records what was measured on this Windows host:

- **Holder.** Deleting the temporary second name of the hard-linked manifest leaves a kernel handle (System, PID 4) on the manifest.
- **Effect.** That handle refuses a replacing rename, with legacy or POSIX semantics. The refusal lasted up to a second on a quiet host and past 15 s under load.
- **A/B by creation method.** Link and delete was refused 5–9 times in 120. Plain write, rename and exclusive-copy creation were refused 0 times in 120 each.
- **A/B across the fix.** `createForge` then `updateForge` was refused 8 of 150 times before the change and 0 of 150 after.

The run's gate notes record the root cause as "a kernel (PID 4) handle left by createForge's hard-link-then-delete". The retrospective adds that the flake "was root-caused with a handle lister (kernel PID 4 handle after hard-link-then-delete) and fixed in production instead of tolerated."

The fix publishes a new manifest whole under a temporary name and renames it into place under the writers' lock. `src/main/desktop/forgeManifest.test.ts` guards it: no second name of the manifest is ever deleted, an existing manifest or a held lock is refused untouched, and a busy publishing rename is noted. Commit `806971d3` also releases the writers' lock when a temporary file cannot be deleted.

So Dark Mechanicus itself was the cause, through the handle lifetime its own link-then-delete publish left in the kernel, and Sprint 4 removed that cause. DM-1065 checks what can still hold the manifest now.

## Dark Mechanicus's own handles now

Every source outside tests that opens `forge-world.json`:

| Where | Call | Handle lifetime |
|---|---|---|
| `src/core/repo/forgeManifest.ts` `forgeWorldAt` | `existsSync` and `lstatSync` (through `nodeFs`), `readFileSync` | Synchronous: opened and closed before the call returns |
| `src/main/desktop/forgeManifest.ts` `updateForge`, `forgeProjectFor` | `readFileSync`, `existsSync` | Synchronous |
| `src/main/desktop/forgeService.ts` `worldAt` and admission checks | `readFileSync`, `lstatSync`, `existsSync` | Synchronous |
| `src/main/desktop/forgeGit.ts`, `forgeHealth.ts`, `forgeContext.ts`, `forgeProvisioningWork.ts`, `folderRegistry.ts` | `readFileSync`, `lstatSync`, `existsSync` | Synchronous |
| `src/core/repo/forgeCheckout.ts` `fileVersion` | `lstatSync` | Synchronous |
| `git show HEAD:forge-world.json` in `forgeService.ts` | Reads the object database, not the file | No handle on the file |

None of these sources reads the manifest through `node:fs/promises`, a stream, `fs.watch` or a memory mapping. A synchronous call closes its handle before it returns, on the same thread that later calls `renameSync`. So none of the process's own handles can be open during its own rename.

Other processes that Dark Mechanicus starts can hold the file:

- **git children of the world repository** (sync, check, commit). When a tracked file's stat data changes, git opens it to compare it with the index. The git control below shows such a read refusing a rename. `ForgeService` awaits `worldGitSettled` before each of its manifest writes, so its own syncs and checks are not running then.
- **Project owner processes** run core code such as `forgeWorldAt` and `fileVersion` in their own process. Their synchronous reads can therefore overlap a write in the main process. Each read is a single `readFileSync` or `lstatSync`, a brief hold of the kind the reader control makes.

## Capture

The two tools are in [`forge-rename-eperm-data/`](forge-rename-eperm-data/):

- **[`holders.cs`](forge-rename-eperm-data/holders.cs)** builds `holders.exe` with the .NET Framework compiler that ships with Windows. Without elevation, it names a file's holders from two sources:
  - NTFS's own list of processes using the file (`NtQueryInformationFile` with `FileProcessIdsUsingFileInformation`)
  - Restart Manager (`RmGetList`, which also gives service names)

  With `--serve <pipe>` it answers one path per line over a named pipe, so a synchronous caller can ask at the moment of a refusal. On this loaded host the NTFS answer took 32–47 ms, and both sources together took 55–65 ms. A holder that lets go faster than that appears as a refusal with no holder.
- **[`holder-capture.mjs`](forge-rename-eperm-data/holder-capture.mjs)** repeats a manifest write pattern in fresh folders. It captures holders at every busy refusal and retries on the production pauses. It has three patterns:
  - `current`: the locked temp-and-rename create on main
  - `fixture`: `src/test/forgeFixture.ts`'s in-place write
  - `hardlink`: the pre-Sprint-4 create

  It also runs two positive controls, `reader` and `git`. `--interval` spaces the updates out.

For the test suite, a temporary local change to `replaceForgeFile` called `holders.exe` on every busy refusal. It appended the capture, the refusal message and the call stack to a log. The change was never committed. Each run was one `vitest run` of the 32 `src/main/desktop/forge*` and `src/core/repo/forge*` test files (354 tests):

- **Arm A** ran it 12 times on `origin/main` at `9a0e298c`.
- **Arm B** ran it 8 times, alongside arm A's later runs, in a second worktree whose `createForge` was the pre-Sprint-4 hard-link version.

Host:

- Windows build 26300, x64, Node 24.16.0, not elevated.
- Microsoft Defender real-time protection was on, and the Windows Search service was running.
- The Search index holds items under `%TEMP%` but none under `~/.darkmechanicus`, where Forge Worlds live.
- Many other agents were running builds and tests on the host at the same time.

## Results

[Standalone runs](forge-rename-eperm-data/standalone.jsonl) · [Controls](forge-rename-eperm-data/controls.jsonl) · [Suite runs](forge-rename-eperm-data/suite.jsonl)

| Run | Folder | Renames | Refused | Holder at the refusal |
|---|---|---:|---:|---|
| `current`, `fixture`, `hardlink`: 200 worlds each, 5 updates back to back | `%TEMP%` | 3,200 | 0 | — |
| Same patterns, 4 processes per pattern at once, 300 worlds each | `%TEMP%` | 19,200 | 0 | — |
| Same | `~/.darkmechanicus` | 19,200 | 0 | — |
| `current`, one world updated every 150, 400 or 1,000 ms for about 4 minutes | `%TEMP%` (indexed) | 2,443 | 0 | — |
| Same | `~/.darkmechanicus` (not indexed) | 2,443 | 0 | — |
| Control: a second node process holds the manifest open 3 ms of every 10 ms | `%TEMP%` | 51 | 4 | The reader (`node`). NTFS named it at 10 of 11 refusals and Restart Manager at 6. Each rename succeeded within the backoff, the longest after 1,358 ms. |
| Control: a second process runs `git status` in a loop; same-size manifests every 20 ms | `%TEMP%` | 401 | 6 | Gone before the capture. Each rename succeeded after the first 50 ms pause; the longest took 126 ms. |
| Arm A: forge test files, current code, 12 runs | `%TEMP%` | — | 0 from the file system | — |
| Arm B: forge test files, hard-link `createForge`, 8 runs | `%TEMP%` | — | 0 from the file system | — |

The hard-link rows had 2,600 hard-link creates. Each was followed at once by 5 replacing renames.

**Suite arms.** In both arms, every logged refusal was one that the tests inject through `src/test/busyRename.ts`: 672 in arm A (56 per run) and 440 in arm B (55 per run). Each had that module's message `<code>: rename refused`. Arm A's first run logged before the message field was added, and the stacks of its 56 refusals all run through the `busyRename` tests. No refusal from the file system was logged.

**Suite failures.** Arm A's first run had 2 `forgeService.test.ts` tests time out at 15 s, with no rename refusal involved. Each arm B run failed the 3 `forgeManifest.test.ts` checks of the Sprint 4 create: no second name, the writers' lock, and the publishing rename's retry note. B's code was expected to fail them.

**Installed app.** The installed app (2.1.6) logs every busy retry as `Forge file rename refused (<code>) for <file>; trying again.`. Its `main.log` covers 2026-11-22 to 2026-12-05. It has no such line, and no `EPERM`, `EACCES` or `EBUSY`.

**Why the hard-link pattern no longer reproduces.** Sprint 4 measured 5–9 refusals in 120 for link and delete on this host 8 days earlier. DM-1065's standalone `hardlink` rows and arm B measured 0, a discrepancy this investigation could not explain. One bounded check of what changed found:

- **OS.** Windows is build 26300.9974 (26H2). The newest installed update is from 2026-11-11, before Sprint 4.
- **Defender versions.** Defender runs platform 4.18.26100.4 and engine 1.1.26100.4, with signatures 1.463.608.0 updated daily. Its event log shows no engine change, but an earlier platform version is not visible.
- **Defender features.** On 2026-12-02 18:14, Defender's cloud-delivered configuration turned on feature controls 203, 381 and 402 and `MpFc_SDPv2` (event 5007).
- **Load.** The host load differs from Sprint 4's.

Whether the Defender feature change removed the PID 4 hold is not known [inference]. Sprint 4's own A/B stays the evidence for the holder.

## Conclusion

- **Holder of the recorded refusals: Dark Mechanicus's own publish.** The holder was a kernel handle (System, PID 4) that `createForge`'s hard-link-then-delete left on the manifest. Sprint 4 isolated it with a handle lister and the recorded A/Bs (5–9 of 120 against 0 of 120, and 8 of 150 against 0 of 150), and fixed it in `8f9e9611`. The regression tests in `src/main/desktop/forgeManifest.test.ts` keep it fixed.
- **No handle of Dark Mechanicus's process today.** No source in the app keeps a handle on the manifest across its own rename, and no capture named the writing process.
- **Dark Mechanicus's other processes hold it briefly.** A git child or an owner reading the manifest can refuse a rename while the read lasts. In the git control, each such refusal ended within the first 50 ms pause. `ForgeService` writes only after its own git work has settled, and the backoff covers any other reader.
- **Nothing external held the manifest here.** Defender real-time protection was on and the Search indexer was running. Neither the indexed nor the unindexed folder produced a refusal, whether the updates ran back to back, under parallel load, or spaced out to give a delayed scan time to start.

**The backoff stays as it is:**

- A busy refusal is retried after each of `RENAME_PAUSES_MS`.
- A refusal still busy after 2,550 ms throws `<file> stayed locked for <n> ms` and leaves the target untouched.
- The pauses block the main thread, which is why they are bounded rather than open-ended.

**Rejected alternatives:**

- **A longer schedule.** It is only worth adding with a capture of a holder that outlasts the current one.
- **Replacing an open target with POSIX rename semantics** (`FileRenameInfoEx` with `FILE_RENAME_FLAG_POSIX_SEMANTICS`). Sprint 4 measured that the PID 4 handle refused it too, and Node's `fs` cannot request it without native code.

## Capturing the next refusal

Build the helper once, outside the repository:

```
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /out:%TEMP%\holders.exe docs\reports\forge-rename-eperm-data\holders.cs
```

Run a pattern standalone. If the shell's `NODE_OPTIONS` preloads a file hook, clear `NODE_OPTIONS` first: such a hook can open the named pipe before the harness does.

```
node docs/reports/forge-rename-eperm-data/holder-capture.mjs --holders %TEMP%\holders.exe --base %TEMP%\forge-rename --scenario current --cycles 300 --updates 5
```

To capture holders inside a test run, add these lines locally to `replaceForgeFile`'s `catch`, right after it reads `code`. Do not commit them.

```ts
if (process.env.DM1065_HOLDERS && Object.hasOwn(RENAME_BUSY, code)) {
  const capture = process.getBuiltinModule('node:child_process').execFileSync(process.env.DM1065_HOLDERS, [file], { encoding: 'utf8' })
  process.getBuiltinModule('node:fs').appendFileSync(process.env.DM1065_LOG!, JSON.stringify({ pid: process.pid, attempt, code, message: (error as Error).message, file, capture: JSON.parse(capture) }) + '\n')
}
```

Then run the failing test files with `DM1065_HOLDERS` set to the `holders.exe` path and `DM1065_LOG` set to a log file. A one-shot `holders.exe` query took 66–172 ms on this host, on top of process start. That is fast enough for a holder that outlasts the backoff. Keep the capture with the failed run's evidence.
