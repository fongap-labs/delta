import { writeFileSync } from 'node:fs'

const mode = process.env.FAKE_ACP_MODE || 'permission'
const marker = process.env.FAKE_ACP_MARKER
let buffer = ''
let nextServerId = 9000
let pendingPrompt = null
let pendingPermission = null

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

function finishPrompt(result) {
  if (!pendingPrompt) return
  const { id } = pendingPrompt
  pendingPrompt = null
  pendingPermission = null
  send({ id, result })
}

function handleMessage(message) {
  if (message.method === 'initialize') {
    send({
      id: message.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'delta-fake-acp', version: '0.0.1' },
        agentCapabilities: { promptCapabilities: { image: false, audio: false, embeddedContext: false } },
      },
    })
    return
  }
  if (message.method === 'session/new') {
    send({ id: message.id, result: { sessionId: 'fake-session-1', configOptions: [] } })
    return
  }
  if (message.method === 'session/close') {
    send({ id: message.id, result: {} })
    return
  }
  if (message.method === 'session/prompt') {
    if (mode === 'crash') {
      process.exit(7)
    }
    pendingPrompt = { id: message.id, params: message.params }
    const permissionId = ++nextServerId
    pendingPermission = permissionId
    send({
      id: permissionId,
      method: 'session/request_permission',
      params: {
        sessionId: message.params.sessionId,
        toolCall: { toolCallId: 'call-1' },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    })
    return
  }
  if (message.method === 'session/cancel' && pendingPrompt) {
    pendingPrompt.cancelled = true
    return
  }
  if (Object.hasOwn(message, 'result') && message.id === pendingPermission && pendingPrompt) {
    const outcome = message.result?.outcome
    if (outcome?.outcome === 'selected' && outcome.optionId === 'allow-once' && marker) {
      writeFileSync(marker, 'allowed')
    }
    const stopReason = pendingPrompt.cancelled || outcome?.outcome === 'cancelled' ? 'cancelled' : 'end_turn'
    finishPrompt({ stopReason, _meta: { receivedPermission: message.result } })
  }
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\n')
    if (newline < 0) return
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    handleMessage(JSON.parse(line))
  }
})
process.stdin.on('end', () => {
  if (mode === 'stall-on-eof') setInterval(() => {}, 1000)
  else process.exit(0)
})
