import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const customMediaPath = resolve(import.meta.dirname, '../packages/client/ui-theme/generated/custom-media.css')
const customMediaSource = readFileSync(customMediaPath, 'utf8')
const customMedia = [...customMediaSource.matchAll(/@custom-media\s+(--delta-breakpoint-[a-z0-9-]+)\s+(\([^;]+\));/g)]
  .map((match) => {
    const name = match[1]
    const query = match[2]
    if (name === undefined || query === undefined) {
      throw new Error('Generated custom media rule is missing its name or query.')
    }
    return [name, query] as const
  })

/** Expand generated breakpoint aliases before Lightning CSS compiles client stylesheets. */
export function expandDesignCustomMedia(source: string | Uint8Array): Buffer {
  let output = typeof source === 'string' ? source : Buffer.from(source).toString('utf8')
  for (const [name, query] of customMedia) {
    output = output.replaceAll(`(${name})`, query)
  }
  return Buffer.from(output)
}
