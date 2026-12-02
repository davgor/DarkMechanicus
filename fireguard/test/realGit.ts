/**
 * Vitest global setup: on Windows, every test worker finds the real git.exe first on PATH. Inlined from the app's
 * src/test/realGit.ts: Fireguard cannot import src/test.
 *
 * `git` on a Windows PATH is Git for Windows' launcher (`cmd\git.exe`), which starts the real git.exe as a second
 * process for each call and waits for it. The real binary sets up the same environment for itself, so git behaves the
 * same without the launcher, at one process per call instead of two. The snapshot, CLI and lane tests start hundreds
 * of git processes, and on a loaded Windows runner each process start is what they wait on: CI run 46248514408 timed
 * out three of them at 5 s where other runs take under 1.2 s.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

interface RealGitDeps {
  platform: NodeJS.Platform;
  path: string;
  /** What `git --exec-path` prints: Git's helper directory. */
  execPath: () => string;
  exists: (file: string) => boolean;
}

/** Put the real git.exe first on Windows, including distributions with no executable in libexec. */
export function realGitFirst(deps: RealGitDeps): string {
  if (deps.platform !== 'win32') return deps.path;
  let folder: string;
  try {
    folder = win32.normalize(deps.execPath().trim());
  } catch {
    // No git to ask: the tests that need it fail as they would have.
    return deps.path;
  }
  if (deps.exists(win32.join(folder, 'git.exe'))) return `${folder}${win32.delimiter}${deps.path}`;
  if (!win32.isAbsolute(folder) || win32.basename(folder).toLowerCase() !== 'git-core' ||
      win32.basename(win32.dirname(folder)).toLowerCase() !== 'libexec') return deps.path;
  const bin = win32.resolve(folder, '..', '..', 'bin');
  return deps.exists(win32.join(bin, 'git.exe')) ? `${bin}${win32.delimiter}${deps.path}` : deps.path;
}

export default function setup(): void {
  const path = process.env.PATH ?? '';
  const first = realGitFirst({
    platform: process.platform,
    path,
    execPath: () => execFileSync('git', ['--exec-path'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }),
    exists: existsSync,
  });
  // Workers are started after the global setup, with this process's environment.
  if (first !== path) process.env.PATH = first;
}
