import { store, type Selection } from '../state';
import { esc } from './inspector';
import type { InspectorActions } from './inspector';

const KIND_ICON: Record<string, string> = { backend: '🏢', engine: '🏭', worker: '🏭', frontend: '🏪', gateway: '🏛', library: '🏠', database: '🛢', broker: '🚉', external: '🌐' };

export class Navigator {
  private el = document.getElementById('nav-tree')!;
  private collapsed = new Set<string>();
  showAllVoyages = false;
  onVoyage?: (id: string) => void;
  constructor(private actions: InspectorActions) {
    store.on('world', () => this.render());
    store.on('selection', () => this.syncSelection());
    store.on('inside', () => this.render());
    store.on('voyage', () => this.render());
    this.el.addEventListener('click', (e) => this.onClick(e));
  }

  private onClick(e: MouseEvent) {
    const caret = (e.target as HTMLElement).closest('.caret') as HTMLElement | null;
    if (caret) {
      const li = caret.closest('li')!;
      const key = li.dataset.key!;
      if (this.collapsed.has(key)) this.collapsed.delete(key);
      else this.collapsed.add(key);
      li.classList.toggle('collapsed');
      e.stopPropagation();
      return;
    }
    const row = (e.target as HTMLElement).closest('.row') as HTMLElement | null;
    if (!row) return;
    const kind = row.dataset.kind as Selection['kind'] | 'overview' | 'floorgo';
    const id = row.dataset.id!;
    if ((kind as string) === 'voyages-toggle') {
      this.showAllVoyages = !this.showAllVoyages;
      this.render();
      return;
    }
    if ((kind as string) === 'voyage') {
      this.onVoyage?.(id);
      return;
    }
    if (kind === 'overview') {
      this.actions.select(undefined as any);
      this.actions.exit();
      return;
    }
    if (kind === 'district') {
      this.actions.select({ kind, id });
      this.actions.focusDistrict(id);
    } else if (kind === 'building') {
      if (store.inside && store.inside.id !== id) this.actions.exit();
      this.actions.select({ kind, id });
      this.actions.focusBuilding(id);
    } else if (kind === 'floorgo') {
      this.actions.enter(row.dataset.bid!, Number(row.dataset.floor));
      this.actions.select({ kind: 'floor', id, buildingId: row.dataset.bid });
    } else {
      const bid = row.dataset.bid;
      const loc = store.locate(kind as Selection['kind'], id);
      if (loc && store.inside?.id !== loc.building.id) this.actions.enter(loc.building.id, loc.floor);
      this.actions.select({ kind: kind as Selection['kind'], id, buildingId: bid ?? loc?.building.id });
      this.actions.focusInterior(id);
    }
  }

  private syncSelection() {
    this.el.querySelectorAll('.row.selected').forEach((r) => r.classList.remove('selected'));
    const sel = store.selection;
    if (!sel) return;
    const row = this.el.querySelector(`.row[data-kind="${sel.kind}"][data-id="${CSS.escape(sel.id)}"]`) ?? this.el.querySelector(`.row[data-kind="floorgo"][data-id="${CSS.escape(sel.id)}"]`);
    if (row) {
      row.classList.add('selected');
      let li = row.closest('li')?.parentElement?.closest('li');
      while (li) {
        li.classList.remove('collapsed');
        li = li.parentElement?.closest('li') ?? null;
      }
      (row as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  }

  render() {
    const w = store.world;
    if (!w) {
      this.el.innerHTML = '<div class="muted">No world loaded.</div>';
      return;
    }
    const inside = store.inside;
    let html = `<div class="tree"><ul><li><div class="row" data-kind="overview" data-id="world"><span class="ico">🌍</span><span class="name">${esc(w.name)} World</span><span class="count">${w.stats.buildings}</span></div></li>`;
    if (inside) {
      html += `<li><div class="row" data-kind="building" data-id="${inside.id}"><span class="ico">${KIND_ICON[inside.kind]}</span><span class="name"><b>${esc(inside.name)}</b></span><span class="count">inside</span></div><ul>`;
      if (inside.floors.length) {
        inside.floors.forEach((f, i) => {
          const key = `f:${f.id}`;
          const col = this.collapsed.has(key) || (i !== store.interiorFloor && inside.floors.length > 3) ? 'collapsed' : '';
          html += `<li data-key="${key}" class="${col}"><div class="row" data-kind="floorgo" data-id="${f.id}" data-bid="${inside.id}" data-floor="${i}"><span class="caret">${col ? '▸' : '▾'}</span><span class="ico">🏬</span><span class="name">F${i + 1} ${esc(f.name)}</span><span class="count">${f.rooms.length}</span></div><ul>`;
          for (const r of f.rooms) {
            const rk = `r:${r.id}`;
            const rc = this.collapsed.has(rk) || r.machines.length > 8 ? 'collapsed' : '';
            html += `<li data-key="${rk}" class="${rc}"><div class="row" data-kind="room" data-id="${r.id}" data-bid="${inside.id}"><span class="caret">${r.machines.length ? (rc ? '▸' : '▾') : ''}</span><span class="ico">${r.roomType === 'file' ? '📄' : '🧱'}</span><span class="name">${esc(r.name)}</span><span class="count">${r.machines.length}</span></div>`;
            if (r.machines.length) html += `<ul>${r.machines.map((m) => `<li><div class="row" data-kind="machine" data-id="${m.id}" data-bid="${inside.id}"><span class="caret"></span><span class="ico">⚙</span><span class="name">${esc(m.name)}</span></div></li>`).join('')}</ul>`;
            html += `</li>`;
          }
          html += `</ul></li>`;
        });
      }
      if (inside.halls.length) html += `<li data-key="halls"><div class="row"><span class="caret">▾</span><span class="ico">🗄</span><span class="name">Storage halls</span><span class="count">${inside.halls.length}</span></div><ul>${inside.halls.map((h) => `<li><div class="row" data-kind="hall" data-id="${h.id}" data-bid="${inside.id}"><span class="caret"></span><span class="ico">🗄</span><span class="name">${esc(h.name)}</span><span class="count">${h.columns.length}</span></div></li>`).join('')}</ul></li>`;
      if (inside.topics.length) html += `<li data-key="topics"><div class="row"><span class="caret">▾</span><span class="ico">🚂</span><span class="name">Topics</span><span class="count">${inside.topics.length}</span></div><ul>${inside.topics.map((t) => `<li><div class="row" data-kind="topic" data-id="${t.id}" data-bid="${inside.id}"><span class="caret"></span><span class="ico">🚂</span><span class="name">${esc(t.name)}</span></div></li>`).join('')}</ul></li>`;
      if (inside.doors.length) html += `<li data-key="doors" class="${this.collapsed.has('doors') ? 'collapsed' : ''}"><div class="row"><span class="caret">▾</span><span class="ico">🚪</span><span class="name">Doors</span><span class="count">${inside.doors.length}</span></div><ul>${inside.doors.map((d) => `<li><div class="row" data-kind="door" data-id="${d.id}" data-bid="${inside.id}"><span class="caret"></span><span class="ico">🚪</span><span class="name mono">${esc(d.method)} ${esc(d.path)}</span></div></li>`).join('')}</ul></li>`;
      html += `<li><div class="row" data-kind="blueprint" data-id="cabinet:${inside.id}" data-bid="${inside.id}"><span class="caret"></span><span class="ico">📐</span><span class="name">Blueprint cabinet</span><span class="count">${inside.blueprints.length}</span></div></li>`;
      if (inside.controlRoom) html += `<li><div class="row" data-kind="controlroom" data-id="controlroom:${inside.id}" data-bid="${inside.id}"><span class="caret"></span><span class="ico">🎛</span><span class="name">Control room</span><span class="count">${inside.controlRoom.entries.length}</span></div></li>`;
      if (inside.objects.length) html += `<li><div class="row" data-kind="object" data-id="${inside.objects[0].id}" data-bid="${inside.id}"><span class="caret"></span><span class="ico">📦</span><span class="name">Cargo bay</span><span class="count">${inside.objects.length}</span></div></li>`;
      html += `</ul></li></ul></div>`;
      this.el.innerHTML = html;
      this.syncSelection();
      return;
    }
    // V0.2: voyages
    const sug = w.voyages.filter((v) => v.suggested);
    const showAll = this.collapsed.has('voyages-all') ? false : this.showAllVoyages;
    const list = showAll ? w.voyages : sug;
    if (w.voyages.length) {
      html += `<li data-key="voyages" class="${this.collapsed.has('voyages') ? 'collapsed' : ''}"><div class="row"><span class="caret">${this.collapsed.has('voyages') ? '▸' : '▾'}</span><span class="ico">⛵</span><span class="name"><b>Voyages</b></span><span class="count">${w.voyages.length}</span></div><ul>`;
      for (const v of list) html += `<li><div class="row voyage-row ${store.voyage?.id === v.id ? 'selected' : ''}" data-kind="voyage" data-id="${v.id}" title="${esc(v.description)}"><span class="caret"></span><span class="ico">${v.icon}</span><span class="name">${esc(v.name)}</span><span class="count">${v.stats.stops}</span></div></li>`;
      if (w.voyages.length > sug.length) html += `<li><div class="row" data-kind="voyages-toggle" data-id="x"><span class="caret"></span><span class="ico"></span><span class="name muted">${showAll ? 'show suggested only' : `show all ${w.voyages.length} voyages`}</span></div></li>`;
      html += `</ul></li>`;
    }
    for (const d of w.districts) {
      const key = `d:${d.id}`;
      const col = this.collapsed.has(key) ? 'collapsed' : '';
      html += `<li data-key="${key}" class="${col}"><div class="row" data-kind="district" data-id="${d.id}"><span class="caret">${col ? '▸' : '▾'}</span><span class="district-dot" style="background:${d.color}"></span><span class="name">${esc(d.name)}</span><span class="count">${d.buildingIds.length}</span></div><ul>`;
      for (const id of d.buildingIds) {
        const b = store.building(id)!;
        const st = b.status === 'isolated' ? '<span class="status">⚠</span>' : b.status === 'deprecated' ? '<span class="status">🏚</span>' : '';
        html += `<li><div class="row" data-kind="building" data-id="${b.id}"><span class="caret"></span><span class="ico">${KIND_ICON[b.kind]}</span><span class="name">${esc(b.name)}</span>${st}<span class="count">${b.kind === 'database' ? b.halls.length + ' tbl' : b.kind === 'broker' ? b.topics.length + ' topics' : b.summary.dependencies + '↗'}</span></div></li>`;
      }
      html += `</ul></li>`;
    }
    html += `</ul></div>`;
    this.el.innerHTML = html;
    this.syncSelection();
  }
}
