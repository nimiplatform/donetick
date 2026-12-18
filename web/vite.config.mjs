import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite'
import react from '@vitejs/plugin-react-swc'
import { defineConfig } from 'vite'

const WEB_ROOT = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(WEB_ROOT, '..')
const BUILD_DIR = path.resolve(APP_ROOT, 'dist', 'renderer')

const pkg = JSON.parse(
  fs.readFileSync(path.join(WEB_ROOT, 'package.json'), 'utf-8'),
)

export default ({ command }) =>
  defineConfig({
    root: WEB_ROOT,
    base: '/',
    cacheDir: path.resolve(APP_ROOT, '.vite'),
    define: {
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(pkg.version),
      'import.meta.env.VITE_APP_API_URL': JSON.stringify(''),
      'import.meta.env.VITE_IS_SELF_HOSTED': JSON.stringify('true'),
    },
    esbuild: {
      drop: command === 'build' ? ['console', 'debugger'] : [],
    },
    plugins: [
      nimiAppVitePlugin({ root: APP_ROOT }),
      react(),
    ],
    build: {
      outDir: BUILD_DIR,
      emptyOutDir: true,
      sourcemap: false,
    },
    server: {
      host: '127.0.0.1',
      port: 4434,
      strictPort: true,
    },
    resolve: {
      alias: [
        {
          find: '@',
          replacement: path.resolve(WEB_ROOT, 'src'),
        },
      ],
    },
  })
