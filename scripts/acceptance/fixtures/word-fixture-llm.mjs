/**
 * Deterministic keyless LLM adapter for the Word pilot gate.
 *
 * The task text carries one `WORD_FIXTURE:` line with the `office_revise`
 * arguments. The adapter loads the office skill, calls `office_revise` once,
 * and then reports the tool outcome; a task without that line just answers a
 * plain marker. It resolves the runtime's own `LlmAdapter` from the CLI entry
 * that launched it, so an isolated profile directory can mount it without a
 * package installation, and it never talks to a model service.
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// Resolve the runtime's own adapter base from the CLI entry that launched this
// fixture; the isolated profile has no package installation of its own.
const require = createRequire(pathToFileURL(process.argv[1] ?? import.meta.url))
const { LlmAdapter } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-llm')).href)

let nextCall = 0

function toolChunks(specs) {
  const chunks = []
  for (const [index, spec] of specs.entries()) {
    const id = `word-fixture-${++nextCall}`
    const args = JSON.stringify(spec.args)
    chunks.push(
      { type: 'block-start', index, blockType: 'tool-call' },
      { type: 'tool-call-delta', index, id, name: spec.name, argumentsDelta: args },
      { type: 'block-end', index, block: { type: 'tool-call', id, name: spec.name, arguments: args } },
    )
  }
  chunks.push(
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  )
  return chunks
}

function textChunks(text) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

/** The `WORD_FIXTURE:` specification carried by the task text. */
function specification(messages) {
  const text = messages.flatMap(message => message.role === 'user'
    ? message.content.filter(block => block.type === 'text').map(block => block.text)
    : []).join('\n')
  const line = text.split('\n').find(candidate => candidate.startsWith('WORD_FIXTURE:'))
  return line === undefined ? undefined : JSON.parse(line.slice('WORD_FIXTURE:'.length))
}

/** Last tool result as one line of text. */
function latestToolText(messages) {
  const message = messages.findLast(candidate => candidate.role === 'tool')
  if (message === undefined) return ''
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').replace(/\s+/gu, ' ')
}

function calledTools(messages) {
  return messages.flatMap(message => message.role === 'assistant'
    ? message.content.filter(block => block.type === 'tool-call').map(block => block.name)
    : [])
}

class WordFixtureAdapter extends LlmAdapter {
  async * stream(options) {
    const spec = specification(options.messages)
    const calls = calledTools(options.messages)
    let chunks
    if (spec === undefined) chunks = textChunks('WORD_FIXTURE_PLAIN')
    else if (!calls.includes('skill')) chunks = toolChunks([{ name: 'skill', args: { name: 'office' } }])
    else if (!calls.includes('office_revise')) chunks = toolChunks([{ name: 'office_revise', args: spec }])
    else chunks = textChunks(`WORD_FIXTURE_RESULT:${latestToolText(options.messages)}`)
    for (const chunk of chunks) {
      options.signal?.throwIfAborted()
      yield chunk
    }
  }
}

/** Cordis plugin name. */
export const name = 'word-fixture-llm'
/** LLM registry dependency. */
export const inject = ['llm']

/** Register the keyless adapter on the shipped default provider route. */
export function apply(ctx) {
  ctx.llm.registerAdapter(['deepseek-official'], new WordFixtureAdapter())
}
