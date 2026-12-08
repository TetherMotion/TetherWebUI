import { execSync } from 'node:child_process';

import { defineConfig } from 'vite';

import pkg from './package.json' with { type: 'json' };

let gitSha = 'unknown';
try {
  gitSha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();
} catch {
  /* no git metadata available (source tarball builds) */
}
const buildTime = new Date().toISOString();

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __GIT_SHA__: JSON.stringify(gitSha),
    __BUILD_TIME__: JSON.stringify(buildTime),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules')) {
            if (id.includes('@codemirror') || id.includes('@lezer')) return 'codemirror';
            if (id.includes('/lit/') || id.includes('/lit-element/') || id.includes('/lit-html/'))
              return 'lit';
            return 'vendor';
          }
          /* Shared wire-protocol helpers: the main entry and the PLC IDE
             both use them, so keep them in one eagerly-loaded chunk
             instead of letting Rollup fold them into whichever feature
             chunk happens to import them first. */
          if (id.includes('/src/protocol/')) return 'protocol';
          /* The lazy `plc-ide` entry statically pulls the whole editor
             surface into one ~500 kB chunk. Split it along feature lines
             so each piece stays small and caches independently. `mon`
             gets its own tiny chunk: dashboard tiles import it on their
             own, so folding it into a feature group would drag that
             group into every tile load. */
          const file = id.match(/\/src\/plc\/([^/]+)\.ts$/)?.[1];
          if (!file) {
            /* IDE composition layers — one chunk per module so the
               god-component splits along the same lines as the source
               instead of folding into a single plc-ide blob. */
            const ide = id.match(/\/src\/plc\/ide\/([^/]+)\.ts$/)?.[1];
            if (ide) return `ide-${ide}`;
            /* Remaining plc modules that would otherwise fold into the
               plc-ide entry: control channel, HA helpers, service layer.
               templates/catalog stays out — it is dynamic-import only. */
            if (/\/src\/plc\/(ctl|ws)\.ts$/.test(id)) return 'plc-ctl';
            if (id.endsWith('/src/plc/ha.ts')) return 'plc-ha';
            if (
              /\/src\/plc\/(build|store|history|projectapi|catalog|typedval|normalize|alarms|templates|editors)\.ts$/.test(
                id,
              )
            )
              return 'plc-svc';
            return;
          }
          if (file === 'mon') return 'plc-mon';
          if (['model', 'sigs', 'types', 'palette', 'stiface'].includes(file)) return 'plc-core';
          if (['fbd-canvas', 'ld-canvas', 'block-doc'].includes(file)) return 'plc-canvas';
          if (['tune', 'curve', 'tempcurve', 'temp-tune'].includes(file)) return 'plc-tune';
          if (['st-editor', 'st-lang', 'st-complete', 'stnav'].includes(file)) return 'plc-st';
          if (['deploymap', 'plcopen'].includes(file)) return 'plc-deploy';
          return;
        },
      },
    },
  },
  plugins: [
    {
      name: 'build-metadata',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'version.json',
          source: `${JSON.stringify({ version: pkg.version, gitSha, buildTime }, null, 2)}\n`,
        });
      },
    },
  ],
});
