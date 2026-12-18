import { defineConfig } from 'tsdown'

/** Bundle the service entry and its public subpath modules so package-relative metadata resolves from lib/. */
export default defineConfig(({ env }) => env?.DSH_BUILD_FACE === 'client' ? [] : [
  {
    entry: {
      index: 'lib/types/index.js',
      'address-policy': 'lib/types/address-policy.js',
      identity: 'lib/types/identity.js',
    },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  },
])
