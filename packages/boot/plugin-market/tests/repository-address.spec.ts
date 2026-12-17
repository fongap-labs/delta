/** Repository-host egress policy: private destinations are refused before any read. */
import { describe, expect, it } from 'vitest'
import { DetailFailure } from '@deepseek-ai/dsh-plugin-detail'
import { assertRepositoryHostAllowed, repositoryFiles, type RepositoryRef } from '../src/detail-files.ts'

const signal = new AbortController().signal

function repository(host: string): RepositoryRef {
  return { host, project: 'owner/project', url: `https://${host}/owner/project.git` }
}

/** A clone cache that fails the test if the address policy lets a read through. */
function unreachableCache(): { isPublic(): never; read(): never; readme(): never } {
  const refuse = (): never => { throw new Error('the clone cache must not be reached') }
  return { isPublic: refuse, read: refuse, readme: refuse }
}

describe('repository host address policy', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '::1', 'fe80::1', 'fd12::1',
  ])('refuses the private address %s', async (host) => {
    await expect(assertRepositoryHostAllowed(repository(host), false)).rejects.toBeInstanceOf(DetailFailure)
  })

  it.each(['127.0.0.1', '10.1.2.3'])('allows %s when the deployment opts in', async (host) => {
    await expect(assertRepositoryHostAllowed(repository(host), true)).resolves.toBeUndefined()
  })

  it('accepts a public literal without a network request', async () => {
    await expect(assertRepositoryHostAllowed(repository('8.8.8.8'), false)).resolves.toBeUndefined()
  })

  it('leaves an unresolvable host to the transport', async () => {
    await expect(assertRepositoryHostAllowed(repository('unresolvable.invalid'), false)).resolves.toBeUndefined()
  })

  it('refuses before a read reaches the clone cache', async () => {
    const files = repositoryFiles(repository('127.0.0.1'), undefined, {
      timeoutMs: 1000, lifetime: signal, gitlabHosts: [], cache: unreachableCache(), allowPrivateHosts: false,
    })
    await expect(files.readme('', 1024, signal)).rejects.toBeInstanceOf(DetailFailure)
  })
})
