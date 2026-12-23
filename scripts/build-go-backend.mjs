import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exeName = process.platform === 'win32' ? 'donetick.exe' : 'donetick';
const outDir = path.join(appRoot, '.nimi', 'local', 'backend');
const outBinary = path.join(outDir, exeName);

function resolveGoExecutable() {
  if (process.env.GO_BIN && existsSync(process.env.GO_BIN)) {
    return process.env.GO_BIN;
  }
  if (process.platform === 'win32') {
    const standardPath = 'C:\\Program Files\\Go\\bin\\go.exe';
    if (existsSync(standardPath)) {
      return standardPath;
    }
  }
  return 'go';
}

mkdirSync(outDir, { recursive: true });
const pkg = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
const version = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.1.91';
const buildDate = new Date().toISOString();
const goBin = resolveGoExecutable();

const env = {
  ...process.env,
  CGO_ENABLED: '0',
};

process.stdout.write(`[donetick] Building pure-Go companion binary (${exeName})...\n`);
const result = spawnSync(
  goBin,
  [
    'build',
    '-trimpath',
    '-buildvcs=false',
    '-ldflags', `-w -s -X donetick.com/core/config.Version=${version} -X donetick.com/core/config.Commit=nimi -X donetick.com/core/config.BuildDate=${buildDate}`,
    '-o', outBinary,
    '.',
  ],
  {
    cwd: appRoot,
    env,
    stdio: 'inherit',
    windowsHide: true,
  },
);

if (result.status !== 0) {
  throw result.error || new Error(`Go backend build failed with exit code ${String(result.status)}`);
}
process.stdout.write(`[donetick] Built Go companion binary: ${outBinary}\n`);
