/**
 * Self-contained tsdown build for @xiaoxia/dsh-client-notify.
 *
 * Emits:
 *  - lib/index.js  (ESM node-half placeholder for the host Loader)
 *  - lib/client.js (CJS browser closure registered with window.__ModuleLoader__)
 *
 * The browser bundle has no runtime value imports: runtime types are erased
 * and all behavior is plain DOM + the public runtime snapshots. The
 * module/exports preamble mirrors dsh-client-ui-workspace-bounce: the loader
 * factory only injects `require`, so the bundle supplies its own module
 * scaffolding and returns module.exports.
 */
import { defineConfig } from 'tsdown'

const ID = '@xiaoxia/dsh-client-notify'

export default defineConfig([
  {
    name: ID,
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: false,
    fixedExtension: false,
    clean: false,
  },
  {
    name: `${ID}/client`,
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    target: 'es2024',
    dts: false,
    sourcemap: true,
    clean: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }),
    },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
