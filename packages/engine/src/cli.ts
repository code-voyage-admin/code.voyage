#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { analyzeRepository } from './analyzers/analyze.js';
import { mapWorld } from './world/mapper.js';
import { startServer } from './server/index.js';

const HELP = `
Code.Voyage — your software is a world. Go explore it.

Usage:
  voyage analyze <repo> [-o <dir>] [--ai] [--name <name>]   Analyze a repository, write graph.json + world.json
  voyage serve [repo] [--port 4173] [--ai] [--open]         Start the local server (+ analyze repo if given)
  voyage summary <repo>                                    Print a text summary of the world (no 3D)
  voyage bench <suite-dir> [--case B01] [--json] [-v]      Run a benchmark suite (ground truth vs. detected voyages)

Options:
  -o, --out <dir>   Output directory (default: <repo>/.voyage)
  --ai              Refine domains/names with Claude (needs ANTHROPIC_API_KEY or \`ant auth login\`)
  --port <n>        Server port (default 4173)
  --open            Open the browser
`;

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o' || a === '--out') args.out = argv[++i];
    else if (a === '--port') args.port = argv[++i];
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--case') args.case = argv[++i];
    else if (a === '-v') args.verbose = true;
    else if (a.startsWith('--')) args[a.slice(2)] = true;
    else positional.push(a);
  }
  return { args, positional };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { args, positional } = parseArgs(rest);
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    console.log(HELP);
    return;
  }
  if (cmd === 'analyze' || cmd === 'summary') {
    const repo = positional[0];
    if (!repo) {
      console.error('repository path required');
      process.exit(1);
    }
    const root = path.resolve(repo);
    const t0 = Date.now();
    const graph = await analyzeRepository(root, { ai: !!args.ai, name: args.name as string | undefined, progress: (m) => console.error('· ' + m) });
    const world = mapWorld(graph);
    if (cmd === 'analyze') {
      const out = path.resolve((args.out as string) ?? path.join(root, '.voyage'));
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'graph.json'), JSON.stringify(graph, null, 2));
      fs.writeFileSync(path.join(out, 'world.json'), JSON.stringify(world, null, 2));
      console.error(`\nwrote ${path.join(out, 'graph.json')} and world.json in ${Date.now() - t0}ms`);
    }
    printSummary(world, graph);
    return;
  }
  if (cmd === 'bench') {
    const dir = positional[0];
    if (!dir) {
      console.error('benchmark suite directory required (e.g. benchmarks/petclinic)');
      process.exit(1);
    }
    const { runSuite, renderReport } = await import('./bench/runner.js');
    const result = await runSuite(dir, { only: args.case as string | undefined, progress: (m) => console.error('· ' + m) });
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else console.log(renderReport(result, !!args.verbose));
    process.exit(result.pass ? 0 : 2);
  }
  if (cmd === 'serve') {
    await startServer({ root: positional[0], port: args.port ? Number(args.port) : undefined, ai: !!args.ai, open: !!args.open });
    return;
  }
  console.error(`unknown command: ${cmd}`);
  console.log(HELP);
  process.exit(1);
}

function printSummary(world: ReturnType<typeof mapWorld>, graph: Awaited<ReturnType<typeof analyzeRepository>>) {
  const b = (id: string) => world.buildings.find((x) => x.id === id)!;
  console.log(`\n🌍  ${world.name.toUpperCase()} WORLD`);
  console.log(`   ${world.stats.districts} districts · ${world.stats.buildings} buildings · ${world.stats.roads} routes · ${world.stats.isolated} lonely island(s) · ${world.stats.externals} outside world\n`);
  for (const d of world.districts) {
    console.log(`🏙  ${d.name}`);
    for (const id of d.buildingIds) {
      const x = b(id);
      const icon = { backend: '🏢', engine: '🏭', worker: '🏭', frontend: '🏪', gateway: '🏛', library: '🏠', database: '🛢', broker: '🚉', external: '🌐' }[x.kind];
      const status = x.status === 'isolated' ? '  🏝 LONELY ISLAND' : x.status === 'deprecated' ? '  🏚 deprecated' : '';
      console.log(`   ${icon} ${x.name.padEnd(28)} ${x.kind.padEnd(9)} ${String(x.summary.endpoints).padStart(3)} endpoints ${String(x.summary.dependencies).padStart(3)} deps ${String(x.summary.tables).padStart(3)} tables ${String(x.summary.documents).padStart(3)} docs${status}`);
    }
  }
  console.log('\n🛣  Routes');
  const icons: Record<string, string> = { road: '🛣', express: '🛤', energy: '⚡', railway: '🚂', logistics: '🚚', pipe: '🔵', cargo: '🚛', corridor: '🚶', bridge: '🌉' };
  for (const r of world.roads) {
    console.log(`   ${icons[r.type]}  ${b(r.from).name} → ${b(r.to).name}  [${r.label}]  (${(r.meta.calls as any[]).length} link${(r.meta.calls as any[]).length > 1 ? 's' : ''}, ${Math.round(r.confidence * 100)}%)`);
  }
  if (world.voyages.length) {
    console.log('\n⛵  Voyages');
    for (const v of world.voyages.filter((v) => v.suggested)) console.log(`   ${v.icon} ${v.name.padEnd(34)} ${String(v.stats.stops).padStart(2)} stops · ${v.stats.services} buildings · ${v.stats.dbWrites} writes · ${v.confidenceLabel} ${Math.round(v.confidence * 100)}%`);
    if (world.voyages.length > world.voyages.filter((v) => v.suggested).length) console.log(`   … +${world.voyages.length - world.voyages.filter((v) => v.suggested).length} more`);
  }
  if (graph.warnings.length) console.log(`\n⚠  ${graph.warnings.length} note(s): ${graph.warnings.slice(0, 5).join(' | ')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
