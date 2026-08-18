import { store, type Selection } from '../state';
import type { Building, Road } from '../types';
import { showSource, showDoc } from './overlays';
import { renderVoyagePanel, handleVoyageAction, confBadge } from './voyage-panel';
import type { VoyagePlayer } from '../scene/voyage-player';

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const KIND_LABEL: Record<string, string> = { backend: 'Backend Service', engine: 'Processing Engine', worker: 'Worker', frontend: 'Frontend / App', gateway: 'API Gateway', library: 'Shared Library', database: 'Storage Facility (Database)', broker: 'Message Broker (Station)', external: 'External Service (Outside World)' };
const KIND_ICON: Record<string, string> = { backend: '🏢', engine: '🏭', worker: '🏭', frontend: '🏪', gateway: '🏛', library: '🏠', database: '🛢', broker: '🚉', external: '🌐' };
const ROAD_NAME: Record<string, string> = { road: 'REST API · Road', express: 'gRPC · Express Lane', energy: 'WebSocket · Energy Line', railway: 'Kafka · Railway', logistics: 'RabbitMQ · Logistics Route', pipe: 'Database · Underground Pipe', cargo: 'File Transfer · Cargo Route', corridor: 'Internal import · Corridor', bridge: 'External API · Bridge' };
const DOC_ICON: Record<string, string> = { requirement: '📘', architecture: '📐', api: '📗', schema: '🗃', design: '📙', runbook: '📕', readme: '📄', guide: '📒', changelog: '📋', other: '📄' };

export interface InspectorActions {
  focusBuilding(id: string): void;
  focusRoad(id: string): void;
  focusDistrict(id: string): void;
  enter(id: string, floor?: number): void;
  exit(): void;
  select(sel: Selection): void;
  focusInterior(id: string): void;
}

export class Inspector {
  private body = document.getElementById('inspector-body')!;
  player?: VoyagePlayer;
  highlightBuildings: (ids: string[] | null) => void = () => {};
  constructor(private actions: InspectorActions) {
    store.on('selection', () => this.render());
    store.on('world', () => this.render());
    store.on('inside', () => this.render());
    store.on('voyage', () => this.render());
    this.body.addEventListener('click', (e) => this.onClick(e));
  }

  private onClick(e: MouseEvent) {
    const vel = (e.target as HTMLElement).closest('[data-vact]') as HTMLElement | null;
    if (vel && this.player && handleVoyageAction(vel, this.player, { back: () => this.actions.select(undefined as any), focusBuilding: (id) => this.actions.focusBuilding(id), highlightBuildings: (ids) => this.highlightBuildings(ids) })) return;
    const el = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!el) return;
    const act = el.dataset.act!;
    const id = el.dataset.id!;
    switch (act) {
      case 'building':
        this.actions.select({ kind: 'building', id });
        this.actions.focusBuilding(id);
        break;
      case 'road':
        this.actions.select({ kind: 'road', id });
        this.actions.focusRoad(id);
        break;
      case 'district':
        this.actions.select({ kind: 'district', id });
        this.actions.focusDistrict(id);
        break;
      case 'enter':
        this.actions.enter(id, Number(el.dataset.floor ?? 0));
        break;
      case 'exit':
        this.actions.exit();
        break;
      case 'voyage': {
        const v = store.voyageById(id);
        if (v) {
          this.player?.stop();
          store.setVoyage(v);
          store.select(undefined);
          this.actions.focusBuilding(v.origin.buildingId);
        }
        break;
      }
      case 'source':
        showSource(el.dataset.file!, Number(el.dataset.from || 0) || undefined, Number(el.dataset.to || 0) || undefined);
        break;
      case 'doc':
        if (el.dataset.url) window.open(el.dataset.url, '_blank');
        else showDoc(el.dataset.file!);
        break;
      case 'sel': {
        const kind = el.dataset.kind as Selection['kind'];
        const bid = el.dataset.bid;
        const loc = store.locate(kind, id);
        if (loc && store.inside?.id !== loc.building.id) this.actions.enter(loc.building.id, loc.floor);
        this.actions.select({ kind, id, buildingId: bid ?? loc?.building.id });
        this.actions.focusInterior(id);
        break;
      }
    }
  }

  render() {
    const sel = store.selection;
    if (!store.world) {
      this.body.innerHTML = '<div class="muted">Start a voyage from a repository to generate a world.</div>';
      return;
    }
    if (store.voyage && (!sel || sel.kind === 'voyage')) {
      this.body.innerHTML = renderVoyagePanel();
      return;
    }
    if (!sel) {
      this.body.innerHTML = this.renderWorldSummary();
      return;
    }
    let html = '';
    switch (sel.kind) {
      case 'building': html = this.renderBuilding(store.building(sel.id)); break;
      case 'road': html = this.renderRoad(store.road(sel.id)); break;
      case 'district': html = this.renderDistrict(sel.id); break;
      case 'door': html = this.renderDoor(sel); break;
      case 'floor': html = this.renderFloor(sel); break;
      case 'room': html = this.renderRoom(sel); break;
      case 'machine': html = this.renderMachine(sel); break;
      case 'hall': html = this.renderHall(sel); break;
      case 'column': html = this.renderColumn(sel); break;
      case 'topic': html = this.renderTopic(sel); break;
      case 'blueprint': html = this.renderBlueprints(sel); break;
      case 'controlroom': html = this.renderControlRoom(sel); break;
      case 'object': html = this.renderObject(sel); break;
    }
    this.body.innerHTML = html || '<div class="muted">Nothing selected — pick a place on the map.</div>';
  }

  private crumbs(b?: Building, extra: string[] = []) {
    if (!b) return '';
    const d = store.district(b.districtId);
    return `<div class="crumbs">${d ? `<a data-act="district" data-id="${d.id}">${esc(d.name)}</a> › ` : ''}<a data-act="building" data-id="${b.id}">${esc(b.name)}</a>${extra.map((x) => ` › ${esc(x)}`).join('')}</div>`;
  }

  private renderWorldSummary() {
    const w = store.world!;
    const isolated = w.buildings.filter((b) => b.status === 'isolated');
    return `<div class="insp-title">🌍 ${esc(w.name)} World</div><div class="insp-sub">World map · architecture overview</div>
      <div class="stats"><div class="stat"><b>${w.stats.districts}</b><span>districts</span></div><div class="stat"><b>${w.stats.buildings}</b><span>buildings</span></div><div class="stat"><b>${w.stats.roads}</b><span>routes</span></div></div>
      <div class="section"><h4>Districts</h4><div class="list">${w.districts.map((d) => `<div class="item" data-act="district" data-id="${d.id}"><span class="district-dot" style="background:${d.color};width:8px;height:8px;border-radius:2px;display:inline-block"></span><span class="t">${esc(d.name)}</span><span class="r">${d.buildingIds.length}</span></div>`).join('')}</div></div>
      ${isolated.length ? `<div class="section"><h4>🏝 Lonely islands <span class="n">${isolated.length}</span></h4><div class="list">${isolated.map((b) => `<div class="item" data-act="building" data-id="${b.id}"><span class="t">🏝 ${esc(b.name)}</span><span class="r">no routes</span></div>`).join('')}</div></div>` : ''}
      ${w.voyages.some((v) => v.suggested) ? `<div class="section"><h4>⛵ Suggested voyages <span class="n">${w.voyages.filter((v) => v.suggested).length}</span></h4><div class="list">${w.voyages.filter((v) => v.suggested).map((v) => `<div class="voyage-item" data-act="voyage" data-id="${v.id}"><span class="ico">${v.icon}</span><span class="nm">${esc(v.name)}</span><span class="st">${v.stats.stops} stops ${confBadge(v.confidenceLabel)}</span></div>`).join('')}</div></div>` : ''}
      <div class="section"><h4>How to explore</h4><div class="muted">Click a building, route or district to read about it. Double-click a building (or press ENTER) to visit it. Switch to EXPLORE to walk the streets. Use the search bar to jump to any endpoint, table, class or function.</div></div>`;
  }

  private renderBuilding(b?: Building) {
    if (!b) return '';
    const s = b.summary;
    const roadsOut = store.roadsOf(b.id).filter((r) => r.from === b.id);
    const roadsIn = store.roadsOf(b.id).filter((r) => r.to === b.id);
    const bname = (id: string) => esc(store.building(id)?.name ?? id);
    const roadItem = (r: Road, dir: 'out' | 'in') => `<div class="item" data-act="road" data-id="${r.id}"><span class="m ${r.type}">${roadIcon(r.type)}</span><span class="t">${dir === 'out' ? '→ ' + bname(r.to) : '← ' + bname(r.from)}</span><span class="r">${esc(r.label)}</span></div>`;
    const status = `<span class="status-pill ${b.status}">${b.status === 'isolated' ? '🏝 LONELY ISLAND' : b.status === 'ok' ? 'Connected' : b.status}</span>`;
    return `${this.crumbs(undefined)}<div class="insp-title">${KIND_ICON[b.kind]} ${esc(b.name)}</div><div class="insp-sub">${KIND_LABEL[b.kind] ?? b.kind}${b.tech ? ' · ' + esc(b.tech) : ''}${b.inferred ? ' · inferred' : ''}</div>
      ${b.description ? `<p class="excerpt">${esc(b.description)}</p>` : ''}
      <div class="kv"><div class="k">Status</div><div class="v">${status}</div>
      <div class="k">Domain</div><div class="v"><a data-act="district" data-id="${b.districtId}" style="cursor:pointer;color:var(--accent)">${esc(b.domain ?? '—')}</a></div>
      ${b.path ? `<div class="k">Source</div><div class="v mono">${esc(b.path)}</div>` : ''}
      ${b.languages?.length ? `<div class="k">Languages</div><div class="v">${esc(b.languages.join(', '))}</div>` : ''}
      ${b.kind === 'external' ? `<div class="k">Host</div><div class="v mono">${esc(b.rawName)}</div>` : ''}</div>
      ${b.kind === 'database' ? `<div class="stats"><div class="stat"><b>${b.halls.length}</b><span>tables</span></div><div class="stat"><b>${s.dependents}</b><span>clients</span></div><div class="stat"><b>${b.halls.reduce((a, h) => a + h.columns.length, 0)}</b><span>columns</span></div></div>` : b.kind === 'broker' ? `<div class="stats"><div class="stat"><b>${b.topics.length}</b><span>topics</span></div><div class="stat"><b>${s.dependents}</b><span>connected</span></div><div class="stat"><b>${b.topics.reduce((a, t) => a + t.consumers.length, 0)}</b><span>consumers</span></div></div>` : `<div class="stats"><div class="stat"><b>${s.endpoints}</b><span>endpoints</span></div><div class="stat"><b>${s.objects}</b><span>objects</span></div><div class="stat"><b>${s.dependencies}</b><span>dependencies</span></div><div class="stat"><b>${s.tables}</b><span>tables</span></div><div class="stat"><b>${s.documents}</b><span>blueprints</span></div><div class="stat"><b>${s.functions}</b><span>functions</span></div></div>`}
      <div class="actions">${store.inside?.id === b.id ? `<button data-act="exit">⇧ LEAVE BUILDING</button>` : b.kind !== 'external' ? `<button class="primary" data-act="enter" data-id="${b.id}">VISIT BUILDING →</button>` : ''}<button data-act="building" data-id="${b.id}">◎ Fly here</button></div>
      ${b.status === 'isolated' ? `<div class="section"><h4>🏝 Lonely island</h4><div class="muted">No route leads to or from this building — no incoming or outgoing dependencies were detected in code, configuration or compose files. Possibly a dead module or a missing integration.</div></div>` : ''}
      ${(() => { const vs = store.world!.voyages.filter((v) => v.origin.buildingId === b.id); return vs.length ? `<div class="section"><h4>⛵ Voyages departing here <span class="n">${vs.length}</span></h4><div class="list">${vs.slice(0, 8).map((v) => `<div class="voyage-item" data-act="voyage" data-id="${v.id}"><span class="ico">${v.icon}</span><span class="nm">${esc(v.name)}</span><span class="st">${v.stats.stops} stops</span></div>`).join('')}</div></div>` : ''; })()}
      ${b.doors.length ? `<div class="section"><h4>Doors · Endpoints <span class="n">${b.doors.length}</span></h4><div class="list">${b.doors.map((d) => `<div class="item" data-act="sel" data-kind="door" data-id="${d.id}" data-bid="${b.id}"><span class="m ${esc(d.method)}">${esc(d.method)}</span><span class="t mono">${esc(d.path)}</span></div>`).join('')}</div></div>` : ''}
      ${roadsOut.length ? `<div class="section"><h4>Dependencies · Outgoing routes <span class="n">${roadsOut.length}</span></h4><div class="list">${roadsOut.map((r) => roadItem(r, 'out')).join('')}</div></div>` : ''}
      ${roadsIn.length ? `<div class="section"><h4>Dependents · Incoming routes <span class="n">${roadsIn.length}</span></h4><div class="list">${roadsIn.map((r) => roadItem(r, 'in')).join('')}</div></div>` : ''}
      ${b.halls.length ? `<div class="section"><h4>Storage halls · Tables <span class="n">${b.halls.length}</span></h4><div class="list">${b.halls.map((h) => `<div class="item" data-act="sel" data-kind="hall" data-id="${h.id}" data-bid="${b.id}"><span class="t mono">🗄 ${esc(h.name)}</span><span class="r">${h.columns.length} cols</span></div>`).join('')}</div></div>` : ''}
      ${b.topics.length ? `<div class="section"><h4>Topics <span class="n">${b.topics.length}</span></h4><div class="list">${b.topics.map((t) => `<div class="item" data-act="sel" data-kind="topic" data-id="${t.id}" data-bid="${b.id}"><span class="t mono">🚂 ${esc(t.name)}</span><span class="r">${t.producers.length}→${t.consumers.length}</span></div>`).join('')}</div></div>` : ''}
      ${b.floors.length ? `<div class="section"><h4>Floors · Modules <span class="n">${b.floors.length}</span></h4><div class="list">${b.floors.map((f, i) => `<div class="item" data-act="enter" data-id="${b.id}" data-floor="${i}"><span class="t">${i + 1}. ${esc(f.name)}</span><span class="r">${f.rooms.length} rooms · ${f.loc} loc</span></div>`).join('')}</div></div>` : ''}
      ${b.objects.length ? `<div class="section"><h4>Objects · Cargo <span class="n">${b.objects.length}</span></h4><div class="list">${b.objects.slice(0, 30).map((o) => `<div class="item" data-act="sel" data-kind="object" data-id="${o.id}" data-bid="${b.id}"><span class="t">📦 ${esc(o.name)}</span><span class="r">${o.fields.length} fields</span></div>`).join('')}${b.objects.length > 30 ? `<div class="muted">+${b.objects.length - 30} more</div>` : ''}</div></div>` : ''}
      ${b.blueprints.length ? `<div class="section"><h4>Blueprints · Documentation <span class="n">${b.blueprints.length}</span></h4><div class="list">${b.blueprints.map((d) => this.docItem(d)).join('')}</div></div>` : ''}
      ${b.controlRoom ? `<div class="section"><h4>Control room · Configuration <span class="n">${b.controlRoom.entries.length}</span></h4><div class="item" data-act="sel" data-kind="controlroom" data-id="controlroom:${b.id}" data-bid="${b.id}"><span class="t">🎛 Open control room</span>${b.controlRoom.environment ? `<span class="r">${esc(b.controlRoom.environment)}</span>` : ''}</div></div>` : ''}`;
  }

  private docItem(d: { id: string; title: string; type: string; path?: string; url?: string; excerpt?: string }) {
    return `<div class="item" data-act="doc" ${d.url ? `data-url="${esc(d.url)}"` : `data-file="${esc(d.path)}"`} title="${esc(d.excerpt ?? d.path ?? d.url)}"><span>${DOC_ICON[d.type] ?? '📄'}</span><span class="t">${esc(d.title)}</span><span class="r">${esc(d.type)}${d.url ? ' ↗' : ''}</span></div>`;
  }

  private renderRoad(r?: Road) {
    if (!r) return '';
    const from = store.building(r.from)!;
    const to = store.building(r.to)!;
    const calls = (r.meta.calls as any[]) ?? [];
    const conf = Math.round(r.confidence * 100);
    const callRow = (c: any) => {
      const src = c.source ? `<a data-act="source" data-file="${esc(c.source.file)}" data-from="${c.source.line ?? ''}" data-to="${c.source.line ?? ''}" style="cursor:pointer;color:var(--accent)" class="mono">${esc(c.source.file.split('/').slice(-2).join('/'))}${c.source.line ? ':' + c.source.line : ''}</a>` : '';
      const what = c.topic ? `<span class="m">${c.role === 'consumer' ? 'CONSUME' : 'PRODUCE'}</span> <span class="mono">${esc(c.topic)}</span>` : c.method ? `<span class="m ${esc(c.method)}">${esc(c.method)}</span> <span class="mono">${esc(c.proxyPrefix ?? c.endpoint ?? c.url ?? '')}</span>` : c.tables?.length ? `tables: <span class="mono">${esc(c.tables.join(', '))}</span>` : c.sdk ? `SDK <span class="mono">${esc(c.sdk)}</span>` : c.envKey ? `env <span class="mono">${esc(c.envKey)}</span>` : `<span class="muted">${esc(c.evidence)}</span>`;
      const io = c.input || c.output ? `<div class="muted" style="margin-left:4px">${c.input ? 'in: <span class="mono">' + esc(c.input) + '</span> ' : ''}${c.output ? 'out: <span class="mono">' + esc(c.output) + '</span>' : ''}</div>` : '';
      return `<div class="item static" style="flex-direction:column;align-items:flex-start;gap:2px"><div>${what}</div>${io}<div class="muted" style="font-size:11px">${src}${c.caller ? ` · in <span class="mono">${esc(c.caller)}()</span>` : ''} · evidence: ${esc(c.evidence ?? '?')} ${c.confidence ? Math.round(c.confidence * 100) + '%' : ''}</div></div>`;
    };
    const tables = (r.meta.tables as string[] | undefined) ?? [];
    return `<div class="insp-title">${roadIcon(r.type)} Route</div><div class="insp-sub">${ROAD_NAME[r.type] ?? r.type}${r.underground ? ' · underground' : ''}</div>
      <div class="kv"><div class="k">From</div><div class="v"><a data-act="building" data-id="${from.id}" style="cursor:pointer;color:var(--accent)">${esc(from.name)}</a></div>
      <div class="k">To</div><div class="v"><a data-act="building" data-id="${to.id}" style="cursor:pointer;color:var(--accent)">${esc(to.name)}</a></div>
      <div class="k">Protocol</div><div class="v">${esc(r.protocol)}</div>
      ${r.meta.tech ? `<div class="k">Tech</div><div class="v">${esc(r.meta.tech)}</div>` : ''}
      <div class="k">Confidence</div><div class="v"><span class="conf"><i style="width:${conf}%"></i></span>${conf}%</div>
      <div class="k">Detected links</div><div class="v">${calls.length}</div></div>
      <div class="actions"><button data-act="road" data-id="${r.id}">➜ Follow route</button></div>
      ${tables.length ? `<div class="section"><h4>Tables touched</h4><div class="field-list">${tables.map((t) => `<span>${esc(t)}</span>`).join('')}</div></div>` : ''}
      <div class="section"><h4>Evidence · why this route exists</h4><div class="list">${calls.map(callRow).join('')}</div></div>`;
  }

  private renderDistrict(id: string) {
    const d = store.district(id);
    if (!d) return '';
    const bs = d.buildingIds.map((b) => store.building(b)!).filter(Boolean);
    const inRoads = store.world!.roads.filter((r) => d.buildingIds.includes(r.from) && d.buildingIds.includes(r.to)).length;
    const outRoads = store.world!.roads.filter((r) => d.buildingIds.includes(r.from) !== d.buildingIds.includes(r.to)).length;
    return `<div class="insp-title">🏙 ${esc(d.name)}</div><div class="insp-sub">${d.outside ? 'Outside world' : 'District · business domain'}</div>
      <div class="stats"><div class="stat"><b>${bs.length}</b><span>buildings</span></div><div class="stat"><b>${inRoads}</b><span>internal routes</span></div><div class="stat"><b>${outRoads}</b><span>cross-district</span></div></div>
      <div class="actions"><button data-act="district" data-id="${d.id}">◎ Fly here</button></div>
      <div class="section"><h4>Buildings</h4><div class="list">${bs.map((b) => `<div class="item" data-act="building" data-id="${b.id}"><span>${KIND_ICON[b.kind]}</span><span class="t">${esc(b.name)}</span><span class="r">${b.status === 'isolated' ? '🏝 lonely island' : KIND_LABEL[b.kind]?.split(' ')[0]}</span></div>`).join('')}</div></div>`;
  }

  private renderDoor(sel: Selection) {
    const b = store.building(sel.buildingId ?? '') ?? store.world!.buildings.find((x) => x.doors.some((d) => d.id === sel.id));
    const door = b?.doors.find((d) => d.id === sel.id);
    if (!b || !door) return '';
    const node = store.node(door.nodeId);
    const m = node?.meta ?? {};
    const handlerId = m.handlerId as string | undefined;
    const handler = handlerId ? store.node(handlerId) : undefined;
    const roadsIn = store.world!.roads.filter((r) => r.to === b.id && (r.meta.calls as any[]).some((c) => c.endpointId === door.nodeId));
    return `${this.crumbs(b, ['Doors'])}<div class="insp-title"><span class="m ${esc(door.method)}">${esc(door.method)}</span> <span class="mono">${esc(door.path)}</span></div><div class="insp-sub">Door · API endpoint · ${esc(door.protocol)}</div>
      ${m.summary ? `<p class="excerpt">${esc(m.summary)}</p>` : ''}
      <div class="kv">${m.input ? `<div class="k">Input</div><div class="v mono">${esc(m.input)}</div>` : ''}${m.output ? `<div class="k">Output</div><div class="v mono">${esc(m.output)}</div>` : ''}${m.auth ? `<div class="k">Auth</div><div class="v">${esc(m.auth)}</div>` : ''}${m.handler ? `<div class="k">Handler</div><div class="v mono">${esc(m.handler)}</div>` : ''}${m.spec ? `<div class="k">Spec</div><div class="v"><a data-act="doc" data-file="${esc(m.spec)}" style="cursor:pointer;color:var(--accent)" class="mono">${esc(m.spec)}</a></div>` : ''}${node?.source ? `<div class="k">Source</div><div class="v"><a data-act="source" data-file="${esc(node.source.file)}" data-from="${node.source.line ?? ''}" data-to="${node.source.line ?? ''}" style="cursor:pointer;color:var(--accent)" class="mono">${esc(node.source.file)}:${node.source.line ?? ''}</a></div>` : ''}</div>
      ${(() => { const v = store.world!.voyages.find((x) => x.origin.nodeId === door.nodeId); return v ? `<div class="actions"><button class="primary" data-act="voyage" data-id="${v.id}">⛵ Follow the flow · ${esc(v.name)}</button></div>` : ''; })()}
      ${handler ? `<div class="section"><h4>Machine behind the door</h4><div class="item" data-act="sel" data-kind="machine" data-id="m:${handler.id}"><span>⚙</span><span class="t">${esc(handler.displayName)}</span></div></div>` : ''}
      ${roadsIn.length ? `<div class="section"><h4>Who calls this door</h4><div class="list">${roadsIn.map((r) => `<div class="item" data-act="road" data-id="${r.id}"><span class="t">← ${esc(store.building(r.from)?.name)}</span></div>`).join('')}</div></div>` : ''}`;
  }

  private renderFloor(sel: Selection) {
    const b = store.inside ?? store.building(sel.buildingId ?? '');
    const idx = b?.floors.findIndex((f) => f.id === sel.id) ?? -1;
    const f = b?.floors[idx];
    if (!b || !f) return '';
    return `${this.crumbs(b)}<div class="insp-title">Floor ${idx + 1} · ${esc(f.name)}</div><div class="insp-sub">Module · ${esc(f.path ?? '')}</div>
      <div class="stats"><div class="stat"><b>${f.rooms.length}</b><span>rooms</span></div><div class="stat"><b>${f.rooms.reduce((a, r) => a + r.machines.length, 0)}</b><span>machines</span></div><div class="stat"><b>${f.loc}</b><span>lines</span></div></div>
      <div class="actions"><button data-act="enter" data-id="${b.id}" data-floor="${idx}">◎ Visit floor</button></div>
      <div class="section"><h4>Rooms · classes & files</h4><div class="list">${f.rooms.map((r) => `<div class="item" data-act="sel" data-kind="room" data-id="${r.id}" data-bid="${b.id}"><span>${r.roomType === 'file' ? '📄' : '🧱'}</span><span class="t">${esc(r.name)}</span><span class="r">${r.machines.length}</span></div>`).join('')}</div></div>`;
  }

  private renderRoom(sel: Selection) {
    const b = store.inside ?? store.locate('room', sel.id)?.building;
    let floorIdx = -1;
    let room: Building['floors'][number]['rooms'][number] | undefined;
    b?.floors.forEach((f, i) => f.rooms.forEach((r) => { if (r.id === sel.id) { room = r; floorIdx = i; } }));
    if (!b || !room) return '';
    const f = b.floors[floorIdx];
    return `${this.crumbs(b, [`Floor ${floorIdx + 1} · ${f.name}`])}<div class="insp-title">${room.roomType === 'file' ? '📄' : '🧱'} ${esc(room.name)}</div><div class="insp-sub">Room · ${room.roomType === 'file' ? 'source file' : 'class / component'}</div>
      <div class="kv"><div class="k">Defined in</div><div class="v mono">${esc(room.file ?? '')}</div>${room.line ? `<div class="k">Lines</div><div class="v">${room.line}–${room.endLine ?? room.line}</div>` : ''}</div>
      <div class="actions">${room.file ? `<button class="primary" data-act="source" data-file="${esc(room.file)}" data-from="${room.line ?? ''}" data-to="${room.endLine ?? ''}">VIEW CODE</button>` : ''}<button data-act="sel" data-kind="room" data-id="${room.id}" data-bid="${b.id}">◎ Focus</button></div>
      <div class="section"><h4>Machines · functions <span class="n">${room.machines.length}</span></h4><div class="list">${room.machines.map((m) => `<div class="item" data-act="sel" data-kind="machine" data-id="${m.id}" data-bid="${b.id}"><span>⚙</span><span class="t mono">${esc(m.name)}</span><span class="r">L${m.line ?? '?'}</span></div>`).join('')}</div></div>`;
  }

  private renderMachine(sel: Selection) {
    const loc = store.locate('machine', sel.id);
    const b = loc?.building;
    if (!b) return '';
    let room: any;
    let machine: any;
    let floorIdx = loc!.floor;
    for (const r of b.floors[floorIdx].rooms) for (const m of r.machines) if (m.id === sel.id) { room = r; machine = m; }
    if (!machine) return '';
    const node = store.node(machine.nodeId);
    const params = (node?.meta.params as string[] | undefined) ?? [];
    const calls = store.graph!.edges.filter((e) => e.kind === 'CALLS' && e.from === machine.nodeId).map((e) => store.node(e.to)).filter(Boolean);
    const callers = store.graph!.edges.filter((e) => e.kind === 'CALLS' && e.to === machine.nodeId).map((e) => store.node(e.from)).filter(Boolean);
    return `${this.crumbs(b, [`Floor ${floorIdx + 1}`, room.name])}<div class="insp-title">⚙ ${esc(machine.name)}</div><div class="insp-sub">Machine · function</div>
      <div class="kv"><div class="k">Defined in</div><div class="v mono">${esc(machine.file ?? '')}</div><div class="k">Line</div><div class="v">${machine.line ?? '?'}${machine.endLine && machine.endLine !== machine.line ? '–' + machine.endLine : ''}</div>${params.length ? `<div class="k">Params</div><div class="v mono">${esc(params.join(', '))}</div>` : ''}</div>
      <div class="actions"><button class="primary" data-act="source" data-file="${esc(machine.file)}" data-from="${machine.line ?? ''}" data-to="${machine.endLine ?? machine.line ?? ''}">VIEW CODE</button></div>
      ${calls.length ? `<div class="section"><h4>Calls</h4><div class="list">${calls.slice(0, 20).map((n) => `<div class="item" data-act="sel" data-kind="machine" data-id="m:${n!.id}"><span>⚙</span><span class="t mono">${esc(n!.displayName)}</span></div>`).join('')}</div></div>` : ''}
      ${callers.length ? `<div class="section"><h4>Called by</h4><div class="list">${callers.slice(0, 20).map((n) => `<div class="item" data-act="sel" data-kind="machine" data-id="m:${n!.id}"><span>⚙</span><span class="t mono">${esc(n!.displayName)}</span></div>`).join('')}</div></div>` : ''}`;
  }

  private renderHall(sel: Selection) {
    const loc = store.locate('hall', sel.id);
    const b = loc?.building;
    const h = b?.halls.find((x) => x.id === sel.id);
    if (!b || !h) return '';
    const node = store.node(h.nodeId);
    const users = store.graph!.edges.filter((e) => e.kind === 'READS_WRITES' && e.to === h.nodeId).map((e) => ({ b: store.buildingByNode(e.from), ops: (e.meta.ops as string[]) ?? [] })).filter((x) => x.b);
    return `${this.crumbs(b, ['Halls'])}<div class="insp-title">🗄 ${esc(h.name)}</div><div class="insp-sub">Storage hall · table${h.inferred ? ' · inferred from code (no schema found)' : ''}</div>
      <div class="kv">${node?.source ? `<div class="k">Schema</div><div class="v"><a data-act="source" data-file="${esc(node.source.file)}" data-from="${node.source.line ?? ''}" data-to="${node.source.line ?? ''}" style="cursor:pointer;color:var(--accent)" class="mono">${esc(node.source.file)}:${node.source.line ?? ''}</a></div>` : ''}<div class="k">Columns</div><div class="v">${h.columns.length}</div></div>
      <div class="section"><h4>Storage attributes · columns</h4><table class="tbl">${h.columns.map((c) => `<tr><td>${c.pk ? '🔑 ' : c.fk ? '🔗 ' : ''}${esc(c.name)}</td><td>${esc(c.type ?? '')}${c.fk ? ` → ${esc(c.fk)}` : ''}</td></tr>`).join('')}</table></div>
      ${users.length ? `<div class="section"><h4>Used by</h4><div class="list">${users.map((u) => `<div class="item" data-act="building" data-id="${u.b!.id}"><span class="t">${esc(u.b!.name)}</span><span class="r">${esc(u.ops.join('/'))}</span></div>`).join('')}</div></div>` : ''}`;
  }
  private renderColumn(sel: Selection) {
    const loc = store.locate('column', sel.id);
    const b = loc?.building;
    const h = b?.halls.find((x) => x.columns.some((c) => c.id === sel.id));
    const c = h?.columns.find((c) => c.id === sel.id);
    if (!b || !h || !c) return '';
    return `${this.crumbs(b, [h.name])}<div class="insp-title">${c.pk ? '🔑' : c.fk ? '🔗' : '▫'} ${esc(c.name)}</div><div class="insp-sub">Storage attribute · column</div>
      <div class="kv"><div class="k">Type</div><div class="v mono">${esc(c.type ?? '?')}</div><div class="k">Table</div><div class="v"><a data-act="sel" data-kind="hall" data-id="${h.id}" data-bid="${b.id}" style="cursor:pointer;color:var(--accent)">${esc(h.name)}</a></div>${c.pk ? '<div class="k">Key</div><div class="v">Primary key</div>' : ''}${c.fk ? `<div class="k">References</div><div class="v mono">${esc(c.fk)}</div>` : ''}</div>`;
  }
  private renderTopic(sel: Selection) {
    const loc = store.locate('topic', sel.id);
    const b = loc?.building;
    const t = b?.topics.find((x) => x.id === sel.id);
    if (!b || !t) return '';
    const bByName = (n: string) => store.world!.buildings.find((x) => x.name === n);
    const item = (n: string) => { const bb = bByName(n); return bb ? `<div class="item" data-act="building" data-id="${bb.id}"><span class="t">${esc(n)}</span></div>` : `<div class="item static"><span class="t">${esc(n)}</span></div>`; };
    return `${this.crumbs(b, ['Topics'])}<div class="insp-title">🚂 ${esc(t.name)}</div><div class="insp-sub">Topic / queue on ${esc(b.name)}</div>
      <div class="section"><h4>Producers <span class="n">${t.producers.length}</span></h4><div class="list">${t.producers.map(item).join('') || '<div class="muted">none detected</div>'}</div></div>
      <div class="section"><h4>Consumers <span class="n">${t.consumers.length}</span></h4><div class="list">${t.consumers.map(item).join('') || '<div class="muted">none detected — nobody listens to this topic</div>'}</div></div>`;
  }
  private renderBlueprints(sel: Selection) {
    const b = store.building(sel.buildingId ?? '') ?? store.inside;
    if (!b) return '';
    return `${this.crumbs(b)}<div class="insp-title">📐 Blueprint Cabinet</div><div class="insp-sub">${esc(b.name)} · documentation & design intent</div>
      ${b.blueprints.length ? `<div class="section"><div class="list">${b.blueprints.map((d) => this.docItem(d)).join('')}</div></div>` : '<div class="muted">No documents found for this building. Add a README, docs/, an OpenAPI file, or link documents in voyage.yml.</div>'}`;
  }
  private renderControlRoom(sel: Selection) {
    const b = store.building(sel.buildingId ?? '') ?? store.inside;
    if (!b?.controlRoom) return '';
    const cr = b.controlRoom;
    return `${this.crumbs(b)}<div class="insp-title">🎛 Control Room</div><div class="insp-sub">${esc(b.name)} · configuration${cr.environment ? ' · ' + esc(cr.environment) : ''}</div>
      <table class="tbl">${cr.entries.map((e) => `<tr><td>${esc(e.key)}</td><td>${e.secret ? '<span class="secret">••••••••••</span>' : esc(e.value ?? '<span class="muted">(set at runtime)</span>')}</td></tr>`).join('')}</table>
      <div class="muted" style="margin-top:8px">Secrets are never displayed. Values come from .env.example / config files / compose; keys referenced only in code are listed without a value.</div>`;
  }
  private renderObject(sel: Selection) {
    const loc = store.locate('object', sel.id);
    const b = loc?.building;
    const o = b?.objects.find((x) => x.id === sel.id);
    if (!b || !o) return '';
    const node = store.node(o.nodeId);
    return `${this.crumbs(b, ['Cargo'])}<div class="insp-title">📦 ${esc(o.name)}</div><div class="insp-sub">Object · ${esc(o.kind)}</div>
      ${node?.description ? `<p class="excerpt">${esc(node.description)}</p>` : ''}
      <div class="kv">${node?.source ? `<div class="k">Defined in</div><div class="v"><a data-act="source" data-file="${esc(node.source.file)}" data-from="${node.source.line ?? ''}" data-to="${node.source.endLine ?? node.source.line ?? ''}" style="cursor:pointer;color:var(--accent)" class="mono">${esc(node.source.file)}${node.source.line ? ':' + node.source.line : ''}</a></div>` : ''}</div>
      <div class="section"><h4>Fields <span class="n">${o.fields.length}</span></h4><div class="field-list">${o.fields.map((f) => `<span>${esc(f)}</span>`).join('') || '<span class="muted">—</span>'}</div></div>
      <div class="section"><h4>All cargo in this building</h4><div class="list">${b.objects.map((x) => `<div class="item ${x.id === o.id ? 'static' : ''}" data-act="sel" data-kind="object" data-id="${x.id}" data-bid="${b.id}"><span class="t">📦 ${esc(x.name)}</span><span class="r">${x.fields.length}</span></div>`).join('')}</div></div>`;
  }
}

export function roadIcon(type: string) {
  return ({ road: '🛣', express: '🛤', energy: '⚡', railway: '🚂', logistics: '🚚', pipe: '🔵', cargo: '🚛', corridor: '🚶', bridge: '🌉' } as Record<string, string>)[type] ?? '—';
}
