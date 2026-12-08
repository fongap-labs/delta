import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const repositoryRoot = resolve(import.meta.dirname, '../../..')
const themeStylesheet = join(repositoryRoot, 'packages/client/ui-theme/src/styles/design-platform.css')
const desktopStylesheet = join(repositoryRoot, 'apps/desktop/lib/welcome/design-platform.css')

await mkdir(dirname(desktopStylesheet), { recursive: true })
await copyFile(themeStylesheet, desktopStylesheet)
console.info('desktop build: staged shared design token stylesheet')
