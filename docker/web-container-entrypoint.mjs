import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'

const containerPort = 3080

function resolveBindAddress() {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (!address.internal && (address.family === 'IPv4' || address.family === 4) && isIP(address.address) === 4) {
        return address.address
      }
    }
  }
  throw new Error('Delta Web could not find a concrete IPv4 address on its container network')
}

function resolveHostPort(environment) {
  const portText = environment.DELTA_PORT ?? '3080'
  if (!/^\d+$/.test(portText)) throw new Error('DELTA_PORT must be an integer from 1 to 65535')
  const port = Number(portText)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('DELTA_PORT must be an integer from 1 to 65535')
  }
  return port
}

function resolveTrustedHosts(environment) {
  const trustedHosts = (environment.DELTA_TRUSTED_HOSTS ?? '')
    .split(',')
    .map(host => host.trim())
    .filter(Boolean)
  if (trustedHosts.some(host => host.startsWith('-') || /\s/.test(host))) {
    throw new Error('DELTA_TRUSTED_HOSTS must be comma-separated host authorities without whitespace')
  }
  return trustedHosts
}

function createWebArguments(environment = process.env) {
  const hostPort = resolveHostPort(environment)
  const publicUrl = environment.DELTA_PUBLIC_URL?.trim() || `http://127.0.0.1:${hostPort}/`
  const trustedHosts = resolveTrustedHosts(environment)
  return [
    '--profile', 'web',
    '--host', resolveBindAddress(),
    '--port', String(containerPort),
    '--no-open',
    '--public-url', publicUrl,
    ...trustedHosts.flatMap(host => ['--trusted-host', host]),
  ]
}

async function startWebProfile() {
  const argumentsForWeb = createWebArguments()
  const entry = new URL('../lib/bin.js', import.meta.url)
  process.argv = [process.execPath, fileURLToPath(entry), ...argumentsForWeb]
  const { runCli } = await import(entry.href)
  await runCli()
}

if (import.meta.main) await startWebProfile()
