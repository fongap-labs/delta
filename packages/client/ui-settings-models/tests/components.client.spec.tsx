// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Schema from '@deepseek-ai/schemastery'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ApiKeyInput } from '../src/client/ApiKeyInput.tsx'
import { ProviderEditor } from '../src/client/ProviderEditor.tsx'
import type { ModelsOperations } from '../src/client/operations.ts'
import { apiKeyFailure } from '../src/client/apiKey.ts'
import { en } from '../src/client/locales.ts'
import { settingsSchema } from './settings-schema.client.ts'

afterEach(cleanup)

const t = (key: keyof typeof en): string => en[key]
const provider = 'custom-api'
const settingsPath = ['providers', provider]
const profileSchema = Schema.object({
  apiKeyEnv: Schema.string().role('credential-ref'),
  api: Schema.union(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']),
  baseURL: Schema.string(),
  models: Schema.array(Schema.object({ id: Schema.string().required(), name: Schema.string() })),
})

function namespace(profile: Record<string, JsonValue> = {}): SettingsNamespaceView {
  const providers: Record<string, JsonValue> = { [provider]: profile }
  return {
    ns: 'llm-pi-ai',
    schema: JSON.parse(JSON.stringify(Schema.object({ providers: Schema.dict(profileSchema) }).toJSON())) as JsonValue,
    value: { providers },
    base: {},
    user: { providers },
    autoGenerate: true,
    applies: 'live',
    secrets: [],
    revision: 1,
  }
}

function setup(options: {
  profile?: Record<string, JsonValue>
  removeFailure?: string
} = {}) {
  const view = namespace(options.profile)
  const onClose = vi.fn()
  const writeSettings = vi.fn<ModelsOperations['writeSettings']>(() => Promise.resolve({ kind: 'written', view }))
  const storeCredential = vi.fn<ModelsOperations['storeCredential']>(() => Promise.resolve(undefined))
  const removeCredential = vi.fn<ModelsOperations['removeCredential']>(
    () => Promise.resolve(options.removeFailure),
  )
  const operations: ModelsOperations = {
    writeSettings,
    storeCredential,
    removeCredential,
    discoverModels: vi.fn<ModelsOperations['discoverModels']>(() => Promise.resolve({ kind: 'found', models: [] })),
  }
  render(<ProviderEditor
    provider={provider}
    displayName="Custom API"
    declared
    namespace={view}
    schema={settingsSchema}
    settingsPath={settingsPath}
    operations={operations}
    t={t}
    readOnly={false}
    onClose={onClose}
    {...options.profile?.['apiKeyEnv'] === undefined ? {} : {
      credential: { configured: true, source: 'file' as const, writable: true, masked: '••••••••' },
    }}
  />)
  return { onClose, operations, writeSettings, storeCredential, removeCredential }
}

describe('custom API credentials', () => {
  it('stores a new key in the credential store and writes only its reference to settings', async () => {
    const { onClose, writeSettings, storeCredential } = setup()
    fireEvent.change(screen.getByLabelText<HTMLInputElement>(en.keyInput), { target: { value: 'sk-custom-key' } })
    fireEvent.click(screen.getByRole('button', { name: en.apply }))

    await waitFor(() => { expect(onClose).toHaveBeenCalledWith(true) })
    expect(writeSettings).toHaveBeenCalledWith('llm-pi-ai', [
      { op: 'set', path: [...settingsPath, 'apiKeyEnv'], value: 'CUSTOM_API_API_KEY' },
    ], 1)
    expect(storeCredential).toHaveBeenCalledExactlyOnceWith('CUSTOM_API_API_KEY', 'sk-custom-key')
    expect(JSON.stringify(writeSettings.mock.calls)).not.toContain('sk-custom-key')
  })

  it('keeps a saved key masked until the user enters a replacement', () => {
    setup({ profile: { api: 'openai-completions', apiKeyEnv: 'TEAM_API_KEY', models: [{ id: 'model-a' }] } })
    const input = screen.getByLabelText<HTMLInputElement>(en.keyInput)
    expect(input.type).toBe('password')
    expect(input.value).toBe('')
    expect(input.placeholder).toBe('••••••••')
    expect(fireEvent.copy(input)).toBe(false)
    expect(fireEvent.cut(input)).toBe(false)

    fireEvent.change(input, { target: { value: 'replacement-key' } })
    fireEvent.click(screen.getByRole('button', { name: en.keyReveal }))
    expect(input.type).toBe('text')
    expect(input.value).toBe('replacement-key')
  })

  it('removes the saved credential only after Apply', async () => {
    const { onClose, removeCredential } = setup({
      profile: { api: 'openai-completions', apiKeyEnv: 'TEAM_API_KEY', models: [{ id: 'model-a' }] },
    })
    const input = screen.getByLabelText<HTMLInputElement>(en.keyInput)
    fireEvent.keyDown(input, { key: 'Delete' })
    expect(removeCredential).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en.apply }))

    await waitFor(() => { expect(onClose).toHaveBeenCalledWith(true) })
    expect(removeCredential).toHaveBeenCalledExactlyOnceWith('TEAM_API_KEY')
  })

  it('keeps the editor open when a saved key cannot be removed', async () => {
    const { onClose, removeCredential } = setup({
      profile: { api: 'openai-completions', apiKeyEnv: 'TEAM_API_KEY', models: [{ id: 'model-a' }] },
      removeFailure: 'Credential store is read-only.',
    })
    fireEvent.keyDown(screen.getByLabelText(en.keyInput), { key: 'Delete' })
    fireEvent.click(screen.getByRole('button', { name: en.apply }))

    expect(await screen.findByText('Credential store is read-only.')).toBeTruthy()
    expect(removeCredential).toHaveBeenCalledExactlyOnceWith('TEAM_API_KEY')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('API key input validation', () => {
  it.each([
    ['', undefined],
    ['sk-valid-123', undefined],
    ['   ', 'keyBlank'],
    ['sk-key with space', 'keyIllegalCharacters'],
    ['API_KEY=value', 'keyIllegalCharacters'],
  ] as const)('validates %j', (value, failure) => {
    expect(apiKeyFailure(value)).toBe(failure)
  })

  it('masks a disabled draft and hides the reveal control', () => {
    const view = render(<ApiKeyInput value="new-key" t={t} />)
    fireEvent.click(screen.getByRole('button', { name: en.keyReveal }))
    expect(screen.getByRole<HTMLInputElement>('textbox').type).toBe('text')
    view.rerender(<ApiKeyInput value="new-key" t={t} disabled />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(document.querySelector('input')?.type).toBe('password')
  })
})
