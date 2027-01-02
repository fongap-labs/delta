import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
const [record] = process.argv.slice(2)
appendFileSync(`${record}.pids`, `${process.pid}\n`)
// Local fixture, no networking or dependencies. Only sanitized test arguments are recorded.
const lines = createInterface({ input: process.stdin })
for await (const line of lines) {
  let m
  try { m = JSON.parse(line) } catch { continue }
  if (m.id === undefined) continue
  let result
  if (m.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'delta-local-fixture', version: '1.0.0' } }
  else if (m.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'Echo the supplied test input', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, annotations: { readOnlyHint: true } }] }
  else if (m.method === 'tools/call' && m.params?.name === 'echo') {
    appendFileSync(record, JSON.stringify({name: m.params.name, text: m.params.arguments?.text}) + '\n')
    result = { content: [{ type: 'text', text: 'MCP echo: ' + m.params.arguments?.text }] }
  } else if (m.method === 'ping') result = {}
  else { process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Method not handled'}})+'\n'); continue }
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\n')
}
