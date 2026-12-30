import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const pluginDir = path.join(root, 'dist', 'com.algios.kubedeck.ulanziPlugin');
const releaseDir = path.join(root, 'release');
const zipPath = path.join(releaseDir, `kubedeck-${pkg.version}.zip`);

await mkdir(releaseDir, { recursive: true });
await rm(zipPath, { force: true });
execFileSync('zip', ['-r', '-X', zipPath, '.', '-x', '*.DS_Store', '-x', '__MACOSX/*'], {
  cwd: pluginDir,
  stdio: 'inherit',
});
console.log(`Package ready: ${path.relative(root, zipPath)}`);
