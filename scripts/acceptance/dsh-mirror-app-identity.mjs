#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createSign } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const JWT_CLOCK_SKEW_SECONDS = 60
const JWT_LIFETIME_SECONDS = 600
const API_VERSION = '2022-11-28'
const TARGET_OWNER = 'fongap-labs'
const TARGET_REPOSITORY = 'fongap-labs/delta'
const CANONICAL_PERMISSIONS = ['contents:write', 'metadata:read', 'workflows:write']

export function createGitHubAppJwt({ clientId, privateKey, nowSeconds = Math.floor(Date.now() / 1000) }) {
  assert.ok(typeof clientId === 'string' && /^[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*$/u.test(clientId), 'mirror App client ID is invalid')
  assert.ok(typeof privateKey === 'string' && privateKey.length > 0, 'mirror App private key is missing')
  assert.ok(Number.isSafeInteger(nowSeconds) && nowSeconds > JWT_CLOCK_SKEW_SECONDS, 'JWT clock value is invalid')
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({
    iat: nowSeconds - JWT_CLOCK_SKEW_SECONDS,
    exp: nowSeconds + JWT_LIFETIME_SECONDS - JWT_CLOCK_SKEW_SECONDS,
    iss: clientId,
  })).toString('base64url')
  const signingInput = `${header}.${payload}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  signer.end()
  return `${signingInput}.${signer.sign(privateKey).toString('base64url')}`
}

function githubApiRoot(apiUrl) {
  const root = new URL(apiUrl)
  assert.equal(root.protocol, 'https:', 'GitHub API URL must use HTTPS')
  assert.equal(root.username, '', 'GitHub API URL must not contain credentials')
  assert.equal(root.password, '', 'GitHub API URL must not contain credentials')
  assert.equal(root.search, '', 'GitHub API URL must not contain a query string')
  assert.equal(root.hash, '', 'GitHub API URL must not contain a fragment')
  root.pathname = root.pathname.replace(/\/+$/u, '') || '/'
  root.search = ''
  root.hash = ''
  return root
}

function githubApiEndpoint(root, path, query = '') {
  const url = new URL(root)
  url.pathname = `${root.pathname === '/' ? '' : root.pathname}${path}`
  url.search = query
  url.hash = ''
  return url
}

function githubHeaders(token, extra = {}) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': API_VERSION,
    ...extra,
  }
}

async function requestJson(fetchImpl, url, init, label) {
  const response = await fetchImpl(url, { redirect: 'error', ...init })
  assert.ok(response.ok, `GitHub ${label} request failed with HTTP ${String(response.status)}`)
  return response.json()
}

export function auditInstallationPermissions(value) {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), 'GitHub App installation permissions are invalid')
  for (const key of Object.keys(value)) {
    assert.ok(['contents', 'metadata', 'workflows'].includes(key), `GitHub App installation has unapproved permission ${key}`)
  }
  assert.equal(value.contents, 'write', 'GitHub App installation contents permission must be write')
  assert.equal(value.workflows, 'write', 'GitHub App installation workflows permission must be write')
  if (value.metadata !== undefined) {
    assert.equal(value.metadata, 'read', 'GitHub App installation metadata permission must be read')
  }
  return CANONICAL_PERMISSIONS
}

export async function resolveMirrorAppIdentity({ clientId, privateKey, apiUrl, fetchImpl = fetch, nowSeconds }) {
  const root = githubApiRoot(apiUrl)
  const token = createGitHubAppJwt({ clientId, privateKey, ...(nowSeconds === undefined ? {} : { nowSeconds }) })
  const app = await requestJson(fetchImpl, githubApiEndpoint(root, '/app'), {
    headers: githubHeaders(token),
  }, 'App identity')
  assert.ok(Number.isSafeInteger(app?.id) && app.id > 0, 'GitHub App response has an invalid numeric ID')
  assert.equal(app.client_id, clientId, 'GitHub App response client ID mismatch')

  const installations = await requestJson(fetchImpl, githubApiEndpoint(root, '/app/installations', 'per_page=100'), {
    headers: githubHeaders(token),
  }, 'App installations')
  assert.ok(Array.isArray(installations), 'GitHub App installations response is not an array')
  assert.equal(installations.length, 1, 'mirror App must have exactly one installation')
  const installation = installations[0]
  assert.ok(Number.isSafeInteger(installation?.id) && installation.id > 0, 'mirror App installation ID is invalid')
  assert.equal(installation.app_id, app.id, 'mirror App installation belongs to a different App')
  assert.equal(installation.target_type, 'Organization', 'mirror App installation is not an organization installation')
  assert.equal(installation.account?.login, TARGET_OWNER, `mirror App installation account must be ${TARGET_OWNER}`)
  assert.equal(installation.repository_selection, 'selected', 'mirror App installation must select repositories explicitly')
  assert.ok(installation.suspended_at === null || installation.suspended_at === undefined, 'mirror App installation is suspended')
  const permissions = auditInstallationPermissions(installation.permissions)

  const accessToken = await requestJson(fetchImpl, githubApiEndpoint(root, `/app/installations/${String(installation.id)}/access_tokens`), {
    method: 'POST',
    headers: githubHeaders(token, { 'Content-Type': 'application/json' }),
    body: '{}',
  }, 'App installation token')
  assert.ok(typeof accessToken?.token === 'string' && accessToken.token.length > 0, 'GitHub App installation token is missing')

  const repositories = await requestJson(fetchImpl, githubApiEndpoint(root, '/installation/repositories', 'per_page=100'), {
    headers: githubHeaders(accessToken.token),
  }, 'App installation repositories')
  assert.equal(repositories?.total_count, 1, 'mirror App installation must access exactly one repository')
  assert.ok(Array.isArray(repositories.repositories) && repositories.repositories.length === 1, 'GitHub App installation repositories response is invalid')
  assert.equal(repositories.repositories[0]?.full_name, TARGET_REPOSITORY, `mirror App installation must only access ${TARGET_REPOSITORY}`)

  return {
    appId: app.id,
    clientId: app.client_id,
    installation: {
      id: installation.id,
      account: installation.account.login,
      repositorySelection: installation.repository_selection,
      permissions,
      repositories: [TARGET_REPOSITORY],
    },
  }
}

function formatIdentityMarker(identity, workflowSha) {
  const installation = identity.installation
  return [
    `dsh-engine-mirror: APP_ID ${identity.appId}`,
    `CLIENT_ID ${identity.clientId}`,
    `WORKFLOW_SHA ${workflowSha}`,
    `INSTALLATION_ID ${installation.id}`,
    `ACCOUNT ${installation.account}`,
    `REPOSITORY_SELECTION ${installation.repositorySelection}`,
    `PERMISSIONS ${installation.permissions.join(',')}`,
    `REPOSITORIES ${installation.repositories.join(',')}`,
  ].join(' ')
}

async function main() {
  const workflowSha = process.env.DSH_MIRROR_WORKFLOW_SHA
  assert.match(workflowSha, /^[0-9a-f]{40}$/u, 'trusted workflow commit SHA is invalid')
  const identity = await resolveMirrorAppIdentity({
    clientId: process.env.DSH_MIRROR_CLIENT_ID,
    privateKey: process.env.DSH_MIRROR_PRIVATE_KEY,
    apiUrl: process.env.GITHUB_API_URL,
  })
  console.log(formatIdentityMarker(identity, workflowSha))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await main()
  } catch (error) {
    console.error(`dsh-mirror-app-identity: FAIL ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
