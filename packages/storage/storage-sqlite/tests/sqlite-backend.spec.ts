import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { runKvBackendContract } from '../../storage/tests/contract.ts'
import { SqliteStorageBackend } from '../src/backend.ts'

const roots: string[] = []

async function freshDatabase(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-storage-sqlite-'))
  roots.push(root)
  return join(root, 'storage.db')
}

afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

runKvBackendContract('sqlite', async () => {
  const path = await freshDatabase()
  return {
    backend: new SqliteStorageBackend({ path }),
    reopen: async () => new SqliteStorageBackend({ path }),
  }
})

describe('sqlite backend specifics', () => {
  const descriptor = { name: 'shape', version: 1, tables: ['t'], hasGlobal: true }

  it('serves an in-process database without a filesystem path', async () => {
    const backend = new SqliteStorageBackend({ path: ':memory:' })
    const unit = await backend.kv.open(descriptor)
    await unit.putRecord('t', 'k', { hello: 'world' })
    await expect(unit.loadAll()).resolves.toMatchObject({ tables: { t: { k: { hello: 'world' } } } })
    await backend.close()
  })

  it('keeps records and the global slot across a reopen', async () => {
    const path = await freshDatabase()
    const first = new SqliteStorageBackend({ path })
    const unit = await first.kv.open(descriptor)
    await unit.putRecord('t', 'k', { persisted: true })
    await unit.setGlobal({ g: 1 })
    await first.close()
    const second = new SqliteStorageBackend({ path })
    const reopened = await second.kv.open(descriptor)
    await expect(reopened.loadAll()).resolves.toEqual({ tables: { t: { k: { persisted: true } } }, global: { g: 1 } })
    await second.close()
  })

  it('rejects an incompatible on-disk schema version', async () => {
    const path = await freshDatabase()
    const raw = new DatabaseSync(path)
    raw.exec('PRAGMA user_version = 99')
    raw.close()
    const backend = new SqliteStorageBackend({ path })
    await expect(backend.kv.open(descriptor)).rejects.toMatchObject({ code: 'version-mismatch' })
    await backend.close()
  })

  it('rejects a unit version outside the descriptor contract', async () => {
    const path = await freshDatabase()
    const first = new SqliteStorageBackend({ path })
    await (await first.kv.open(descriptor)).close()
    await first.close()
    const second = new SqliteStorageBackend({ path })
    await expect(second.kv.open({ ...descriptor, version: 2 })).rejects.toMatchObject({ code: 'version-mismatch' })
    await second.close()
  })

  it('rejects double-open of one unit as a plain caller error', async () => {
    const backend = new SqliteStorageBackend({ path: ':memory:' })
    await backend.kv.open(descriptor)
    await expect(backend.kv.open(descriptor)).rejects.toThrow(/already open/)
    await backend.close()
  })

  it('rejects a unit whose name violates the identifier rule', async () => {
    const backend = new SqliteStorageBackend({ path: ':memory:' })
    await expect(backend.kv.open({ ...descriptor, name: 'Bad-Name' })).rejects.toThrow(/violates/)
    await backend.close()
  })
})
