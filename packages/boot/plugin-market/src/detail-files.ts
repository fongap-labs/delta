/**
 * Git repository files for plugin detail documents, through GitHub or GitLab single-file APIs with a cached partial
 * clone as the fallback for repositories those APIs cannot serve anonymously.
 */
import {
  DetailFailure, encodePath, fetchBody, README_NAMES, readmeByName, type DetailFiles, type ReadFile, type RemoteFileOptions,
} from '@deepseek-ai/dsh-plugin-detail'
import { isPrivateAddress } from '@deepseek-ai/dsh-web/address-policy'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { RepositoryCache } from './repository-cache.ts'

/** A repository as single-file APIs and Git address it. */
export interface RepositoryRef {
  /** Lower-case host name, without port. */
  readonly host: string
  /** The project path below the host, such as `owner/repo` or `group/subgroup/project`, without `.git`. */
  readonly project: string
  /** URL Git fetches from: `https://<host>/<project>.git`, or the configured http(s) URL as written for other forms. */
  readonly url: string
}

/** Which single-file API a host offers anonymously. */
type FileApi = 'github' | 'gitlab' | undefined

/** Single-file API settings and the clone fallback of repository sources. */
export interface RepositoryFileOptions extends RemoteFileOptions {
  /** Lower-case hosts serving the GitLab repository files API; `github.com` always uses GitHub's raw file host. */
  readonly gitlabHosts: readonly string[]
  /** The clone cache's reads. */
  readonly cache: Pick<RepositoryCache, 'isPublic' | 'read' | 'readme'>
  /**
   * Whether a repository host may resolve to a private, loopback, link-local, or
   * metadata address. Off by default: repository URLs come from market index
   * documents, so they must not reach local or intranet services. A deployment
   * whose market intentionally serves intranet repositories opts in.
   */
  readonly allowPrivateHosts: boolean
}

/**
 * Refuse a repository whose host resolves to a private, loopback, link-local,
 * or metadata address before any API request or clone. A literal address is
 * classified directly; a host name is resolved once and every address must be
 * public. A resolution failure is left to the transport, which reports it with
 * the established error taxonomy.
 * @param repository - the repository about to be read.
 * @param allowPrivateHosts - whether the deployment opted into private targets.
 * @throws {DetailFailure} `denied` when any resolved address is not public.
 */
export async function assertRepositoryHostAllowed(repository: RepositoryRef, allowPrivateHosts: boolean): Promise<void> {
  if (allowPrivateHosts) return
  const host = repository.host.replace(/^\[|\]$/gu, '')
  if (host === '') return
  let addresses: readonly string[]
  if (isIP(host) !== 0) {
    addresses = [host]
  } else {
    try {
      addresses = (await lookup(host, { all: true, order: 'verbatim' })).map(entry => entry.address)
    } catch {
      return
    }
  }
  const blocked = addresses.find(address => isPrivateAddress(address))
  if (blocked === undefined) return
  throw new DetailFailure(
    'denied',
    `refusing to read ${repository.url}: it resolves to the private or local address ${blocked}`,
  )
}

function apiUrl(api: Exclude<FileApi, undefined>, repository: RepositoryRef, ref: string, path: string): string {
  return api === 'github'
    ? `https://raw.githubusercontent.com/${repository.project}/${encodeURIComponent(ref)}/${encodePath(path)}`
    // The repository URL's origin keeps a self-hosted GitLab's scheme and port.
    : `${new URL(repository.url).origin}/api/v4/projects/${encodeURIComponent(repository.project)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`
}

/**
 * Files of one repository at a commit, or at its default branch. Hosts with a single-file API are read through it; a
 * missing answer is confirmed with an anonymous request to the repository's smart HTTP endpoint, and a repository that
 * needs credentials, or a host without such an API, is read from the cached partial clone.
 * @param repository - the repository.
 * @param commit - a full commit id, or undefined for the default branch.
 * @param options - API hosts, deadline, lifetime, and the clone cache.
 * @returns the files.
 */
export function repositoryFiles(repository: RepositoryRef, commit: string | undefined, options: RepositoryFileOptions): DetailFiles {
  const api: FileApi = repository.host === 'github.com' ? 'github' : options.gitlabHosts.includes(repository.host) ? 'gitlab' : undefined
  const ref = commit ?? 'HEAD'
  /** An API read: the bytes, or undefined for an answer that does not distinguish a missing file from a private repository. */
  const fromApi = async (path: string, maxBytes: number, signal: AbortSignal, via: Exclude<FileApi, undefined>) => {
    const body = await fetchBody(apiUrl(via, repository, ref, path), maxBytes, signal, options)
    if (body.ok) return body.bytes
    if (body.status !== 404 && body.status !== 401 && body.status !== 403) {
      throw new DetailFailure('network', `${repository.url}: ${path} answered HTTP ${String(body.status)}`)
    }
    return undefined
  }
  // One resolution per repository read: a refused or allowed host stays settled.
  let hostAllowed: Promise<void> | undefined
  const ensureHostAllowed = (): Promise<void> =>
    hostAllowed ??= assertRepositoryHostAllowed(repository, options.allowPrivateHosts)
  return {
    key: `git:${repository.url}#${ref}`,
    async read(path, maxBytes, signal) {
      await ensureHostAllowed()
      if (api !== undefined) {
        const bytes = await fromApi(path, maxBytes, signal, api)
        if (bytes !== undefined || await options.cache.isPublic(repository.url)) return bytes
      }
      return await options.cache.read(repository.url, commit, path, maxBytes, signal)
    },
    async readme(dir, maxBytes, signal) {
      await ensureHostAllowed()
      if (api !== undefined) {
        const read: ReadFile = (path, max, readSignal) => fromApi(path, max, readSignal, api)
        // The first name settles most lookups; the others are worth asking only where a miss is authoritative.
        const found = await readmeByName(read, dir, maxBytes, signal, README_NAMES.slice(0, 1))
        if (found !== undefined) return found
        if (await options.cache.isPublic(repository.url)) return await readmeByName(read, dir, maxBytes, signal, README_NAMES.slice(1))
      }
      return await options.cache.readme(repository.url, commit, dir, maxBytes, signal)
    },
  }
}
