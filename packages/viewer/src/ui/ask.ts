/**
 * Ask the World — lightweight, spatial Q&A over the knowledge graph.
 * Deterministic intent rules first (location / dependency / flow / storage / architecture / isolation / documentation);
 * optional AI fallback through the engine (/api/ask) when configured. Every answer teleports + highlights + shows evidence.
 */
import { store, type Selection } from '../state';
import type { Building, Voyage } from '../types';
import { esc } from './inspector';
import { showDoc } from './overlays';

export interface AskActions {
  select(sel?: Selection): void;
  focusBuilding(id: string): void;
  focusRoad(id: string): void;
  enter(id: string, floor?: number): void;
  focusInterior(id: string): void;
  selectVoyage(id: string, field?: string): void;
  jumpToStep(i: number): void;
  highlightBuildings(ids: string[] | null): void;
}

interface Answer {
  html: string;
  chips?: { label: string; run: () => void }[];
  run?: () => void; // primary spatial action
}

const norm = (s: string) => s.toLowerCase().replace(/[`'"‘’“”?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s: string) => norm(s).split(' ').filter(Boolean);
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export class AskTheWorld {
  private el: HTMLElement;
  private input: HTMLInputElement;
  private answerEl: HTMLElement;
  private btn: HTMLButtonElement;
  constructor(private actions: AskActions) {
    this.btn = document.createElement('button');
    this.btn.className = 'ghost';
    this.btn.textContent = '🔮 ASK';
    this.btn.title = 'Ask the World (A)';
    document.querySelector('#topbar .controls')!.insertBefore(this.btn, document.getElementById('btn-connect'));
    this.el = document.createElement('div');
    this.el.id = 'ask';
    this.el.classList.add('hidden');
    this.el.innerHTML = `<div class="panel-title" style="margin:0 0 6px;display:flex;justify-content:space-between">ASK THE WORLD <a data-close style="cursor:pointer;color:var(--muted)">✕</a></div><input id="ask-input" type="text" placeholder="Where is paymentId created?  ·  What uses Risk Engine?  ·  What happens after POST /payments?" /><div class="answer muted">Try: <em>Where is Payment stored?</em> · <em>What connects Payment Service and Ledger Service?</em> · <em>Why is Old Refund Service isolated?</em> · <em>Where is the architecture document for Payment Service?</em></div>`;
    document.getElementById('viewport')!.appendChild(this.el);
    this.input = this.el.querySelector('#ask-input') as HTMLInputElement;
    this.answerEl = this.el.querySelector('.answer') as HTMLElement;
    this.btn.addEventListener('click', () => this.toggle());
    this.el.querySelector('[data-close]')!.addEventListener('click', () => this.el.classList.add('hidden'));
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.ask(this.input.value);
      if (e.key === 'Escape') this.el.classList.add('hidden');
    });
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'a' || e.key === 'A') this.toggle(true);
    });
  }
  toggle(open?: boolean) {
    const show = open ?? this.el.classList.contains('hidden');
    this.el.classList.toggle('hidden', !show);
    if (show) setTimeout(() => this.input.focus(), 0);
  }

  async ask(q: string) {
    if (!store.world || !q.trim()) return;
    document.dispatchEvent(new CustomEvent('voyage:ask'));
    this.answerEl.classList.remove('muted');
    this.answerEl.innerHTML = '<span class="muted">Thinking…</span>';
    let a = this.rules(q);
    if (!a) a = await this.askAI(q).catch(() => undefined);
    if (!a) a = this.fallback(q);
    this.answerEl.innerHTML = a.html + (a.chips?.length ? `<div class="chips">${a.chips.map((c, i) => `<button data-chip="${i}">${esc(c.label)}</button>`).join('')}</div>` : '');
    this.answerEl.querySelectorAll('[data-chip]').forEach((b) => b.addEventListener('click', () => a!.chips![Number((b as HTMLElement).dataset.chip)].run()));
    a.run?.();
  }

  // ------------------------------------------------------------ helpers
  private findBuilding(name: string): Building | undefined {
    const k = key(name);
    if (!k) return undefined;
    const bs = store.world!.buildings;
    return bs.find((b) => key(b.name) === k || key(b.rawName) === k) ?? bs.find((b) => key(b.name).includes(k) || k.includes(key(b.name)) && key(b.name).length > 3) ?? bs.find((b) => key(b.rawName).includes(k));
  }
  private findVoyageByEndpoint(text: string): Voyage | undefined {
    const t = norm(text);
    const vs = store.world!.voyages;
    return vs.find((v) => norm(v.origin.label) === t) ?? vs.find((v) => t.includes(norm(v.origin.label).replace(/^(get|post|put|patch|delete|any) /, ''))) ?? vs.find((v) => norm(v.name) === t) ?? vs.find((v) => t.includes(norm(v.name)));
  }
  private findFieldVoyages(field: string): { v: Voyage; f: Voyage['fields'][number] }[] {
    const k = key(field);
    const out: { v: Voyage; f: Voyage['fields'][number] }[] = [];
    for (const v of store.world!.voyages) for (const f of v.fields) if (key(f.name) === k) out.push({ v, f });
    return out.sort((a, b) => (b.f.events.some((e) => e.kind === 'created') ? 1 : 0) - (a.f.events.some((e) => e.kind === 'created') ? 1 : 0) || b.v.steps.length - a.v.steps.length);
  }
  private goto(sel: Selection) {
    const loc = store.locate(sel.kind, sel.id);
    if (sel.kind === 'building') { this.actions.select(sel); this.actions.focusBuilding(sel.id); return; }
    if (loc) { if (store.inside?.id !== loc.building.id) this.actions.enter(loc.building.id, loc.floor); this.actions.select({ ...sel, buildingId: loc.building.id }); this.actions.focusInterior(sel.id); }
  }
  private bLink(b: Building) { return `<b>${esc(b.name)}</b>`; }

  // ------------------------------------------------------------ rules
  private rules(q: string): Answer | undefined {
    const n = norm(q);
    let m: RegExpMatchArray | null;
    // Isolation
    if ((m = n.match(/why (?:is|does) (.+?) (?:isolated|lonely|an island|alone|not connected|disconnected)/)) || (m = n.match(/why (?:is|does) (.+?) (?:have no|has no) (?:routes|connections)/))) {
      const b = this.findBuilding(m[1]);
      if (b) {
        const roads = store.roadsOf(b.id);
        return { html: b.status === 'isolated' ? `${this.bLink(b)} is a <b>Lonely Island</b>: no route leads in or out — no HTTP call, message topic, database access, workspace import or compose dependency was detected in the code or configuration.${b.tags.includes('legacy') ? ' Its name also suggests legacy code.' : ''} It is likely dead code or a missing integration.` : `${this.bLink(b)} is <b>not</b> isolated — it has ${roads.length} route${roads.length === 1 ? '' : 's'}.`, run: () => this.goto({ kind: 'building', id: b.id }) };
      }
    }
    // Documentation
    if ((m = n.match(/where (?:is|are) (?:the )?(architecture|design|api|readme|runbook|requirement|prd|schema)?\s*(?:doc|docs|document|documents|documentation|blueprint|blueprints|spec|specification)s? (?:for|of|about) (.+)/))) {
      const b = this.findBuilding(m[2]);
      if (b) {
        const type = m[1];
        const docs = b.blueprints.filter((d) => !type || d.type.startsWith(type === 'prd' ? 'requirement' : type) || d.title.toLowerCase().includes(type));
        const list = docs.length ? docs : b.blueprints;
        return {
          html: list.length ? `${this.bLink(b)} has ${list.length} blueprint${list.length === 1 ? '' : 's'}${type ? ` matching “${esc(type)}”` : ''}: ${list.map((d) => `<em>${esc(d.title)}</em>`).join(', ')}. Opening the first one.` : `${this.bLink(b)} has no blueprints yet — add a README, docs/, OpenAPI file or link documents in <code>voyage.yml</code>.`,
          chips: list.map((d) => ({ label: `📐 ${d.title}`, run: () => (d.url ? window.open(d.url, '_blank') : showDoc(d.path!)) })),
          run: () => { this.goto({ kind: 'building', id: b.id }); if (list[0]) list[0].url ? window.open(list[0].url, '_blank') : showDoc(list[0].path!); },
        };
      }
    }
    // Field lineage: where is X created / changed / stored ; where does X come from
    if ((m = n.match(/where (?:is|does|was) (?:the )?(?:field )?(\S+) (created|generated|born|changed|modified|updated|stored|saved|persisted|written|used|read)/)) || (m = n.match(/where does (?:the )?(\S+) come from/))) {
      const field = m[1];
      const what = m[2] ?? 'created';
      const hits = this.findFieldVoyages(field);
      if (hits.length) {
        const kind = /stor|sav|persist|writ/.test(what) ? 'stored' : /chang|modif|updat/.test(what) ? 'changed' : /use|read/.test(what) ? 'read' : 'created';
        const hit = hits.find((h) => h.f.events.some((e) => e.kind === kind)) ?? hits[0];
        const ev = hit.f.events.find((e) => e.kind === kind) ?? hit.f.events[0];
        const step = hit.v.steps[ev.step];
        const path = hit.f.buildingIds.map((id) => store.building(id)?.name).filter(Boolean).join(' → ');
        const verb = kind === 'created' ? 'is created' : kind === 'stored' ? 'is stored' : kind === 'changed' ? 'is changed' : 'is used';
        const html = kind === 'created' && !hit.f.events.some((e) => e.kind === 'created') ? `<code>${esc(hit.f.name)}</code> arrives with the request in voyage <b>${esc(hit.v.name)}</b> (${esc(hit.v.origin.label)}) — it is not generated inside the system. It travels ${esc(path)}.` : `<code>${esc(hit.f.name)}</code> ${verb} in <b>${esc(step.title)}</b> · <span class="mono">${esc(step.operation)}</span>${ev.detail ? ` (${esc(ev.detail)})` : ''} — voyage <b>${esc(hit.v.name)}</b>. It travels ${esc(path)}. <span class="muted">Example data.</span>`;
        return { html, run: () => { this.actions.selectVoyage(hit.v.id, hit.f.name); setTimeout(() => this.actions.jumpToStep(ev.step), 400); }, chips: hits.slice(0, 4).map((h) => ({ label: `${h.v.icon} ${h.v.name}`, run: () => this.actions.selectVoyage(h.v.id, h.f.name) })) };
      }
    }
    // Storage: where is X stored (object / table)
    if ((m = n.match(/where (?:is|are|does) (?:the )?(.+?) (?:stored|saved|persisted|kept|written)/))) {
      const name = m[1];
      const k = key(name);
      const g = store.graph!;
      const tables = g.nodes.filter((x) => x.kind === 'table' && (key(x.name) === k || key(x.name) === k + 's' || key(x.name).includes(k)));
      const cols = g.nodes.filter((x) => x.kind === 'column' && key(x.name) === k);
      const t = tables[0];
      const targets = t ? [t] : cols.map((c) => g.nodes.find((x) => x.id === g.edges.find((e) => e.kind === 'HAS_COLUMN' && e.to === c.id)?.from)!).filter(Boolean);
      if (targets.length) {
        const tt = targets[0];
        const dbId = g.edges.find((e) => e.kind === 'HAS_TABLE' && e.to === tt.id)?.from;
        const db = dbId ? store.buildingByNode(dbId) : undefined;
        const writers = g.edges.filter((e) => e.kind === 'READS_WRITES' && e.to === tt.id).map((e) => store.buildingByNode(e.from)?.name).filter(Boolean);
        return { html: `<b>${esc(name)}</b> is stored in table <code>${esc(tt.name)}</code>${db ? ` inside ${this.bLink(db)}` : ''}${cols.length ? ` (column <code>${esc(cols[0].name)}</code>)` : ''}${writers.length ? `; written by ${writers.map((w) => `<b>${esc(w!)}</b>`).join(', ')}` : ''}.`, run: () => this.goto({ kind: 'hall', id: `hall:${tt.id}` }) };
      }
      const b = this.findBuilding(name);
      if (b) {
        const dbs = store.roadsOf(b.id).filter((r) => r.type === 'pipe').map((r) => store.building(r.to === b.id ? r.from : r.to)!);
        if (dbs.length) return { html: `${this.bLink(b)} stores data in ${dbs.map((d) => this.bLink(d)).join(', ')}.`, run: () => this.goto({ kind: 'building', id: dbs[0].id }) };
      }
    }
    // Flow: what happens after X / follow X / how does X work
    if ((m = n.match(/(?:what happens (?:after|when|on)|follow|trace|how does .* (?:work|flow)|show me the flow (?:of|for)|what does) (.+?)(?: work| do| flow)?$/))) {
      const v = this.findVoyageByEndpoint(m[1]);
      if (v) return { html: `After <b>${esc(v.origin.label)}</b> the ${esc(v.name)} voyage passes ${v.stats.stops} stops across ${v.stats.services} buildings and ends at <b>${esc(v.destination)}</b>: ${v.steps.filter((s, i, arr) => i === 0 || s.buildingId !== arr[i - 1].buildingId).map((s) => esc(s.title)).join(' → ')}. Starting the voyage.`, run: () => { this.actions.selectVoyage(v.id); setTimeout(() => this.actions.jumpToStep(0), 500); } };
    }
    // Architecture: what connects A and B
    if ((m = n.match(/(?:what|how|which route) (?:connects|links|joins|is between|does .* connect to)? ?(.+?) (?:and|to|with) (.+)/))) {
      const a = this.findBuilding(m[1].replace(/^(does|do)\s+/, ''));
      const b = this.findBuilding(m[2]);
      if (a && b && a !== b) {
        const roads = store.world!.roads.filter((r) => (r.from === a.id && r.to === b.id) || (r.from === b.id && r.to === a.id));
        if (roads.length) return { html: `${this.bLink(a)} and ${this.bLink(b)} are connected by ${roads.length} route${roads.length === 1 ? '' : 's'}: ${roads.map((r) => `<em>${esc(r.label)}</em> (${r.protocol})`).join(', ')}.`, run: () => { this.actions.select({ kind: 'road', id: roads[0].id }); this.actions.focusRoad(roads[0].id); }, chips: roads.map((r) => ({ label: r.label, run: () => { this.actions.select({ kind: 'road', id: r.id }); this.actions.focusRoad(r.id); } })) };
        // indirect: shared voyage
        const v = store.world!.voyages.find((v) => v.buildingIds.includes(a.id) && v.buildingIds.includes(b.id));
        if (v) return { html: `No direct route between ${this.bLink(a)} and ${this.bLink(b)}, but voyage <b>${esc(v.name)}</b> passes through both: ${v.buildingIds.map((id) => esc(store.building(id)?.name ?? '')).join(' → ')}.`, run: () => this.actions.selectVoyage(v.id) };
        return { html: `${this.bLink(a)} and ${this.bLink(b)} have no detected connection.`, run: () => this.actions.highlightBuildings([a.id, b.id]) };
      }
    }
    // Dependency: what uses / calls / depends on X ; who calls X
    if ((m = n.match(/(?:what|who|which \w+) (?:uses|calls|depends on|talks to|consumes|reads|writes to|needs) (.+)/))) {
      const name = m[1];
      const b = this.findBuilding(name);
      if (b) {
        const inRoads = store.world!.roads.filter((r) => r.to === b.id);
        const outRoads = store.world!.roads.filter((r) => r.from === b.id);
        const users = [...new Set(inRoads.map((r) => store.building(r.from)!))];
        return { html: users.length ? `${users.map((u) => this.bLink(u)).join(', ')} use${users.length === 1 ? 's' : ''} ${this.bLink(b)} (${inRoads.map((r) => esc(r.label)).join(' · ')}). ${this.bLink(b)} itself depends on ${outRoads.length} building${outRoads.length === 1 ? '' : 's'}.` : `Nothing uses ${this.bLink(b)}${outRoads.length ? `; it depends on ${outRoads.map((r) => esc(store.building(r.to)!.name)).join(', ')}` : ' — it is a lonely island'}.`, run: () => this.goto({ kind: 'building', id: b.id }), chips: users.slice(0, 5).map((u) => ({ label: u.name, run: () => this.goto({ kind: 'building', id: u.id }) })) };
      }
      // function / class level
      const g = store.graph!;
      const k = key(name.replace(/\(\)$/, ''));
      const fn = g.nodes.find((x) => (x.kind === 'function' || x.kind === 'class') && key(x.name) === k);
      if (fn) {
        const callers = g.edges.filter((e) => e.kind === 'CALLS' && e.to === fn.id).map((e) => g.nodes.find((x) => x.id === e.from)!).filter(Boolean);
        const id = fn.kind === 'function' ? `m:${fn.id}` : `r:${fn.id}`;
        return { html: callers.length ? `<code>${esc(fn.displayName)}</code> is called by ${callers.map((c) => `<code>${esc(c.displayName)}</code>`).join(', ')}.` : `No caller of <code>${esc(fn.displayName)}</code> was detected inside its building.`, run: () => this.goto({ kind: fn.kind === 'function' ? 'machine' : 'room', id }), chips: callers.slice(0, 5).map((c) => ({ label: c.displayName, run: () => this.goto({ kind: 'machine', id: `m:${c.id}` }) })) };
      }
    }
    // Location: where is X (building / class / function / table / object / endpoint)
    if ((m = n.match(/^(?:where(?: is| are|'s)?|find|show|locate|go to|teleport to|take me to) (?:the )?(.+)$/))) {
      const name = m[1].replace(/\(\)$/, '');
      const b = this.findBuilding(name);
      if (b) {
        const d = store.district(b.districtId);
        return { html: `${this.bLink(b)} is a ${esc(b.kind)} in the <b>${esc(d?.name ?? '?')}</b> district${b.path ? ` (<code>${esc(b.path)}</code>)` : ''}. Flying there.`, run: () => this.goto({ kind: 'building', id: b.id }) };
      }
      const g = store.graph!;
      const k = key(name);
      const node = g.nodes.find((x) => ['function', 'class', 'table', 'object', 'endpoint', 'topic', 'column'].includes(x.kind) && key(x.name) === k) ?? g.nodes.find((x) => ['function', 'class', 'table', 'object', 'endpoint'].includes(x.kind) && key(x.displayName).includes(k));
      if (node) {
        const kindMap: Record<string, Selection['kind']> = { function: 'machine', class: 'room', table: 'hall', object: 'object', endpoint: 'door', topic: 'topic', column: 'column' };
        const idMap: Record<string, string> = { function: `m:${node.id}`, class: `r:${node.id}`, table: `hall:${node.id}`, object: `obj:${node.id}`, endpoint: `door:${node.id}`, topic: `topic:${node.id}`, column: node.id };
        const sel: Selection = { kind: kindMap[node.kind], id: idMap[node.id ? node.kind : node.kind] };
        const owner = store.world!.buildings.find((bb) => bb.doors.some((d) => d.nodeId === node.id)) ?? store.locate(sel.kind, sel.id)?.building;
        return { html: `<code>${esc(node.displayName)}</code> is a ${esc(node.kind)}${owner ? ` inside ${this.bLink(owner)}` : ''}${node.source ? ` — <span class="mono">${esc(node.source.file)}${node.source.line ? ':' + node.source.line : ''}</span>` : ''}. Teleporting.`, run: () => (sel.kind === 'door' && owner ? (this.actions.select({ kind: 'door', id: sel.id, buildingId: owner.id }), this.actions.focusBuilding(owner.id)) : this.goto(sel)) };
      }
    }
    return undefined;
  }

  private fallback(q: string): Answer {
    const ts = tokens(q).filter((t) => t.length > 2 && !/^(the|what|where|which|who|does|do|is|are|how|for|and|from|with|about|show|me|find|to|of|in|on|a|an)$/.test(t));
    const bs = store.world!.buildings.filter((b) => ts.some((t) => key(b.name).includes(key(t))));
    const vs = store.world!.voyages.filter((v) => ts.some((t) => key(v.name).includes(key(t))));
    if (!bs.length && !vs.length) return { html: `I couldn't map that to the world. Try one of: <em>Where is X created?</em> · <em>What uses X?</em> · <em>What happens after POST /x?</em> · <em>Where is X stored?</em> · <em>What connects A and B?</em> · <em>Why is X isolated?</em> · <em>Where is the architecture document for X?</em>` };
    return { html: `Closest matches — ${bs.map((b) => this.bLink(b)).join(', ')}${vs.length ? ` · voyages: ${vs.map((v) => `<b>${esc(v.name)}</b>`).join(', ')}` : ''}.`, chips: [...bs.slice(0, 4).map((b) => ({ label: `🏢 ${b.name}`, run: () => this.goto({ kind: 'building', id: b.id }) })), ...vs.slice(0, 3).map((v) => ({ label: `${v.icon} ${v.name}`, run: () => this.actions.selectVoyage(v.id) }))], run: bs[0] ? () => this.actions.highlightBuildings(bs.map((b) => b.id)) : undefined };
  }

  private async askAI(q: string): Promise<Answer | undefined> {
    const r = await fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: q }) });
    if (!r.ok) return undefined;
    const data = (await r.json()) as { answer?: string; targets?: { kind: string; id: string }[]; error?: string };
    if (!data.answer) return undefined;
    const chips = (data.targets ?? []).map((t) => {
      const b = t.kind === 'building' ? store.building(t.id) ?? store.buildingByNode(t.id) : undefined;
      const v = t.kind === 'voyage' ? store.voyageById(t.id) : undefined;
      return b ? { label: `🏢 ${b.name}`, run: () => this.goto({ kind: 'building', id: b.id }) } : v ? { label: `${v.icon} ${v.name}`, run: () => this.actions.selectVoyage(v.id) } : undefined;
    }).filter((c): c is { label: string; run: () => void } => !!c);
    return { html: `<span class="conf-badge inferred">○ AI</span> ${esc(data.answer)}`, chips, run: chips[0]?.run };
  }
}
