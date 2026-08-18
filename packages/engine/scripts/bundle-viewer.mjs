// Copies the built viewer (packages/viewer/dist) into packages/engine/dist/viewer so that the
// published npm package (and `npx code.voyage serve`) is self-contained: engine + 3D viewer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../../viewer/dist');
const dst = path.resolve(here, '../dist/viewer');

if (!fs.existsSync(path.join(src, 'index.html'))) {
  console.warn(`[engine] viewer not built (${src}) — run \`pnpm --filter @code-voyage/viewer build\` first; skipping viewer bundle`);
  process.exit(0);
}
fs.rmSync(dst, { recursive: true, force: true });
fs.cpSync(src, dst, { recursive: true });
console.log(`[engine] bundled viewer -> ${path.relative(process.cwd(), dst)}`);
