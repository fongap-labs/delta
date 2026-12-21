/** Installed launcher scripts preserve terminal invocation through a minimal runtime fixture. */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { prepareDesktopCli } from '../scripts/prepare-cli.ts'
import { createPortableCliLauncher } from '../scripts/portable-cli-launcher.ts'

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-cli-launcher-')))
  const children: ChildProcessWithoutNullStreams[] = []
  const exits: Promise<unknown>[] = []
  onTestFinished(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await Promise.allSettled(exits)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const application = join(root, 'Application 中文 with spaces.app')
  const platform = process.platform === 'win32' ? 'win32' : 'darwin'
  const resources = join(application, ...platform === 'darwin' ? ['Contents', 'Resources'] : ['resources'])
  const cli = join(resources, 'runtime', 'cli')
  prepareDesktopCli(cli, platform)
  const electron = join(application, ...platform === 'darwin' ? ['Contents', 'MacOS', 'DeepSeek Harness'] : ['DeepSeek Harness.exe'])
  mkdirSync(dirname(electron), { recursive: true })
  if (platform === 'win32') copyFileSync(process.execPath, electron)
  else symlinkSync(process.execPath, electron)
  const entry = join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(join(dirname(entry), 'package.json'), '{"type":"module"}\n')
  writeFileSync(entry, [
    'const chunks = []',
    'for await (const chunk of process.stdin) chunks.push(chunk)',
    "process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), value: process.env.DSH_CLI_TEST_VALUE, nodeMode: process.env.ELECTRON_RUN_AS_NODE, input: Buffer.concat(chunks).toString('hex') }))",
    "process.stderr.write('separate stderr\\n')",
    'process.exitCode = 23',
    '',
  ].join('\n'))
  const command = join(cli, 'bin', platform === 'win32' ? 'dsh.cmd' : 'dsh')
  function start(args: string[], executable = command) {
    // cmd fixture inputs contain no metacharacters; POSIX cases exercise literal expansion characters separately.
    const child = platform === 'win32'
      ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${executable}" ${args.map(value => `"${value}"`).join(' ')}"`], {
        cwd: root, env: { ...process.env, DSH_CLI_TEST_VALUE: 'kept' }, stdio: 'pipe', windowsVerbatimArguments: true,
      })
      : spawn(executable, args, { cwd: root, env: { ...process.env, DSH_CLI_TEST_VALUE: 'kept' }, stdio: 'pipe' })
    children.push(child)
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    exits.push(closed)
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text })
    child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text })
    return { child, closed, stdout: () => stdout, stderr: () => stderr }
  }
  return { root, command, start }
}

it('preserves common arguments, cwd, environment, binary input, stderr and exit status', async () => {
  const f = fixture()
  const args = ['plugin', '--profile', 'desktop', 'hello world', '中文 🚀', '']
  const run = f.start(args)
  const input = Buffer.from([0, 1, 10, 255])
  run.child.stdin.end(input)
  expect(await run.closed, run.stderr()).toBe(23)
  expect(JSON.parse(run.stdout())).toEqual({ args, cwd: f.root, value: 'kept', nodeMode: '1', input: input.toString('hex') })
  expect(run.stderr()).toBe('separate stderr\n')
})

it.skipIf(process.platform === 'win32')('resolves chained command symlinks without expanding argument contents', async () => {
  const f = fixture()
  const link = join(f.root, 'command-link')
  const command = join(f.root, 'dsh')
  symlinkSync(relative(f.root, f.command), link)
  symlinkSync(link, command)
  const args = ['quote"inside', 'trailing\\', '%PATH%', '$HOME', '`literal`', '']
  const run = f.start(args, command)
  run.child.stdin.end()
  expect(await run.closed, run.stderr()).toBe(23)
  expect(JSON.parse(run.stdout())).toMatchObject({ args, cwd: f.root, nodeMode: '1' })
})

it.skipIf(process.platform !== 'win32')('resolves portable paths and preserves arguments and exit status from another working directory', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'delta-portable-cli-')))
  const portableRoot = join(root, 'Delta 中文 portable with spaces')
  const app = join(portableRoot, 'App')
  const workingDirectory = join(root, 'Different working directory')
  const cli = join(app, 'delta.cmd')
  const electron = join(app, 'DeltaApp.exe')
  const entry = join(app, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  const children: ChildProcessWithoutNullStreams[] = []
  const exits: Promise<unknown>[] = []
  onTestFinished(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await Promise.allSettled(exits)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  mkdirSync(dirname(entry), { recursive: true })
  mkdirSync(workingDirectory, { recursive: true })
  copyFileSync(process.execPath, electron)
  writeFileSync(cli, createPortableCliLauncher('DeltaApp.exe'))
  writeFileSync(entry, [
    'process.stdout.write(JSON.stringify({',
    'args: process.argv.slice(2), cwd: process.cwd(),',
    'portable: process.env.DELTA_PORTABLE, root: process.env.DELTA_PORTABLE_ROOT, home: process.env.DSH_HOME, deltaHome: process.env.DELTA_HOME,',
    'userData: process.env.DSH_DESKTOP_USER_DATA_DIR, appData: process.env.APPDATA, localAppData: process.env.LOCALAPPDATA,',
    'temp: process.env.TEMP, tmp: process.env.TMP, nodeMode: process.env.ELECTRON_RUN_AS_NODE,',
    '}))',
    "process.stderr.write('portable cli stderr\\n')",
    'process.exitCode = 23',
    '',
  ].join('\n'))
  const args = ['--version', 'hello world', '中文 🚀', '']
  const child = spawn(process.env.ComSpec ?? 'cmd.exe', [
    '/d', '/s', '/c', `""${cli}" ${args.map(value => `"${value}"`).join(' ')}"`,
  ], { cwd: workingDirectory, env: process.env, stdio: 'pipe', windowsVerbatimArguments: true })
  children.push(child)
  const closed = new Promise<number | null>((resolveExit, reject) => {
    child.once('error', reject)
    child.once('close', resolveExit)
  })
  exits.push(closed)
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => { stdout += text })
  child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text })
  child.stdin.end()
  expect(await closed, stderr).toBe(23)
  const result = JSON.parse(stdout) as {
    args: string[]
    cwd: string
    portable: string
    root: string
    home: string
    deltaHome: string
    userData: string
    appData: string
    localAppData: string
    temp: string
    tmp: string
    nodeMode: string
  }
  const expectedUserData = join(portableRoot, 'Data', 'UserData')
  const expectedTemp = join(portableRoot, 'Data', 'Temp')
  expect(result.args).toEqual(args)
  expect(result.cwd).toBe(workingDirectory)
  expect(result.portable).toBe('1')
  expect(resolve(result.root)).toBe(portableRoot)
  expect(resolve(result.home)).toBe(join(portableRoot, 'Data', 'Home'))
  expect(resolve(result.deltaHome)).toBe(join(portableRoot, 'Data', 'Home'))
  expect(resolve(result.userData)).toBe(expectedUserData)
  expect(resolve(result.appData)).toBe(expectedUserData)
  expect(resolve(result.localAppData)).toBe(expectedUserData)
  expect(resolve(result.temp)).toBe(expectedTemp)
  expect(resolve(result.tmp)).toBe(expectedTemp)
  expect(result.nodeMode).toBe('1')
  expect(stderr).toBe('portable cli stderr\n')
})
