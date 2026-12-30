import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const dist = path.join(root, 'dist');
const pluginDir = path.join(dist, 'com.algios.kubedeck.ulanziPlugin');

await rm(dist, { recursive: true, force: true });
await mkdir(path.join(pluginDir, 'plugin'), { recursive: true });

for (const entry of ['manifest.json', 'en.json', 'assets', 'property-inspector', 'libs']) {
  await cp(path.join(root, 'plugin', entry), path.join(pluginDir, entry), { recursive: true });
}
await cp(path.join(root, 'LICENSE'), path.join(pluginDir, 'LICENSE'));
await writeFile(
  path.join(pluginDir, 'package.json'),
  JSON.stringify({ name: 'kubedeck-ulanzideck-plugin', version: pkg.version, private: true, type: 'commonjs' }, null, 2) + '\n',
);

await build({
  entryPoints: [path.join(root, 'src/plugin/app.ts')],
  outfile: path.join(pluginDir, 'plugin/app.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['bufferutil', 'utf-8-validate'],
  sourcemap: false,
  logLevel: 'info',
});

await build({
  entryPoints: [path.join(root, 'src/cli/kubedeck.ts')],
  outfile: path.join(dist, 'cli.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'info',
});

await build({
  entryPoints: [path.join(root, 'src/dashboard/server.ts')],
  outfile: path.join(dist, 'dashboard.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'info',
});
await cp(path.join(root, 'dashboard/index.html'), path.join(dist, 'dashboard.html'));
await cp(path.join(root, 'dashboard/kubernetes.svg'), path.join(dist, 'kubernetes.svg'));

console.log(`Built ${path.relative(root, pluginDir)}, dist/cli.cjs and dist/dashboard.cjs (v${pkg.version})`);
