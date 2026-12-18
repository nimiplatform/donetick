import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(appRoot, 'web');
const viteBin = path.join(webRoot, 'node_modules', 'vite', 'bin', 'vite.js');
const targetDistDir = path.join(appRoot, 'dist', 'renderer');

if (!existsSync(viteBin)) {
  throw new Error(`Vite CLI not found at ${viteBin}. Run pnpm install first.`);
}

process.stdout.write('[donetick] Building React/Vite renderer...\n');
const result = spawnSync(
  process.execPath,
  [viteBin, 'build', '--mode', 'selfhosted'],
  {
    cwd: webRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
    },
    stdio: 'inherit',
    windowsHide: true,
  },
);

if (result.status !== 0) {
  throw result.error || new Error(`Vite renderer build failed with exit code ${String(result.status)}`);
}

if (!existsSync(path.join(targetDistDir, 'index.html'))) {
  throw new Error(`Expected renderer output at ${path.join(targetDistDir, 'index.html')}`);
}

process.stdout.write(`[donetick] Renderer built to ${targetDistDir}\n`);
