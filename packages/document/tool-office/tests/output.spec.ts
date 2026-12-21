/**
 * Controlled Office output commit over the real filesystem: destination
 * authorization, staging beside the target, and the commit point.
 */
import { describe, expect, it } from 'vitest'
import { link, lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OfficeToolError } from '../src/error.ts'
import { commitStagedOutput, discardStaged, resolveOutputTarget, stagePath } from '../src/output.ts'

/** Minimal ZIP header; the commit step only validates the archive magic. */
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])

/** One workspace with an existing source document. */
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'office-output-'))
  const source = join(root, 'source.docx')
  await writeFile(source, ZIP)
  return { root, source }
}

/** Whether this platform/account lets the test create links. */
async function canLink(kind: 'symbolic' | 'hard', target: string, path: string): Promise<boolean> {
  try {
    if (kind === 'symbolic') await symlink(target, path, 'file')
    else await link(target, path)
    return true
  } catch {
    return false
  }
}

describe('Office output commit', () => {
  it('authorizes a new destination and an existing regular file inside the workspace', async () => {
    const { root, source } = await workspace()
    try {
      expect(resolveOutputTarget(source, 'new.docx', root).path).toBe(join(root, 'new.docx'))
      await writeFile(join(root, 'existing.docx'), ZIP)
      expect(resolveOutputTarget(source, 'existing.docx', root).path).toBe(join(root, 'existing.docx'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('denies the source document as the destination', async () => {
    const { root, source } = await workspace()
    try {
      expect(() => resolveOutputTarget(source, 'source.docx', root)).toThrow(OfficeToolError)
      expect(() => resolveOutputTarget(source, join(root, 'source.docx'), root)).toThrow(/destination is the source/u)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('denies a hard link that aliases the source', async () => {
    const { root, source } = await workspace()
    const alias = join(root, 'alias.docx')
    try {
      if (!await canLink('hard', source, alias)) return
      expect(() => resolveOutputTarget(source, 'alias.docx', root)).toThrow(/destination is the source/u)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('denies a symlinked destination', async () => {
    const { root, source } = await workspace()
    const target = join(root, 'real.docx')
    const alias = join(root, 'alias.docx')
    try {
      await writeFile(target, ZIP)
      if (!await canLink('symbolic', target, alias)) return
      expect(() => resolveOutputTarget(source, 'alias.docx', root)).toThrow(/symbolic link/u)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('denies a destination outside the workspace', async () => {
    const { root, source } = await workspace()
    const outside = await mkdtemp(join(tmpdir(), 'office-outside-'))
    try {
      expect(() => resolveOutputTarget(source, join(outside, 'copy.docx'), root)).toThrow(/outside the workspace/u)
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('denies a missing destination directory', async () => {
    const { root, source } = await workspace()
    try {
      expect(() => resolveOutputTarget(source, 'missing/copy.docx', root)).toThrow(/directory does not exist/u)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('publishes the staged document at the commit point', async () => {
    const { root, source } = await workspace()
    try {
      const target = resolveOutputTarget(source, 'result.docx', root)
      const staged = stagePath(target)
      expect(staged.startsWith(target.parent)).toBe(true)
      await writeFile(staged, Buffer.concat([ZIP, Buffer.from('body')]))
      expect(commitStagedOutput(staged, target, new AbortController().signal)).toBe(target.path)
      expect((await readFile(target.path)).subarray(0, 4)).toEqual(ZIP.subarray(0, 4))
      expect(existsSync(staged)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a staged file that is not a document archive and removes it', async () => {
    const { root, source } = await workspace()
    try {
      const target = resolveOutputTarget(source, 'result.docx', root)
      const staged = stagePath(target)
      await writeFile(staged, 'not a zip')
      expect(() => commitStagedOutput(staged, target, new AbortController().signal)).toThrow(/not a document archive/u)
      expect(existsSync(staged)).toBe(false)
      expect(existsSync(target.path)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('does not publish a staged document when the call is already aborted', async () => {
    const { root, source } = await workspace()
    try {
      const target = resolveOutputTarget(source, 'result.docx', root)
      const staged = stagePath(target)
      await writeFile(staged, ZIP)
      const controller = new AbortController()
      controller.abort(new Error('cancelled by caller'))
      expect(() => commitStagedOutput(staged, target, controller.signal)).toThrow(/cancelled by caller/u)
      expect(existsSync(staged)).toBe(false)
      expect(existsSync(target.path)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('leaves an existing destination unchanged when the engine produced no staged file', async () => {
    const { root, source } = await workspace()
    try {
      const destination = join(root, 'result.docx')
      const original = Buffer.from('original bytes')
      await writeFile(destination, original)
      const target = resolveOutputTarget(source, 'result.docx', root)
      expect(() => commitStagedOutput(stagePath(target), target, new AbortController().signal)).toThrow()
      expect(await readFile(destination)).toEqual(original)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('discardStaged ignores an absent file', async () => {
    const { root } = await workspace()
    try {
      discardStaged(join(root, 'never-created'))
      expect(await lstat(root).then(info => info.isDirectory())).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
