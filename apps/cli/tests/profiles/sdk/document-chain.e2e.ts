/** Product-entry document chain through the shipped SDK profile with keyless model replay. */
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { describe, expect, it } from 'vitest'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import { messagesResponse } from './fixtures/messages-response.ts'

const launch = resolveExampleLaunch({
  srcBin: fileURLToPath(new URL('../../../src/bin.ts', import.meta.url)),
  mode: 'lib',
})

/** Read one line from the child protocol stream within a bounded window. */
function waitForLine(
  lines: string[],
  predicate: (value: Record<string, unknown>) => boolean,
  stderr: () => string,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 30_000
    const poll = (): void => {
      while (lines.length > 0) {
        const line = lines.shift()!
        if (!line.trim()) continue
        try {
          const value = JSON.parse(line) as Record<string, unknown>
          if (predicate(value)) return resolve(value)
        } catch {
          return reject(new Error(`non-JSON stdout from JSON-RPC agent runtime: ${line}`))
        }
      }
      if (Date.now() >= deadline) return reject(new Error(`timed out waiting for JSON-RPC response; stderr=${stderr()}`))
      setTimeout(poll, 10)
    }
    poll()
  })
}

describe('shipped SDK profile document task chain', () => {
  it('writes and verifies a real document from the product entry without external model access', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-sdk-document-'))
    const document = [
      '# Workspace report',
      '',
      '## Source',
      'Local authorized material.',
      '',
      '## Findings',
      'The verified fact is delta-42.',
      '',
    ].join('\n')
    const modelRequests: Record<string, unknown>[] = []
    const modelServer = createServer((request, response) => {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk) => { body += chunk })
      request.on('end', () => {
        modelRequests.push(JSON.parse(body) as Record<string, unknown>)
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.end(modelRequests.length === 1
          ? messagesResponse({
            type: 'tool_use', id: 'document-write', name: 'write',
            input: { file_path: 'report.md', content: document },
          }, 'tool_use')
          : messagesResponse({ type: 'text', text: 'document delivered' }, 'end_turn'))
      })
    })
    await new Promise<void>(resolve => modelServer.listen(0, '127.0.0.1', resolve))
    const address = modelServer.address()
    if (address === null || typeof address === 'string') throw new Error('model server did not bind a TCP port')
    const child = execa(launch.command, [...launch.args, '--profile', 'sdk'], {
      cwd: root,
      env: {
        ...launch.env,
        DSH_HOME: join(root, '.dsh'),
        DSH_PERMISSION_MODE: 'danger-full-access',
        DSH_TELEMETRY_DISABLED: '1',
        DEEPSEEK_API_KEY: 'keyless-document-no-call',
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
      },
      timeout: 45_000,
      killSignal: 'SIGKILL',
      reject: false,
    })
    const lines: string[] = []
    let stdoutBuffer = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8')
      const parts = stdoutBuffer.split('\n')
      stdoutBuffer = parts.pop() ?? ''
      lines.push(...parts)
    })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    try {
      child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { cwd: root, provider: 'deepseek-official', model: 'deepseek-v4-pro', maxTokens: 2048 },
      })}\n`)
      expect(await waitForLine(lines, value => value.id === 1, () => stderr)).toMatchObject({
        result: { serverInfo: { name: 'deepseek-harness-sdk-runtime' } },
      })
      child.stdin.write(`${JSON.stringify({
        jsonrpc: '2.0', id: 2, method: 'session/prompt',
        params: {
          sessionId: 'main',
          contentBlocks: [{ type: 'text', text: 'Create report.md with the source and findings sections and the fact delta-42.' }],
        },
      })}\n`)
      expect(await waitForLine(lines, value => value.id === 2, () => stderr)).toMatchObject({
        id: 2, result: { messageId: expect.any(String) as unknown },
      })
      await waitForLine(lines, value => value.method === 'session.event'
        && (value.params as Record<string, unknown> | undefined)?.sessionId === 'main'
        && ((value.params as Record<string, unknown> | undefined)?.event as Record<string, unknown> | undefined)?.type === 'turn/end', () => stderr)

      const written = await readFile(join(root, 'report.md'), 'utf8')
      expect(written).toBe(document)
      for (const section of ['## Source', '## Findings']) expect(written).toContain(section)
      expect(written).toContain('delta-42')
      expect(createHash('sha256').update(written).digest('hex')).toMatch(/^[a-f0-9]{64}$/)
      expect(modelRequests).toHaveLength(2)
      expect(JSON.stringify(modelRequests)).toContain('delta-42')

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'shutdown' })}\n`)
      expect(await waitForLine(lines, value => value.id === 3, () => stderr)).toMatchObject({ id: 3, result: {} })
      const exit = await child
      expect(exit.exitCode, `signal=${String(exit.signal)}; stderr=${stderr}`).toBe(0)
      const sessions = await readdir(join(root, '.dsh', 'sessions'), { recursive: true })
      expect(sessions.some(file => file.endsWith('.jsonl.zstd'))).toBe(true)
    } finally {
      child.kill('SIGKILL')
      await child
      await modelServer.close()
      await mkdir(root, { recursive: true })
      await rm(root, { recursive: true, force: true })
    }
  }, 90_000)
})
