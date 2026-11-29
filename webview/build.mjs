// Builds one self-contained IIFE script + stylesheet per webview page into media/dist.
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import solid from 'vite-plugin-solid';

const root = fileURLToPath(new URL('.', import.meta.url));
const outDir = fileURLToPath(new URL('../media/dist', import.meta.url));
rmSync(outDir, { recursive: true, force: true });

for (const page of ['log', 'commit', 'rebase']) {
  await build({
    root,
    configFile: false,
    logLevel: 'warn',
    plugins: [solid()],
    define: { 'process.env.NODE_ENV': '"production"' },
    resolve: { dedupe: ['solid-js'] },
    build: {
      outDir,
      emptyOutDir: false,
      target: 'es2022',
      sourcemap: false,
      cssCodeSplit: false,
      lib: { entry: `src/${page}/main.tsx`, formats: ['iife'], name: `gitTool_${page}`, fileName: () => `${page}.js`, cssFileName: page }
    }
  });
  console.log(`built media/dist/${page}.js`);
}
