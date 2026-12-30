const DEEPSEEK_PLATFORM_ORIGIN = 'https://platform.deepseek.com'
const DEEPSEEK_AUTH_PATHS = new Set(['/dsh/authorize', '/dsh/authorized'])

/** Allow only the official DeepSeek sign-in pages to leave the Electron window. */
export function isDeepSeekAuthorizationUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:'
      && url.origin === DEEPSEEK_PLATFORM_ORIGIN
      && !url.username && !url.password
      && DEEPSEEK_AUTH_PATHS.has(url.pathname)
  } catch {
    return false
  }
}
