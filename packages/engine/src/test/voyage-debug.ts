import { analyzeRepository } from '../analyzers/analyze.js';
import { mapWorld } from '../world/mapper.js';
const g = await analyzeRepository(process.argv[2] ?? '../../examples/sample-world');
const w = mapWorld(g);
console.log(`${w.voyages.length} voyages\n`);
for (const v of w.voyages) {
  console.log(`${v.suggested ? '★' : ' '} ${v.icon} ${v.name}  [${v.confidenceLabel} ${Math.round(v.confidence*100)}%]  ${v.stats.stops} stops · ${v.stats.routes} routes · ${v.stats.services} services · ${v.stats.dbWrites} writes · fields ${v.fields.length}`);
  if (process.argv[3] && v.name === process.argv[3]) {
    for (const s of v.steps) console.log(`   ${s.index}${s.parent!==null?'←'+s.parent:''} [${s.kind}] ${s.title} :: ${s.operation}  via ${s.transport?.label ?? '-'}  in=${s.input ?? ''} out=${s.output ?? ''} +${s.fieldsCreated} ~${s.fieldsChanged} r=${s.fieldsRead} W=${JSON.stringify(s.writes)} conf=${s.confidence}`);
    for (const f of v.fields) console.log(`   · ${f.name} = ${f.exampleValue} (${f.origin}) ${f.events.map(e=>e.kind+'@'+e.step+(e.detail?'('+e.detail+')':'')).join(' ')}`);
  }
}
