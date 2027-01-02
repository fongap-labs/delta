import type { UiModuleDescriptor, WebProductBootstrap } from '../../delta-core/src/web-contract.mjs'
export interface UiManifest {
  schema_version: number
  protocol: string
  entries: string[]
  loader: string
  globals: { registration: string; graph: string; directoryPicker: string; access: string; ready: string }
  revision: string
  packages: { name: string; version: string; client: string | null; assets?: string | null; client_metadata: Pick<UiModuleDescriptor, 'inject' | 'external' | 'immediately'> }[]
  files: { path: string; sha256: string }[]
}
const json = (value: unknown) => (JSON.stringify(value) ?? 'undefined').replaceAll('<', '\\u003c')

export function composeUiGraph(manifest: UiManifest, bootstrap: WebProductBootstrap) {
  if (manifest.protocol !== bootstrap.protocol || !Array.isArray(bootstrap.modules)) throw new Error('UI/backend protocol mismatch.')
  const packages = new Map(manifest.packages.map(pkg => [pkg.name, pkg]))
  const modules = new Map<string, UiModuleDescriptor>()
  const configuration = new Map(bootstrap.modules.map(module => [module.id, module.config]))
  for (const id of manifest.entries) {
    if (modules.has(id) || !packages.get(id)?.client) throw new Error('Invalid UI composition.')
    modules.set(id, { id, config: configuration.get(id) })
  }
  const loader = manifest.loader
  if (!packages.get(loader)?.client) throw new Error('UI module loader is missing.')
  modules.set(loader, { id: loader })
  const entries: (UiModuleDescriptor & { url: string; rev: string })[] = [...modules.values()].map(module => {
    const pkg = packages.get(module.id)!
    const metadata = pkg.client_metadata
    return {
      ...module,
      inject: metadata.inject,
      external: metadata.external,
      immediately: metadata.immediately,
      url: `plugins/??${module.id}/client.js&rev=${manifest.revision}`,
      rev: manifest.revision,
    }
  })
  for (const extension of bootstrap.extensions ?? []) {
    if (modules.has(extension.id) || !/^plugins\//.test(extension.url)) throw new Error('Invalid UI extension.')
    entries.push(extension)
  }
  // Factory registration is lazy; all factories arrive before the UI composition runs.
  const batches = entries.map(entry => ({ phase: 'bootstrap', url: entry.url, rev: manifest.revision, entries: [entry.id] }))
  return { rev: manifest.revision, entries, batches }
}

export function renderUiIndex(index: string, manifest: UiManifest, bootstrap: WebProductBootstrap) {
  const graph = composeUiGraph(manifest, bootstrap)
  const loader = manifest.loader
  const queue = `(()=>{const pendingQueue=[];window[${json(manifest.globals.registration)}]={mode:"queue",pendingQueue,load(registration){pendingQueue.push(registration)},create(options){if(this.mode!=="queue")throw new Error("UI module system already initialized");const index=pendingQueue.findIndex(registration=>registration.id===${json(loader)});if(index<0)throw new Error("UI module loader did not arrive");const registration=pendingQueue.splice(index,1)[0];const exports=registration.factory(specifier=>{throw new Error("Unknown UI bootstrap dependency: "+specifier)});return exports.createClientModuleSystem(this,{id:registration.id,exports},options)}}})()`
  const scripts = graph.batches.map(batch => `<script src="${batch.url.replaceAll('&', '&amp;')}"></script>`).join('')
  const boot = `<script>${queue}</script>${scripts}<script>globalThis[${json(manifest.globals.graph)}]=${json(graph)};globalThis[${json(manifest.globals.directoryPicker)}]=${json(bootstrap.directoryPicker)};globalThis[${json(manifest.globals.access)}]=${json(bootstrap.access)};(globalThis[${json(manifest.globals.ready)}]??=Promise.withResolvers()).resolve()</script>`
  return index.replace(/<head(?:\s[^>]*)?>/i, head => `${head}${boot}`)
}
