/**
 * V0.2 UI: Voyage details, Step card, Journey Passport, Voyage Complete, Player bar.
 */
import { store } from '../state';
import type { Evidence, Voyage, VoyageField, VoyageStep } from '../types';
import { esc, roadIcon } from './inspector';
import type { VoyagePlayer } from '../scene/voyage-player';
import { showSource } from './overlays';

const KIND_ICON: Record<string, string> = { entry: '🚪', call: '⚙️', http: '🛣', message: '🚂', consume: '📦', db: '🛢', external: '🌐', exit: '🏁' };
export const CONF_ICON: Record<string, string> = { confirmed: '●', likely: '◐', inferred: '○', unknown: '?' };
export const CONF_TEXT: Record<string, string> = { confirmed: 'Confirmed', likely: 'Likely', inferred: 'AI / inferred', unknown: 'Unknown' };

export function confBadge(label: string, conf?: number) {
  return `<span class="conf-badge ${label}" title="${CONF_TEXT[label]}">${CONF_ICON[label]} ${CONF_TEXT[label]}${conf !== undefined ? ` · ${Math.round(conf * 100)}%` : ''}</span>`;
}

// ---------------------------------------------------------------- Travel Guide content
export function renderVoyagePanel(): string {
  const v = store.voyage;
  if (!v) return '';
  if (store.voyageDone) return renderComplete(v);
  if (store.voyageStep >= 0) return renderStep(v, store.voyageStep);
  return renderDetails(v);
}

function renderDetails(v: Voyage): string {
  return `<div class="crumbs"><a data-vact="back">← World map</a> › Voyages</div>
    <div class="insp-title">${v.icon} ${esc(v.name)}</div>
    <div class="insp-sub">Voyage · ${esc(v.description)}</div>
    <div class="kv"><div class="k">Departure</div><div class="v mono">${esc(v.origin.label)}</div><div class="k">Destination</div><div class="v">${esc(v.destination)}</div><div class="k">Confidence</div><div class="v">${confBadge(v.confidenceLabel, v.confidence)}</div></div>
    <div class="stats"><div class="stat"><b>${v.stats.stops}</b><span>stops</span></div><div class="stat"><b>${v.stats.routes}</b><span>routes</span></div><div class="stat"><b>${v.stats.services}</b><span>buildings</span></div><div class="stat"><b>${v.objects.length}</b><span>cargo objects</span></div><div class="stat"><b>${v.stats.fieldsCreated}</b><span>fields created</span></div><div class="stat"><b>${v.stats.dbWrites}</b><span>db writes</span></div></div>
    <div class="actions"><button class="primary" data-vact="start">▶ START VOYAGE</button><button data-vact="close">✕ Deselect</button></div>
    <div class="section"><h4>Itinerary <span class="n">${v.steps.length}</span></h4><div class="list">${v.steps.map((s) => `<div class="item" data-vact="jump" data-i="${s.index}"><span>${KIND_ICON[s.kind]}</span><span class="t">${esc(s.title)} <span class="muted mono" style="font-size:10px">${esc(s.operation)}</span></span><span class="r">${CONF_ICON[s.confidenceLabel]}</span></div>`).join('')}</div></div>
    ${v.objects.length ? `<div class="section"><h4>Cargo objects <span class="n">${v.objects.length}</span></h4><div class="field-list">${v.objects.map((o) => `<span>📦 ${esc(o.name)}</span>`).join('')}</div></div>` : ''}
    ${renderPassport(v, false)}`;
}

function fieldList(items: string[], cls: string, prefix: string) {
  return items.map((f) => `<div><span class="${cls}">${prefix}</span> ${esc(f)}</div>`).join('');
}

function renderStep(v: Voyage, i: number): string {
  const s = v.steps[i];
  const next = v.steps[i + 1];
  const carried = v.fields.filter((f) => f.events.some((e) => e.step === i && e.kind === 'passed')).map((f) => f.name);
  const stored = v.fields.filter((f) => f.events.some((e) => e.step === i && e.kind === 'stored')).map((f) => `${f.name} → ${f.events.find((e) => e.step === i && e.kind === 'stored')?.detail ?? ''}`);
  const values = (names: string[]) => names.map((n) => { const f = v.fields.find((x) => x.name === n); const ev = f?.events.find((e) => e.step === i); return `${n}${f ? ` <span class="muted">${esc(ev?.detail ?? f.exampleValue)}</span>` : ''}`; });
  return `<div class="crumbs"><a data-vact="back">← World map</a> › <a data-vact="details">${v.icon} ${esc(v.name)}</a></div>
    <div class="step-card">
      <div class="hdr"><span>STEP ${i + 1} / ${v.steps.length}</span><span>${confBadge(s.confidenceLabel, s.confidence)}</span></div>
      <h3>${KIND_ICON[s.kind]} ${esc(s.title)}</h3>
      <div class="op">${esc(s.operation)}${s.roomName ? ` <span class="muted">· ${esc(s.roomName)}${s.floorIndex !== undefined ? ` · floor ${s.floorIndex + 1}` : ''}</span>` : ''}</div>
      ${s.transport ? `<div class="muted" style="font-size:11px">${roadIcon(s.transport.type)} arrived via <b>${esc(s.transport.label)}</b> (${esc(s.transport.protocol)})</div>` : ''}
      <div class="grid">
        <div class="box"><div class="lab">INPUT</div><div class="val">${s.input ? `📦 ${esc(s.input)}` : '<span class="muted">—</span>'}${s.fieldsRead.length ? `<div class="muted" style="white-space:normal">reads: ${esc(s.fieldsRead.slice(0, 8).join(', '))}${s.fieldsRead.length > 8 ? '…' : ''}</div>` : ''}</div></div>
        <div class="box"><div class="lab">OUTPUT</div><div class="val">${s.output ? `📦 ${esc(s.output)}` : '<span class="muted">—</span>'}</div></div>
        <div class="box"><div class="lab">GENERATED / CHANGED</div><div class="val">${s.fieldsCreated.length || s.fieldsChanged.length ? values(s.fieldsCreated).map((x) => `<div><span class="plus">+</span> ${x}</div>`).join('') + values(s.fieldsChanged).map((x) => `<div><span class="tilde">~</span> ${x}</div>`).join('') : '<span class="muted">nothing new</span>'}</div></div>
        <div class="box"><div class="lab">${s.kind === 'db' ? 'STORAGE' : 'CARRIED / CALLS'}</div><div class="val">${s.writes.length ? s.writes.map((w) => `<div><span class="r">WRITE</span> ${esc(w.table)} <span class="muted">(${w.columns.length} cols)</span></div>`).join('') : ''}${s.reads.length ? s.reads.map((r) => `<div><span class="r">READ</span> ${esc(r.table)}</div>`).join('') : ''}${stored.length ? stored.map((x) => `<div><span class="r">→</span> ${esc(x)}</div>`).join('') : ''}${carried.length && s.kind !== 'db' ? `<div class="muted">carries ${esc(carried.slice(0, 6).join(', '))}</div>` : ''}${s.calls.length ? s.calls.slice(0, 6).map((c) => `<div>↳ ${esc(c)}</div>`).join('') : ''}${!s.writes.length && !s.reads.length && !stored.length && !carried.length && !s.calls.length ? '<span class="muted">—</span>' : ''}</div></div>
      </div>
      ${s.source ? `<div class="muted" style="font-size:11px">SOURCE <a data-vact="source" data-file="${esc(s.source.file)}" data-from="${s.source.line ?? ''}" data-to="${s.source.endLine ?? s.source.line ?? ''}" style="color:var(--accent);cursor:pointer" class="mono">${esc(s.source.file)}${s.source.line ? ':' + s.source.line : ''}</a></div>` : ''}
      <div class="next">${next ? `NEXT → <b>${esc(next.title)}</b> <span class="mono">${esc(next.operation)}</span>` : 'This is the last stop.'}</div>
      <div class="actions"><button data-vact="prev" ${i === 0 ? 'disabled' : ''}>◀ Prev</button><button class="primary" data-vact="next">${next ? '▶ Continue' : '🏁 Finish'}</button><button data-vact="why">${store.selection?.kind === 'voyage' && store.selection.id === 'why' ? 'Hide evidence' : 'Why is this here?'}</button></div>
      ${store.selection?.kind === 'voyage' && store.selection.id === 'why' ? renderEvidence(s) : ''}
    </div>
    ${renderPassport(v, true, i)}`;
}

function renderEvidence(s: VoyageStep): string {
  return `<div class="evidence"><div class="ek">WHY IS THIS HERE? · detected from</div>${s.evidence.map((e: Evidence) => `<div style="margin-top:4px">${e.kind === 'ai' || e.kind === 'inferred' ? '<span class="conf-badge inferred">○ AI / inferred</span> ' : `<span class="conf-badge confirmed">● ${esc(e.kind)}</span> `}${esc(e.text)}${e.source ? ` <a data-vact="source" data-file="${esc(e.source.file)}" data-from="${e.source.line ?? ''}" data-to="${e.source.endLine ?? e.source.line ?? ''}">${esc(e.source.file.split('/').pop() ?? '')}:${e.source.line ?? ''}</a>` : ''}</div>`).join('')}</div>`;
}

export function renderPassport(v: Voyage, compact: boolean, upTo?: number): string {
  const fields = v.fields.filter((f) => upTo === undefined || f.events.some((e) => e.step <= upTo));
  if (!fields.length) return `<div class="passport"><div class="note">JOURNEY PASSPORT · EXAMPLE DATA</div><div class="muted">No data fields detected for this voyage yet.</div></div>`;
  const focus = store.fieldFocus;
  const where = (f: VoyageField) => {
    const parts: string[] = [];
    const created = f.events.find((e) => e.kind === 'created');
    const inp = f.events.find((e) => e.kind === 'input');
    const changed = f.events.filter((e) => e.kind === 'changed' && (upTo === undefined || e.step <= upTo));
    const storedEv = f.events.filter((e) => e.kind === 'stored' && (upTo === undefined || e.step <= upTo));
    if (created && (upTo === undefined || created.step <= upTo)) parts.push(`Created: <b>${esc(v.steps[created.step].title)}</b>`);
    else if (inp) parts.push(`Origin: <b>${esc(v.origin.kind === 'endpoint' ? 'API request' : v.origin.label)}</b>`);
    if (changed.length) parts.push(`Changed: <b>${esc([...new Set(changed.map((e) => v.steps[e.step].title))].join(', '))}</b>`);
    if (storedEv.length) parts.push(`Stored: <b>${esc([...new Set(storedEv.map((e) => e.detail ?? ''))].join(', '))}</b>`);
    return parts.join(' · ');
  };
  return `<div class="passport"><div class="note">📔 JOURNEY PASSPORT · <span title="${esc(v.dataNote)}">EXAMPLE DATA</span></div>
    ${fields
      .slice(0, compact ? 40 : 60)
      .map((f) => `<div class="fld ${focus === f.name ? 'active' : ''}" data-vact="field" data-name="${esc(f.name)}"><span class="n">${esc(f.name)}</span><span class="v">${esc(f.exampleValue)}</span><span class="w">${where(f)}</span>${focus === f.name ? renderFieldTimeline(v, f) : ''}</div>`)
      .join('')}
    <div class="muted" style="font-size:10px;margin-top:6px">${esc(v.dataNote)}</div></div>`;
}

function renderFieldTimeline(v: Voyage, f: VoyageField): string {
  const evs = f.events.filter((e) => e.kind !== 'read' || true);
  return `<div class="timeline" style="grid-column:1/-1">${evs.map((e) => `<div class="tl"><span class="k">${e.kind.toUpperCase()}${e.detail ? ' · ' + esc(e.detail) : ''}</span><div>${esc(v.steps[e.step].title)} <span class="muted mono" style="font-size:10px">${esc(v.steps[e.step].operation)}</span> <a data-vact="jump" data-i="${e.step}" style="color:var(--accent);cursor:pointer;font-size:10px">go →</a></div></div>`).join('')}
    <div class="muted" style="font-size:10px">Where did <b>${esc(f.name)}</b> travel? ${esc(f.buildingIds.map((id) => store.building(id)?.name ?? id).join(' → '))}</div></div>`;
}

function renderComplete(v: Voyage): string {
  return `<div class="crumbs"><a data-vact="back">← World map</a> › <a data-vact="details">${v.icon} ${esc(v.name)}</a></div>
    <div class="done-card"><h2>✓ VOYAGE COMPLETE</h2><div class="muted">${esc(v.name)} · ${esc(v.origin.label)} → ${esc(v.destination)}</div>
      <div class="stats" style="margin-top:12px"><div class="stat"><b>${v.stats.stops}</b><span>stops</span></div><div class="stat"><b>${v.stats.routes}</b><span>routes</span></div><div class="stat"><b>${v.stats.objectsChanged}</b><span>objects changed</span></div><div class="stat"><b>${v.stats.fieldsCreated}</b><span>fields created</span></div><div class="stat"><b>${v.stats.dbWrites}</b><span>database writes</span></div><div class="stat"><b>${v.stats.services}</b><span>buildings visited</span></div></div>
      <div class="actions" style="justify-content:center"><button class="primary" data-vact="restart">↻ Replay</button><button data-vact="details">Itinerary</button><button data-vact="close">✕ End voyage</button></div>
    </div>
    <div class="muted" style="margin:10px 0 0;font-size:12px">Click a field below to see where it travelled — the world highlights its path.</div>
    ${renderPassport(v, false)}`;
}

// ---------------------------------------------------------------- click handling (delegated from the inspector body)
export function handleVoyageAction(el: HTMLElement, player: VoyagePlayer, actions: { back(): void; focusBuilding(id: string): void; highlightBuildings(ids: string[] | null): void }): boolean {
  const act = el.dataset.vact;
  if (!act) return false;
  const v = store.voyage;
  switch (act) {
    case 'start':
      if (v) player.start(v);
      break;
    case 'restart':
      player.restart();
      break;
    case 'next':
      player.next();
      break;
    case 'prev':
      player.prev();
      break;
    case 'jump':
      if (store.voyageStep < 0 && v) player.start(v);
      player.jumpTo(Number(el.dataset.i));
      break;
    case 'why':
      store.select(store.selection?.kind === 'voyage' && store.selection.id === 'why' ? undefined : { kind: 'voyage', id: 'why' });
      break;
    case 'details':
      store.voyageStep = -1;
      store.voyageDone = false;
      store.playing = false;
      player.stop();
      store.emit('voyage');
      break;
    case 'close':
      player.stop();
      store.setVoyage(undefined);
      actions.highlightBuildings(null);
      break;
    case 'back':
      player.stop();
      store.setVoyage(undefined);
      actions.highlightBuildings(null);
      actions.back();
      break;
    case 'field': {
      const name = el.dataset.name!;
      store.fieldFocus = store.fieldFocus === name ? undefined : name;
      const f = v?.fields.find((x) => x.name === store.fieldFocus);
      actions.highlightBuildings(f ? f.buildingIds : null);
      store.emit('voyage');
      break;
    }
    case 'source':
      showSource(el.dataset.file!, Number(el.dataset.from || 0) || undefined, Number(el.dataset.to || 0) || undefined);
      break;
  }
  return true;
}

// ---------------------------------------------------------------- Player bar
export class PlayerBar {
  private el: HTMLElement;
  constructor(private player: VoyagePlayer) {
    this.el = document.createElement('div');
    this.el.id = 'player';
    this.el.classList.add('hidden');
    document.getElementById('viewport')!.appendChild(this.el);
    store.on('voyage', () => this.render());
    store.on('world', () => this.render());
    this.el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('[data-pact]') as HTMLElement | null;
      if (!b) return;
      const a = b.dataset.pact!;
      if (a === 'play') store.playing ? player.pause() : player.play();
      else if (a === 'next') player.next();
      else if (a === 'prev') player.prev();
      else if (a === 'restart') player.restart();
      else if (a === 'follow') { store.follow = !store.follow; store.emit('voyage'); }
      else if (a === 'close') { player.stop(); store.setVoyage(undefined); }
      else if (a === 'dot') player.jumpTo(Number(b.dataset.i));
    });
    this.el.addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      if (sel.dataset.pact === 'speed') { store.speed = Number(sel.value); store.emit('voyage'); }
    });
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || !store.voyage || store.voyageStep < 0) return;
      if (e.code === 'Space') { e.preventDefault(); store.playing ? player.pause() : player.play(); }
      if (e.key === 'ArrowRight' || e.key === ']') player.next();
      if (e.key === 'ArrowLeft' || e.key === '[') player.prev();
    });
  }
  render() {
    const v = store.voyage;
    if (!v || store.voyageStep < 0) { this.el.classList.add('hidden'); return; }
    this.el.classList.remove('hidden');
    const i = store.voyageStep;
    const n = v.steps.length;
    const dots = v.steps.map((s, k) => `${k > 0 ? `<span class="seg ${k <= i ? 'done' : ''}"></span>` : ''}<span class="dot ${k < i ? 'done' : k === i ? 'cur' : ''}" data-pact="dot" data-i="${k}" title="${esc(s.title)} · ${esc(s.operation)}"></span>`).join('');
    this.el.innerHTML = `<div class="row1">
      <button data-pact="restart" title="Restart">↻</button>
      <button data-pact="prev" title="Previous stop (←)">◀</button>
      <button class="primary" data-pact="play" title="Play / pause (space)">${store.voyageDone ? '↻ Replay' : store.playing ? '⏸ Pause' : '▶ Play'}</button>
      <button data-pact="next" title="Next stop (→)">▶│</button>
      <span class="title">${v.icon} ${esc(v.name)}<span class="sub">${store.voyageDone ? 'complete' : `Stop ${i + 1} / ${n} · ${esc(v.steps[i].title)}`}</span></span>
      <select data-pact="speed" title="Speed">${[0.5, 1, 2, 4].map((s) => `<option value="${s}" ${s === store.speed ? 'selected' : ''}>${s}x</option>`).join('')}</select>
      <button class="follow ${store.follow ? 'on' : ''}" data-pact="follow" title="Camera follows the cargo (drag to take control)">${store.follow ? '🎥 Following' : '🎥 Take control'}</button>
      <button data-pact="close" title="End voyage">✕</button>
    </div><div class="steps">${dots}</div>`;
  }
}
