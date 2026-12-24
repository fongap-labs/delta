#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createSign } from 'node:crypto'
import { pathToFileURL } from 'node:url'

const JWT_CLOCK_SKEW_SECONDS = 60
const JWT_LIFETIME_SECONDS = 600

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

export async function resolveMirrorAppIdentity({ clientId, privateKey, apiUrl, fetchImpl = fetch, nowSeconds }) {
  const appUrl = new URL(apiUrl)
  assert.equal(appUrl.protocol, 'https:', 'GitHub API URL must use HTTPS')
  assert.equal(appUrl.username, '', 'GitHub API URL must not contain credentials')
  assert.equal(appUrl.password, '', 'GitHub API URL must not contain credentials')
  assert.equal(appUrl.search, '', 'GitHub API URL must not contain a query string')
  assert.equal(appUrl.hash, '', 'GitHub API URL must not contain a fragment')
  appUrl.pathname = `${appUrl.pathname.replace(/\/+$/u, '')}/app`
  appUrl.search = ''
  appUrl.hash = ''

  const token = createGitHubAppJwt({ clientId, privateKey, ...(nowSeconds === undefined ? {} : { nowSeconds }) })
  const response = await fetchImpl(appUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
  })
  assert.ok(response.ok, `GitHub App identity request failed with HTTP ${String(response.status)}`)
  const app = await response.json()
  assert.ok(Number.isSafeInteger(app?.id) && app.id > 0, 'GitHub App response has an invalid numeric ID')
  assert.equal(app.client_id, clientId, 'GitHub App response client ID mismatch')
  return { appId: app.id, clientId: app.client_id }
}

async function main() {
  const workflowSha = process.env.DSH_MIRROR_WORKFLOW_SHA
  assert.match(workflowSha, /^[0-9a-f]{40}$/u, 'trusted workflow commit SHA is invalid')
  const identity = await resolveMirrorAppIdentity({
    clientId: process.env.DSH_MIRROR_CLIENT_ID,
    privateKey: process.env.DSH_MIRROR_PRIVATE_KEY,
    apiUrl: process.env.GITHUB_API_URL,
  })
  console.log(`dsh-engine-mirror: APP_ID ${identity.appId} CLIENT_ID ${identity.clientId} WORKFLOW_SHA ${workflowSha}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await main()
  } catch (error) {
    console.error(`dsh-mirror-app-identity: FAIL ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
