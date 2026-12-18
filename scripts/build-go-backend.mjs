import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const forceRebuild = process.argv.includes('--force');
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

function latestMtimeMs(targetPath) {
  if (!existsSync(targetPath)) {
    return 0;
  }
  const stat = statSync(targetPath);
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  let latest = stat.mtimeMs;
  for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
    const child = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, latestMtimeMs(child));
    } else if (entry.name.endsWith('.go') || entry.name === 'go.mod' || entry.name === 'go.sum') {
      latest = Math.max(latest, statSync(child).mtimeMs);
    }
  }
  return latest;
}

if (!forceRebuild && existsSync(outBinary)) {
  const binaryMtime = statSync(outBinary).mtimeMs;
  const sourceMtime = Math.max(
    latestMtimeMs(path.join(appRoot, 'go.mod')),
    latestMtimeMs(path.join(appRoot, 'go.sum')),
    latestMtimeMs(path.join(appRoot, 'main.go')),
    latestMtimeMs(path.join(appRoot, 'nimi_local.go')),
    latestMtimeMs(path.join(appRoot, 'config')),
    latestMtimeMs(path.join(appRoot, 'internal')),
    latestMtimeMs(path.join(appRoot, 'external')),
    latestMtimeMs(path.join(appRoot, 'migrations')),
    latestMtimeMs(path.join(appRoot, 'logging')),
    latestMtimeMs(path.join(appRoot, 'frontend')),
  );
  if (binaryMtime >= sourceMtime) {
    process.stdout.write(`[donetick] Go companion binary up-to-date: ${outBinary}\n`);
    process.exit(0);
  }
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
