import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { appContainerSid, launchInAppContainer } from '../src/app-container.ts'

const isWin32 = process.platform === 'win32'

// 10 when the TCP connection succeeds, 20 when it is refused.
const probe = "try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('8.8.8.8', 53); exit 10 } catch { exit 20 }"
const commandLine = `powershell.exe -NoProfile -NonInteractive -Command "${probe}"`

describe.skipIf(!isWin32)('AppContainer launch', () => {
  it('denies the confined child network access the same probe gets unconfined', () => {
    const control = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], { timeout: 60_000 })
    expect(control.status, 'the unconfined control probe must connect').toBe(10)

    const confined = launchInAppContainer({ commandLine, profileName: 'delta-sandbox-test', timeoutMs: 60_000 })
    expect(confined).toBe(20)
  }, 120_000)

  it('lets the confined child write a directory granted to its container SID', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-appcontainer-grant-'))
    onTestFinished(() =>{  rmSync(directory, { recursive: true, force: true }) })
    const sid = appContainerSid('delta-sandbox-test')
    const grant = spawnSync('icacls', [directory, '/grant', `*${sid}:(OI)(CI)F`], { encoding: 'utf8' })
    expect(grant.status, grant.stdout + grant.stderr).toBe(0)

    const marker = join(directory, 'marker.txt')
    const code = launchInAppContainer({
      commandLine: `cmd.exe /c echo confined> "${marker}"`,
      profileName: 'delta-sandbox-test',
      timeoutMs: 60_000,
    })
    expect(code, 'cmd.exe must run and write inside the granted directory').toBe(0)
    expect(readFileSync(marker, 'utf8').trim()).toBe('confined')
  }, 120_000)
})
