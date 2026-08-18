// Bundles the engine into a self-contained directory for embedding (VS Code extension, desktop app):
//
//   <out>/cli.mjs      single-file ESM bundle of the CLI (deps included: typescript, yaml, @anthropic-ai/sdk)
//   <out>/engine.mjs   single-file ESM bundle of the library (startServer, analyzeRepository, mapWorld ...)
//   <out>/viewer/      built 3D viewer (served by the engine; found automatically as a sibling of the bundle)
//
// Usage: node scripts/bundle-standalone.mjs <outDir> [cli|engine|all]   (default: all)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const engineRoot = path.resolve(here, '..');
const out = path.resolve(process.argv[2] ?? path.join(engineRoot, 'dist-standalone'));
const which = process.argv[3] ?? 'all';
const require = createRequire(import.meta.url);

let esbuild;
try {
  esbuild = require('esbuild');
} catch {
  // esbuild is a devDependency of the consumer package; resolve from cwd
  esbuild = createRequire(path.join(process.cwd(), 'package.json'))('esbuild');
}

const pkg = JSON.parse(fs.readFileSync(path.join(engineRoot, 'package.json'), 'utf8'));
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  logLevel: 'warning',
  define: { 'process.env.VOYAGE_VERSION': JSON.stringify(pkg.version) },
  // CJS deps (typescript) call require() at runtime; give them a real one inside the ESM bundle
  banner: {
    js: [
      "import { createRequire as __cvCreateRequire } from 'node:module';",
      "import { fileURLToPath as __cvFileURLToPath } from 'node:url';",
      "import { dirname as __cvDirname } from 'node:path';",
      'const require = __cvCreateRequire(import.meta.url);',
      'const __filename = __cvFileURLToPath(import.meta.url);',
      'const __dirname = __cvDirname(__filename);',
    ].join(' '),
  },
};

if (which !== 'engine') await esbuild.build({ ...common, entryPoints: [path.join(engineRoot, 'src/cli.ts')], outfile: path.join(out, 'cli.mjs') });
if (which !== 'cli') await esbuild.build({ ...common, entryPoints: [path.join(engineRoot, 'src/index.ts')], outfile: path.join(out, 'engine.mjs') });

const viewerSrc = path.resolve(engineRoot, '../viewer/dist');
if (fs.existsSync(path.join(viewerSrc, 'index.html'))) {
  fs.cpSync(viewerSrc, path.join(out, 'viewer'), { recursive: true });
} else {
  console.warn(`[engine] viewer not built (${viewerSrc}) — bundle has no viewer`);
}
const size = (f) => (fs.existsSync(path.join(out, f)) ? `${f} ${(fs.statSync(path.join(out, f)).size / 1024 / 1024).toFixed(1)} MB` : null);
console.log(`[engine] standalone bundle -> ${path.relative(process.cwd(), out)}  (${[size('cli.mjs'), size('engine.mjs')].filter(Boolean).join(', ')})`);
