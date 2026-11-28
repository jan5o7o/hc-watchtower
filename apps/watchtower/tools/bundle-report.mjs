// Per-module byte attribution for the production bundle.
//
// The docs say the main chunk is ~776 kB and that "something else is heavy",
// without naming it. Guessing is what this script removes: it runs the real
// Vite build with one extra plugin that, at `generateBundle`, reads each
// output chunk's `modules` map (id -> renderedLength) and prints the biggest
// contributors grouped by package.
//
//   node tools/bundle-report.mjs [--top 30] [--chunk index]
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const argv = process.argv.slice(2);
const top = Number(argv[argv.indexOf('--top') + 1]) || 30;

/** Per-chunk module attribution, collected during the build. */
const chunks = [];
const capture = {
  name: 'bundle-report',
  generateBundle(_options, bundle) {
    for (const [file, out] of Object.entries(bundle)) {
      if (out.type !== 'chunk') continue;
      const modules = Object.entries(out.modules ?? {})
        .map(([id, m]) => [id, m.renderedLength ?? 0])
        .sort((a, b) => b[1] - a[1]);
      chunks.push({ file, bytes: out.code.length, modules });
    }
  },
};

await build({
  logLevel: 'warn',
  plugins: [react(), tailwindcss(), capture],
});

const pkgOf = (id) => {
  const i = id.lastIndexOf('/node_modules/');
  if (i === -1) return id.startsWith('src/') || /\/(src|server)\//.test(id) ? '(app)' : '(virtual)';
  const rest = id.slice(i + '/node_modules/'.length);
  if (rest.startsWith('@')) return rest.split('/').slice(0, 2).join('/');
  if (rest.startsWith('.bun/')) {
    // .bun/<pkg>@<ver>/node_modules/<pkg>/... — take the real package name
    const m = rest.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
    return m ? m[1] : rest.split('/')[0];
  }
  return rest.split('/')[0];
};
const kb = (n) => `${(n / 1024).toFixed(1)} kB`;

for (const c of chunks) {
  console.log(`\n=== ${c.file}  ${kb(c.bytes)} total (${c.modules.length} modules) ===`);
  const byPkg = new Map();
  for (const [id, len] of c.modules) byPkg.set(pkgOf(id), (byPkg.get(pkgOf(id)) ?? 0) + len);
  console.log('-- by package');
  for (const [pkg, len] of [...byPkg].sort((a, b) => b[1] - a[1]).slice(0, top)) {
    console.log(`  ${String(Math.round((len / c.bytes) * 100)).padStart(3)}%  ${kb(len).padStart(10)}  ${pkg}`);
  }
  console.log('-- by module');
  for (const [id, len] of c.modules.slice(0, top)) {
    const short = id.replace(/^.*node_modules\/(\.bun\/[^/]+\/node_modules\/)?/, '');
    console.log(`  ${kb(len).padStart(10)}  ${short}`);
  }
}
