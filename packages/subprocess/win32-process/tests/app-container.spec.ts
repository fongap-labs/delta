import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { launchInAppContainer } from '../src/app-container.ts'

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
})
