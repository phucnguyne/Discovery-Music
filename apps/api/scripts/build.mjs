import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import manifest from '../package.json' with { type: 'json' };

// Bundle the workspace TypeScript sources so the function can load them as JavaScript.
const external = Object.keys(manifest.dependencies).filter(
  (name) => !manifest.dependencies[name].startsWith('workspace:'),
);

await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['src/index.ts'],
  outfile: 'dist/src/index.js',
  bundle: true,
  external,
  platform: 'node',
  format: 'esm',
  target: 'node22',
});
