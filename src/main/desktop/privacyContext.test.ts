import type * as ChildProcess from 'node:child_process'
import { userInfo } from 'node:os'
import { expect, it, vi } from 'vitest'
import { createPrivacyContext, keepPrivacyContext } from './privacyContext'

const system = vi.hoisted(() => ({ script: '' }))

// Whatever the system's tool is, Node runs `system.script` in its place: a real process through the real `execFile`.
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof ChildProcess>()
  const { promisify } = await import('node:util')
  const execFile = Object.assign(() => undefined, {
    [promisify.custom]: (_file: string, _args: readonly string[], options: ChildProcess.ExecFileOptions) =>
      promisify(real.execFile)(process.execPath, ['-e', system.script], options)
  })
  return { ...real, execFile }
})

const reader = (platform: NodeJS.Platform, run: (file: string, args: readonly string[]) => Promise<string>) => {
  const logger = { warn: vi.fn() }
  return { logger, read: createPrivacyContext({ homeDir: '/home/sam', userName: () => 'sam', platform, run, logger }) }
}

it.each([
  ['darwin', 'Sam Vimes\n', /^\/usr\/bin\/id$/],
  ['win32', 'Sam Vimes\r\n', /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/],
  ['linux', 'sam:x:1000:1000:Sam Vimes,Room 1,,:/home/sam:/bin/sh\n', /^getent$/]
] as const)('reads the full name on %s, asking the system once', async (platform, output, program) => {
  const run = vi.fn(async (_file: string, _args: readonly string[]) => output)
  const { read } = reader(platform, run)
  expect(await read()).toEqual({ homeDir: '/home/sam', userName: 'sam', fullName: 'Sam Vimes' })
  await read()
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0]![0]).toMatch(program)
})

it('leaves the full name empty for an account without one', async () => {
  expect((await reader('linux', async () => '').read()).fullName).toBe('')
})

it('still answers the home folder and user name when the lookup fails, logs it, and asks again next time', async () => {
  const run = vi.fn(async () => 'Sam Vimes').mockRejectedValueOnce(new Error('timed out'))
  const { read, logger } = reader('darwin', run)
  expect(await read()).toEqual({ homeDir: '/home/sam', userName: 'sam', fullName: '' })
  expect(logger.warn).toHaveBeenCalledTimes(1)
  expect((await read()).fullName).toBe('Sam Vimes')
})

it('reads the account it runs under from the system', async () => {
  const logger = { warn: vi.fn() }
  const context = await createPrivacyContext({ homeDir: '/home/sam', logger, platform: 'linux', run: async () => '' })()
  expect(context.userName).toBe(userInfo().username)
})

it('keeps the last context read for those who cannot wait, and asks for it until it is there', async () => {
  const logger = { warn: vi.fn() }
  const sam = { homeDir: '/home/sam', userName: 'sam', fullName: '' }
  const named = { ...sam, fullName: 'Sam Vimes' }
  const read = vi.fn(async () => named).mockRejectedValueOnce(new Error('no account')).mockResolvedValueOnce(sam)
  const privacy = keepPrivacyContext(read, logger)
  expect(privacy.known()).toBeNull()
  await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(1))
  expect(await privacy.read()).toEqual(sam)
  expect(privacy.known()).toEqual(sam)
  await vi.waitFor(() => expect(privacy.known()).toEqual(named))
})

it('answers the full name the system program prints', async () => {
  system.script = 'process.stdout.write("Sam Vimes\\n")'
  const logger = { warn: vi.fn() }
  const read = createPrivacyContext({ homeDir: '/home/sam', userName: () => 'sam', platform: 'darwin', logger })
  expect((await read()).fullName).toBe('Sam Vimes')
  expect(logger.warn).not.toHaveBeenCalled()
})

it('leaves the full name empty and warns once when the system program fails', async () => {
  system.script = 'process.exit(1)'
  const logger = { warn: vi.fn() }
  const read = createPrivacyContext({ homeDir: '/home/sam', userName: () => 'sam', platform: 'darwin', logger })
  expect((await read()).fullName).toBe('')
  expect(logger.warn).toHaveBeenCalledTimes(1)
})

it.each([
  ['D:\\Win', 'D:\\Win'],
  [undefined, 'C:\\Windows']
])('runs PowerShell from the Windows folder when SystemRoot is %s', async (systemRoot, folder) => {
  vi.stubEnv('SystemRoot', systemRoot)
  const run = vi.fn(async (_file: string, _args: readonly string[]) => '')
  await reader('win32', run).read()
  vi.unstubAllEnvs()
  expect(run.mock.calls[0]![0]).toBe(`${folder}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`)
})
