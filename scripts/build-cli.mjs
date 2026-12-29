import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { build, transform } from 'esbuild';

// The published package builds one shared graph from tsc modules. Only the checkout's executable
// takes this shortcut. Imported entries (including extension hosts) retain the original module state.
const main = "await import('./cli-main.js')";
// Node preloads and loaders can instrument individual modules by URL. Keep those URLs observable.
const loader = /(?:^|[\s"])(?:--(?:import|require|(?:experimental-)?loader)(?=[=\s"]|$)|-r)/u;
const local = `import.meta.main && !${loader}.test([process.env.NODE_OPTIONS, ...process.execArgv].join(' '))
    ? await import('./local/cli-main.js') : ${main}`;
export function publishedEntry(code) { return code.replace(local, main); }

export async function bundleCli(dist) {
  const dir = join(dist, 'composition/core/cli/internal'), outdir = join(dir, 'local');
  const entry = join(dir, 'entry.js'), code = readFileSync(entry, 'utf8');
  if (code.split(main).length !== 2) throw new Error('Expected one CLI bootstrap import');
  // All chunks are siblings, so each original URL can be resolved before source maps are emitted.
  const urls = { name: 'cli-source-urls', setup(builder) {
    builder.onLoad({ filter: /\.js$/ }, async ({ path }) => {
      if (!path.startsWith(dist + sep)) throw new Error('Unexpected CLI input: ' + path);
      const source = readFileSync(path, 'utf8');
      if (!source.includes('import.meta')) return { contents: source };
      const url = relative(outdir, path).replaceAll('\\', '/');
      const result = await transform(source, { target: 'node24', format: 'esm', sourcemap: 'inline',
        sourcefile: relative(dirname(path), path), sourcesContent: false,
        define: { 'import.meta.url': '__deckentUrl' },
        banner: `const __deckentUrl = new URL(${JSON.stringify(url)}, import.meta.url).href;` });
      return { contents: result.code };
    });
  } };
  await build({ absWorkingDir: dirname(dist), entryPoints: [join(dir, 'cli-main.js')], outdir,
    bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node24', tsconfigRaw: {},
    packages: 'external', external: ['#platform/core/state-root/*'], plugins: [urls],
    sourcemap: 'linked', sourcesContent: false, legalComments: 'eof' });
  writeFileSync(entry, code.replace(main, local));
}
