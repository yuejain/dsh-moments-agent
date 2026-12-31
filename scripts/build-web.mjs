import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, relative, resolve } from 'node:path';

const root = resolve('client/web');
const outdir = resolve('dist/panel');
const { outputFiles, metafile } = await build({
  entryPoints: ['client/web/app.js', 'client/web/styles.css'],
  outdir, bundle: true, minify: true, target: 'chrome110', platform: 'browser',
  format: 'esm', charset: 'utf8', legalComments: 'inline', write: false, metafile: true,
});
const source = {};
for (const input of Object.keys(metafile.inputs).sort()) {
  const key = relative(root, input).replaceAll('\\', '/');
  if (key.startsWith('../')) throw Error('Unexpected panel import ' + key);
  const data = await readFile(input);
  source[key] = createHash('sha256').update(data).digest('hex');
}
await mkdir(outdir, { recursive: true });
for (const f of outputFiles) {
  if (dirname(f.path) !== outdir) throw Error('Unexpected bundle output');
  await writeFile(f.path, f.contents);
}
await writeFile(resolve(outdir, 'inputs.json'), JSON.stringify(source));
console.log('Panel:', Object.keys(source).length, 'inputs ->', outputFiles.length, 'assets');
