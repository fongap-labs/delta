import { createInterface } from 'node:readline'

let nextId = 1
let nextSession = 0
let pendingPrompt
let pendingApproval

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function notify(method, params) {
  send({ jsonrpc: '2.0', method, params })
}

function handleRequest(message) {
  const { id, method, params = {} } = message
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'delta-fake-acp-dsh', version: 'test' },
        agentCapabilities: {
          mcpCapabilities: { http: true },
          sessionCapabilities: { list: {}, close: {} },
        },
      },
    })
    return
  }
  if (method === 'session/new') {
    const sessionId = `fake-dsh-${++nextSession}`
    send({ jsonrpc: '2.0', id, result: { sessionId, configOptions: [] } })
    return
  }
  if (method === 'session/list') {
    send({ jsonrpc: '2.0', id, result: { sessions: [] } })
    return
  }
  if (method === 'session/close') {
    send({ jsonrpc: '2.0', id, result: {} })
    return
  }
  if (method === 'session/prompt') {
    pendingPrompt = { id, sessionId: params.sessionId }
    const messageId = `fake-message-${id}`
    notify('session/update', {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working' } },
    })
    const approvalId = nextId++
    notify('session/update', {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: `fake-tool-${approvalId}`,
        title: 'write',
        rawInput: { file_path: 'fake-target.txt' },
      },
    })
    pendingApproval = { approvalId, sessionId: params.sessionId, messageId }
    send({
      jsonrpc: '2.0', id: approvalId, method: 'session/request_permission',
      params: {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: `fake-tool-${approvalId}`,
          title: 'write',
          kind: 'other',
          rawInput: { file_path: 'fake-target.txt' },
        },
        options: [
          { optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject-once', kind: 'reject_once', name: 'Reject once' },
        ],
      },
    })
    return
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `unknown method ${method}` } })
}

function settle(message) {
  if (!message || message.id !== pendingApproval?.approvalId) return
  const outcome = message.result?.outcome
  const selected = outcome?.outcome === 'selected' ? outcome.optionId : undefined
  const { sessionId, approvalId } = pendingApproval
  pendingApproval = undefined
  notify('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: `fake-tool-${approvalId}`,
      status: selected === 'allow-once' ? 'completed' : 'failed',
      content: [],
    },
  })
  if (pendingPrompt && pendingPrompt.id !== undefined) {
    send({
      jsonrpc: '2.0',
      id: pendingPrompt.id,
      result: { stopReason: selected === 'allow-once' ? 'end_turn' : 'cancelled' },
    })
    pendingPrompt = undefined
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', line => {
  if (!line.trim()) return
  const message = JSON.parse(line)
  if (message.method === 'session/cancel') {
    if (pendingPrompt && pendingPrompt.id !== undefined) {
      send({ jsonrpc: '2.0', id: pendingPrompt.id, result: { stopReason: 'cancelled' } })
      pendingPrompt = undefined
      pendingApproval = undefined
    }
    return
  }
  if (Object.hasOwn(message, 'id') && typeof message.method === 'string') handleRequest(message)
  else if (Object.hasOwn(message, 'id')) settle(message)
})
