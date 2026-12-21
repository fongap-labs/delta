// @vitest-environment jsdom
/** IME commits the emulator leaves unsent are delivered exactly once. */
import { expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { observeImeCommits } from '../src/client/terminal-ime.ts'

function fakeTerminal(): { terminal: Terminal; send: (data: string) => void; input: ReturnType<typeof vi.fn> } {
  let onData: ((data: string) => void) | undefined
  const input = vi.fn()
  const terminal = {
    onData: (listener: (data: string) => void) => { onData = listener; return { dispose: vi.fn() } },
    input,
  } as unknown as Terminal
  return { terminal, send: (data) => { onData?.(data) }, input }
}

/** Dispatch a key event reporting the composition key code the way xterm reads it. */
function pressKey(node: HTMLElement, type: 'keydown' | 'keyup'): void {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'keyCode', { value: 229 })
  node.dispatchEvent(event)
}

function commit(node: HTMLElement, data: string, init: InputEventInit = {}): void {
  node.dispatchEvent(new InputEvent('input', { data, inputType: 'insertText', bubbles: true, ...init }))
}

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

it('forwards a committed character the emulator never sent', async () => {
  const { terminal, input } = fakeTerminal()
  const node = document.createElement('div')
  document.body.append(node)
  const observer = observeImeCommits(terminal, node)
  try {
    pressKey(node, 'keydown')
    commit(node, '你')
    pressKey(node, 'keyup')
    await settle()
    expect(input).toHaveBeenCalledExactlyOnceWith('你', true)
  } finally { observer.dispose(); node.remove() }
})

it('does not repeat text the emulator already delivered for the keystroke', async () => {
  const { terminal, send, input } = fakeTerminal()
  const node = document.createElement('div')
  document.body.append(node)
  const observer = observeImeCommits(terminal, node)
  try {
    pressKey(node, 'keydown')
    commit(node, '你')
    send('你')
    await settle()
    expect(input).not.toHaveBeenCalled()
  } finally { observer.dispose(); node.remove() }
})

it('ignores composing text and commits without a preceding composition key', async () => {
  const { terminal, input } = fakeTerminal()
  const node = document.createElement('div')
  document.body.append(node)
  const observer = observeImeCommits(terminal, node)
  try {
    commit(node, '你')
    pressKey(node, 'keydown')
    commit(node, '你', { isComposing: true })
    pressKey(node, 'keyup')
    commit(node, '你')
    await settle()
    expect(input).not.toHaveBeenCalled()
  } finally { observer.dispose(); node.remove() }
})

it('discards a pending commit once disposed', async () => {
  const { terminal, input } = fakeTerminal()
  const node = document.createElement('div')
  document.body.append(node)
  const observer = observeImeCommits(terminal, node)
  try {
    pressKey(node, 'keydown')
    commit(node, '你')
    observer.dispose()
    await settle()
    expect(input).not.toHaveBeenCalled()
  } finally { node.remove() }
})
