import { store, type Selection } from '../state';
import { esc } from './inspector';
import type { InspectorActions } from './inspector';

interface Entry {
  kind: Selection['kind'];
  id: string;
  buildingId?: string;
  name: string;
  ctx: string;
  text: string; // lowercased haystack
}

export class Search {
  private input = document.getElementById('search') as HTMLInputElement;
  private results = document.getElementById('search-results')!;
  private index: Entry[] = [];
  private active = -1;
  private current: Entry[] = [];

  constructor(private actions: InspectorActions) {
    store.on('world', () => this.build());
    this.input.addEventListener('input', () => this.query());
    this.input.addEventListener('focus', () => this.query());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { this.active = Math.min(this.current.length - 1, this.active + 1); this.paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { this.active = Math.max(0, this.active - 1); this.paint(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (this.current[this.active]) this.go(this.current[this.active]); else if (this.current[0]) this.go(this.current[0]); }
      else if (e.key === 'Escape') { this.hide(); this.input.blur(); }
    });
    document.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('.search-wrap')) this.hide();
    });
    window.addEventListener('keydown', (e) => {
      if ((e.key === '/' || (e.key === 'k' && (e.metaKey || e.ctrlKey))) && document.activeElement !== this.input) {
        e.preventDefault();
        this.input.focus();
        this.input.select();
      }
    });
  }

  private build() {
    const w = store.world;
    this.index = [];
    if (!w) return;
    const add = (e: Omit<Entry, 'text'>) => this.index.push({ ...e, text: `${e.name} ${e.ctx}`.toLowerCase() });
    for (const d of w.districts) add({ kind: 'district', id: d.id, name: d.name, ctx: 'district' });
    for (const v of w.voyages) add({ kind: 'voyage', id: v.id, name: v.name, ctx: `voyage ${v.origin.label} ${v.destination}` });
    const seenFields = new Set<string>();
    for (const v of w.voyages) for (const f of v.fields) if (!seenFields.has(f.name)) { seenFields.add(f.name); add({ kind: 'field', id: `${v.id}|${f.name}`, name: f.name, ctx: `field · cargo attribute · ${v.name}` }); }
    for (const b of w.buildings) {
      add({ kind: 'building', id: b.id, name: b.name, ctx: `${b.kind} ${b.rawName} ${b.domain ?? ''} ${b.path ?? ''}` });
      for (const d of b.doors) add({ kind: 'door', id: d.id, buildingId: b.id, name: `${d.method} ${d.path}`, ctx: `endpoint ${b.name}` });
      for (const h of b.halls) {
        add({ kind: 'hall', id: h.id, buildingId: b.id, name: h.name, ctx: `table ${b.name}` });
        for (const c of h.columns) add({ kind: 'column', id: c.id, buildingId: b.id, name: c.name, ctx: `column ${h.name} ${b.name}` });
      }
      for (const t of b.topics) add({ kind: 'topic', id: t.id, buildingId: b.id, name: t.name, ctx: `topic ${b.name}` });
      for (const o of b.objects) add({ kind: 'object', id: o.id, buildingId: b.id, name: o.name, ctx: `object ${b.name} ${o.fields.slice(0, 20).join(' ')}` });
      for (const bp of b.blueprints) add({ kind: 'blueprint', id: `cabinet:${b.id}`, buildingId: b.id, name: bp.title, ctx: `document ${bp.type} ${b.name} ${bp.path ?? ''}` });
      if (b.controlRoom) for (const e of b.controlRoom.entries.slice(0, 200)) add({ kind: 'controlroom', id: `controlroom:${b.id}`, buildingId: b.id, name: e.key, ctx: `config ${b.name}` });
      b.floors.forEach((f, i) => {
        add({ kind: 'floor', id: f.id, buildingId: b.id, name: f.name, ctx: `module floor ${i + 1} ${b.name} ${f.path ?? ''}` });
        for (const r of f.rooms) {
          add({ kind: 'room', id: r.id, buildingId: b.id, name: r.name, ctx: `${r.roomType} ${b.name} ${r.file ?? ''}` });
          for (const m of r.machines) add({ kind: 'machine', id: m.id, buildingId: b.id, name: m.name, ctx: `function ${r.name} ${b.name} ${m.file ?? ''}` });
        }
      });
    }
  }

  private query() {
    const q = this.input.value.trim().toLowerCase();
    if (!q) { this.hide(); return; }
    const terms = q.split(/\s+/);
    const scored = this.index
      .map((e) => {
        let score = 0;
        const name = e.name.toLowerCase();
        for (const t of terms) {
          if (name === t) score += 100;
          else if (name.startsWith(t)) score += 40;
          else if (name.includes(t)) score += 20;
          else if (e.text.includes(t)) score += 5;
          else return null;
        }
        // prefer higher-level entities on ties
        score += ({ voyage: 7, district: 6, building: 5, door: 4, hall: 4, topic: 4, floor: 3, room: 2, object: 2, machine: 1, column: 1, blueprint: 2, controlroom: 1, field: 2 } as Record<string, number>)[e.kind] ?? 0;
        return { e, score };
      })
      .filter((x): x is { e: Entry; score: number } => !!x)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40)
      .map((x) => x.e);
    this.current = scored;
    this.active = scored.length ? 0 : -1;
    this.paint();
  }
  private paint() {
    if (!this.current.length) { this.results.innerHTML = '<div class="sr-item"><span class="muted">No matches</span></div>'; this.results.classList.remove('hidden'); return; }
    this.results.innerHTML = `<div class="sr-item static" style="cursor:default"><span class="sr-kind">TELEPORT</span><span class="sr-ctx">↵ to fly there · ↑↓ to choose</span></div>` + this.current.map((e, i) => `<div class="sr-item ${i === this.active ? 'active' : ''}" data-i="${i}"><span class="sr-kind">${e.kind}</span><span class="sr-name">${esc(e.name)}</span><span class="sr-ctx">${esc(e.ctx.split(' ').slice(0, 4).join(' '))}</span></div>`).join('');
    this.results.classList.remove('hidden');
    this.results.querySelectorAll('.sr-item[data-i]').forEach((el) => el.addEventListener('click', () => this.go(this.current[Number((el as HTMLElement).dataset.i)])));
  }
  private hide() {
    this.results.classList.add('hidden');
  }
  onVoyage?: (id: string, field?: string) => void;
  private go(e: Entry) {
    document.dispatchEvent(new CustomEvent('voyage:teleport'));
    this.hide();
    this.input.blur();
    if (e.kind === 'voyage') { this.onVoyage?.(e.id); return; }
    if (e.kind === 'field') { const [vid, fname] = e.id.split('|'); this.onVoyage?.(vid, fname); return; }
    if (e.kind === 'district') { this.actions.exit(); this.actions.select({ kind: 'district', id: e.id }); this.actions.focusDistrict(e.id); return; }
    if (e.kind === 'building') { this.actions.exit(); this.actions.select({ kind: 'building', id: e.id }); this.actions.focusBuilding(e.id); return; }
    if (e.kind === 'door') { this.actions.exit(); this.actions.select({ kind: 'door', id: e.id, buildingId: e.buildingId }); this.actions.focusBuilding(e.buildingId!); return; }
    const loc = store.locate(e.kind, e.id);
    if (loc) {
      if (store.inside?.id !== loc.building.id) this.actions.enter(loc.building.id, loc.floor);
      this.actions.select({ kind: e.kind, id: e.id, buildingId: loc.building.id });
      this.actions.focusInterior(e.id);
    }
  }
}
