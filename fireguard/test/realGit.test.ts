import { describe, expect, it } from 'vitest';
import { realGitFirst } from './realGit.js';

const EXEC_PATH = 'C:/Program Files/Git/ucrt64/libexec/git-core';
const REAL_GIT = 'C:\\Program Files\\Git\\ucrt64\\libexec\\git-core\\git.exe';
const BIN = 'C:\\Program Files\\Git\\ucrt64\\bin';
const PATH = 'C:\\Program Files\\Git\\cmd;C:\\Windows\\System32';

describe('realGitFirst', () => {
  it("puts git's exec-path folder first on a Windows PATH when it holds the real git.exe", () => {
    const asked: string[] = [];
    const path = realGitFirst({ platform: 'win32', path: PATH, execPath: () => EXEC_PATH, exists: (file) => { asked.push(file); return file === REAL_GIT; } });
    expect(path).toBe(`C:\\Program Files\\Git\\ucrt64\\libexec\\git-core;${PATH}`);
    expect(asked).toEqual([REAL_GIT]);
  });

  it('finds the real executable in bin when the helper directory has none', () => {
    const asked: string[] = [];
    const path = realGitFirst({ platform: 'win32', path: PATH, execPath: () => EXEC_PATH, exists: (file) => { asked.push(file); return file === `${BIN}\\git.exe`; } });
    expect(path).toBe(`${BIN};${PATH}`);
    expect(asked).toEqual([REAL_GIT, `${BIN}\\git.exe`]);
  });

  it('leaves PATH alone outside the Git for Windows layout, without git.exe, or when git cannot answer', () => {
    expect(realGitFirst({ platform: 'win32', path: PATH, execPath: () => 'C:/other/helpers/custom', exists: (file) => file === 'C:\\other\\bin\\git.exe' })).toBe(PATH);
    expect(realGitFirst({ platform: 'win32', path: PATH, execPath: () => EXEC_PATH, exists: () => false })).toBe(PATH);
    const noGit = (): string => { throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' }); };
    expect(realGitFirst({ platform: 'win32', path: PATH, execPath: noGit, exists: () => true })).toBe(PATH);
  });

  it('leaves PATH alone off Windows without asking git', () => {
    const unasked = (): string => { throw new Error('git asked off Windows'); };
    expect(realGitFirst({ platform: 'linux', path: '/usr/bin:/bin', execPath: unasked, exists: () => true })).toBe('/usr/bin:/bin');
  });
});
