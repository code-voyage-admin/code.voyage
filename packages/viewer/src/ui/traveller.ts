/**
 * Traveller identity (custom avatar), presence (lightweight multiplayer — everyone connected to the
 * same engine sees each other in the world and on the mini-map) and achievements (gamification).
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { store } from '../state';
import type { Viewer } from '../scene/viewer';
import { esc } from './inspector';

export const AVATARS = ['🧭', '⛵', '🚀', '🦊', '🐙', '🦉', '🐬', '🧑‍🚀', '🕵️', '🧙', '🐉', '🛸'];

export interface Profile {
  id: string;
  name: string;
  avatar: string;
}

export function loadProfile(): Profile {
  const saved = localStorage.getItem('voyage:profile');
  if (saved) {
    try {
      return JSON.parse(saved);
    } catch { /* ignore */ }
  }
  const p: Profile = { id: Math.random().toString(36).slice(2, 10), name: `Traveller ${Math.floor(Math.random() * 900 + 100)}`, avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)] };
  localStorage.setItem('voyage:profile', JSON.stringify(p));
  return p;
}

// ------------------------------------------------------------ achievements
export interface Achievement {
  id: string;
  icon: string;
  title: string;
  desc: string;
  xp: number;
}
export const ACHIEVEMENTS: Achievement[] = [
  { id: 'arrive', icon: '🌍', title: 'Landfall', desc: 'Load your first world', xp: 10 },
  { id: 'first-visit', icon: '🚪', title: 'Come on in', desc: 'Visit a building', xp: 15 },
  { id: 'explorer', icon: '🧭', title: 'On foot', desc: 'Switch to Explore mode', xp: 15 },
  { id: 'first-voyage', icon: '⛵', title: 'Bon voyage', desc: 'Start a voyage', xp: 20 },
  { id: 'voyage-complete', icon: '🏁', title: 'Follow the flow', desc: 'Complete a voyage', xp: 40 },
  { id: 'lonely', icon: '🏝', title: 'Island hopper', desc: 'Find a lonely island', xp: 20 },
  { id: 'route', icon: '🛣', title: 'Road scholar', desc: 'Follow a route and read its evidence', xp: 15 },
  { id: 'blueprint', icon: '📐', title: 'Archivist', desc: 'Open a blueprint', xp: 15 },
  { id: 'code', icon: '👀', title: 'Down to the metal', desc: 'View source code from the world', xp: 20 },
  { id: 'ask', icon: '🔮', title: 'Oracle', desc: 'Ask the World a question', xp: 20 },
  { id: 'teleport', icon: '⚡', title: 'Blink', desc: 'Teleport with search', xp: 10 },
  { id: 'field', icon: '🧬', title: 'Data detective', desc: 'Trace a field through the Journey Passport', xp: 30 },
  { id: 'five-buildings', icon: '🏙', title: 'City tour', desc: 'Visit 5 different buildings', xp: 30 },
  { id: 'all-suggested', icon: '🗺', title: 'Cartographer', desc: 'Complete every suggested voyage', xp: 100 },
  { id: 'night', icon: '🌙', title: 'Night owl', desc: 'See the world at night', xp: 10 },
];

export class Achievements {
  unlocked = new Set<string>();
  visited = new Set<string>();
  completedVoyages = new Set<string>();
  private btn: HTMLButtonElement;
  private pop: HTMLElement;
  constructor() {
    try {
      const j = JSON.parse(localStorage.getItem('voyage:achievements') ?? '{}');
      this.unlocked = new Set(j.unlocked ?? []);
      this.visited = new Set(j.visited ?? []);
      this.completedVoyages = new Set(j.completed ?? []);
    } catch { /* ignore */ }
    this.btn = document.createElement('button');
    this.btn.className = 'ghost';
    this.btn.title = 'Achievements';
    document.querySelector('#topbar .controls')!.insertBefore(this.btn, document.getElementById('btn-connect'));
    this.pop = document.createElement('div');
    this.pop.id = 'achievements-pop';
    this.pop.classList.add('hidden');
    document.getElementById('viewport')!.appendChild(this.pop);
    this.btn.addEventListener('click', () => {
      this.pop.classList.toggle('hidden');
      this.render();
    });
    this.updateBtn();
    // hooks
    store.on('world', () => this.unlock('arrive'));
    store.on('inside', () => {
      if (store.inside) {
        this.unlock('first-visit');
        this.visited.add(store.inside.id);
        if (this.visited.size >= 5) this.unlock('five-buildings');
        this.save();
      }
    });
    store.on('mode', () => store.mode === 'walk' && this.unlock('explorer'));
    store.on('selection', () => {
      const sel = store.selection;
      if (!sel) return;
      if (sel.kind === 'building' && store.building(sel.id)?.status === 'isolated') this.unlock('lonely');
      if (sel.kind === 'road') this.unlock('route');
    });
    store.on('voyage', () => {
      if (store.voyage && store.voyageStep >= 0) this.unlock('first-voyage');
      if (store.voyage && store.voyageDone) {
        this.unlock('voyage-complete');
        this.completedVoyages.add(store.voyage.id);
        const suggested = store.world?.voyages.filter((v) => v.suggested).map((v) => v.id) ?? [];
        if (suggested.length && suggested.every((id) => this.completedVoyages.has(id))) this.unlock('all-suggested');
        this.save();
      }
      if (store.fieldFocus) this.unlock('field');
    });
  }
  private save() {
    localStorage.setItem('voyage:achievements', JSON.stringify({ unlocked: [...this.unlocked], visited: [...this.visited], completed: [...this.completedVoyages] }));
  }
  get xp() {
    return ACHIEVEMENTS.filter((a) => this.unlocked.has(a.id)).reduce((s, a) => s + a.xp, 0);
  }
  get level() {
    return 1 + Math.floor(this.xp / 100);
  }
  private updateBtn() {
    this.btn.textContent = `🏅 ${this.unlocked.size}/${ACHIEVEMENTS.length} · Lv ${this.level}`;
  }
  unlock(id: string) {
    if (this.unlocked.has(id)) return;
    const a = ACHIEVEMENTS.find((x) => x.id === id);
    if (!a) return;
    this.unlocked.add(id);
    this.save();
    this.updateBtn();
    const t = document.createElement('div');
    t.className = 'toast';
    t.innerHTML = `<b>${a.icon} Achievement unlocked</b><span>${esc(a.title)} — ${esc(a.desc)} · +${a.xp} XP</span>`;
    document.getElementById('viewport')!.appendChild(t);
    setTimeout(() => t.classList.add('show'), 20);
    setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 500); }, 3800);
    if (!this.pop.classList.contains('hidden')) this.render();
  }
  render() {
    this.pop.innerHTML = `<div class="panel-title" style="margin:0 0 6px;display:flex;justify-content:space-between">ACHIEVEMENTS · Level ${this.level} · ${this.xp} XP <a data-close style="cursor:pointer;color:var(--muted)">✕</a></div>
      <div class="ach-list">${ACHIEVEMENTS.map((a) => `<div class="ach ${this.unlocked.has(a.id) ? 'on' : ''}"><span class="ico">${a.icon}</span><div><b>${esc(a.title)}</b><span>${esc(a.desc)}</span></div><em>+${a.xp}</em></div>`).join('')}</div>`;
    this.pop.querySelector('[data-close]')!.addEventListener('click', () => this.pop.classList.add('hidden'));
  }
}

// ------------------------------------------------------------ presence
interface Traveller {
  id: string;
  name: string;
  avatar: string;
  x: number;
  y: number;
  z: number;
  voyage?: string;
  inside?: string;
}
export class Presence {
  others = new Map<string, Traveller>();
  private markers = new Map<string, CSS2DObject>();
  private group = new THREE.Group();
  private es?: EventSource;
  private timer?: number;
  constructor(private viewer: Viewer, public profile: Profile) {
    viewer.worldScene.add(this.group);
    this.connect();
    this.timer = window.setInterval(() => this.push(), 1200);
    window.addEventListener('beforeunload', () => this.es?.close());
  }
  private connect() {
    try {
      this.es = new EventSource('/api/presence/stream');
      this.es.addEventListener('presence', (e) => {
        const list = JSON.parse((e as MessageEvent).data) as Traveller[];
        this.others.clear();
        for (const t of list) if (t.id !== this.profile.id) this.others.set(t.id, t);
        this.sync();
      });
      this.es.onerror = () => { this.es?.close(); setTimeout(() => this.connect(), 5000); };
    } catch { /* offline */ }
  }
  private push() {
    if (!store.world) return;
    const p = this.viewer.camera.position;
    fetch('/api/presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: this.profile.id, name: this.profile.name, avatar: this.profile.avatar, x: p.x, y: p.y, z: p.z, voyage: store.voyage?.name, inside: store.inside?.name }) }).catch(() => {});
  }
  private sync() {
    for (const [id, m] of this.markers) if (!this.others.has(id)) { m.element.remove(); this.group.remove(m); this.markers.delete(id); }
    for (const t of this.others.values()) {
      let m = this.markers.get(t.id);
      if (!m) {
        const el = document.createElement('div');
        el.className = 'lbl traveller';
        m = new CSS2DObject(el);
        m.center.set(0.5, 1);
        this.group.add(m);
        this.markers.set(t.id, m);
      }
      m.element.innerHTML = `<span class="av">${esc(t.avatar)}</span> ${esc(t.name)}<span class="sub">${t.inside ? `inside ${esc(t.inside)}` : t.voyage ? `on ${esc(t.voyage)}` : 'exploring'}</span>`;
      m.position.set(t.x, Math.max(2, Math.min(t.y, 40)), t.z);
    }
    document.getElementById('travellers-count')!.textContent = this.others.size ? `👥 ${this.others.size + 1} travellers` : '';
    this.group.visible = !store.inside;
  }
}
