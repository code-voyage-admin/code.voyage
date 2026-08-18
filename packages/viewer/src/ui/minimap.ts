/** Mini-map (top-right): districts, buildings, camera, voyage route. Click to fly. */
import * as THREE from 'three';
import { store } from '../state';
import type { Viewer } from '../scene/viewer';

const KIND_COLOR: Record<string, string> = { backend: '#9aa5b1', engine: '#c9a36b', worker: '#b8955e', frontend: '#f0c674', gateway: '#d9d2c5', library: '#a8b8a0', database: '#3f8fd6', broker: '#7c6f64', external: '#5a6270' };

export class MiniMap {
  private el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private frame = 0;
  private scale = 1;
  private ox = 0;
  private oz = 0;
  avatar: () => string = () => '🧭';
  others: () => { name: string; avatar: string; x: number; z: number }[] = () => [];
  render?: () => void;
  constructor(private viewer: Viewer) {
    this.el = document.createElement('div');
    this.el.id = 'minimap';
    this.el.title = 'World map — click to fly there';
    this.canvas = document.createElement('canvas');
    this.canvas.width = 380;
    this.canvas.height = 280;
    this.el.appendChild(this.canvas);
    document.getElementById('viewport')!.appendChild(this.el);
    this.ctx = this.canvas.getContext('2d')!;
    this.el.addEventListener('click', (e) => {
      const r = this.el.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * this.canvas.width;
      const py = ((e.clientY - r.top) / r.height) * this.canvas.height;
      const x = (px - this.ox) / this.scale;
      const z = (py - this.oz) / this.scale;
      // nearest building within 12 units → focus it, else fly to point
      const b = store.world?.buildings.filter((b) => !store.district(b.districtId)?.outside).sort((a, c) => Math.hypot(a.position.x - x, a.position.z - z) - Math.hypot(c.position.x - x, c.position.z - z))[0];
      if (b && Math.hypot(b.position.x - x, b.position.z - z) < 12) {
        store.select({ kind: 'building', id: b.id });
        viewer.focusBuilding(b);
      } else viewer.focus(new THREE.Vector3(x, 0, z), new THREE.Vector3(x + 20, 45, z + 60), 800);
    });
    store.on('world', () => this.fit());
    store.on('inside', () => (this.el.style.display = store.inside ? 'none' : ''));
  }
  private fit() {
    const w = store.world;
    if (!w) return;
    const ds = w.districts.filter((d) => !d.outside);
    const minX = Math.min(...ds.map((d) => d.rect.x)) - 8;
    const maxX = Math.max(...ds.map((d) => d.rect.x + d.rect.w)) + 8;
    const minZ = Math.min(...ds.map((d) => d.rect.z)) - 8;
    const maxZ = Math.max(...ds.map((d) => d.rect.z + d.rect.d)) + 8;
    this.scale = Math.min(this.canvas.width / (maxX - minX), this.canvas.height / (maxZ - minZ));
    this.ox = -minX * this.scale + (this.canvas.width - (maxX - minX) * this.scale) / 2;
    this.oz = -minZ * this.scale + (this.canvas.height - (maxZ - minZ) * this.scale) / 2;
  }
  update() {
    if (++this.frame % 6 !== 0) return;
    const w = store.world;
    if (!w || store.inside) return;
    const c = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    c.clearRect(0, 0, W, H);
    const X = (x: number) => x * this.scale + this.ox;
    const Z = (z: number) => z * this.scale + this.oz;
    for (const d of w.districts) {
      if (d.outside) continue;
      c.fillStyle = d.color + '33';
      c.strokeStyle = d.color + '88';
      c.lineWidth = 1;
      c.fillRect(X(d.rect.x), Z(d.rect.z), d.rect.w * this.scale, d.rect.d * this.scale);
      c.strokeRect(X(d.rect.x), Z(d.rect.z), d.rect.w * this.scale, d.rect.d * this.scale);
      c.fillStyle = '#c9d4e0';
      c.font = '10px sans-serif';
      c.fillText(d.name.toUpperCase(), X(d.rect.x) + 3, Z(d.rect.z) + 11);
    }
    const v = store.voyage;
    const active = v && store.voyageStep >= 0;
    const vb = new Set(v?.buildingIds ?? []);
    // routes
    for (const r of w.roads) {
      const a = store.building(r.from)!;
      const b = store.building(r.to)!;
      if (a.kind === 'external' || b.kind === 'external') continue;
      const inV = v ? v.roadIds.includes(r.id) : false;
      c.strokeStyle = active ? (inV ? '#ffc14a' : '#243044') : '#3a4658';
      c.lineWidth = inV ? 2 : 1;
      c.beginPath();
      c.moveTo(X(a.position.x), Z(a.position.z));
      c.lineTo(X(b.position.x), Z(b.position.z));
      c.stroke();
    }
    // buildings
    const cur = active ? v!.steps[store.voyageStep].buildingId : undefined;
    for (const b of w.buildings) {
      if (b.kind === 'external') continue;
      const s = Math.max(3, Math.min(b.size.w, b.size.d) * this.scale * 0.6);
      c.fillStyle = active && !vb.has(b.id) ? '#2a3646' : (KIND_COLOR[b.kind] ?? '#999');
      if (b.status === 'isolated') c.fillStyle = '#7a5230';
      c.fillRect(X(b.position.x) - s / 2, Z(b.position.z) - s / 2, s, s);
      if (b.id === cur) {
        c.strokeStyle = `rgba(255,255,255,${0.5 + 0.5 * Math.sin(performance.now() / 150)})`;
        c.lineWidth = 2;
        c.strokeRect(X(b.position.x) - s / 2 - 3, Z(b.position.z) - s / 2 - 3, s + 6, s + 6);
      }
      if (store.selection?.kind === 'building' && store.selection.id === b.id) {
        c.strokeStyle = '#6ea8ff';
        c.lineWidth = 2;
        c.strokeRect(X(b.position.x) - s / 2 - 2, Z(b.position.z) - s / 2 - 2, s + 4, s + 4);
      }
    }
    // camera ("YOU")
    const cam = this.viewer.camera.position;
    const t = this.viewer.orbit.target;
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(X(cam.x), Z(cam.z), 3.5, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,.5)';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(X(cam.x), Z(cam.z));
    c.lineTo(X(t.x), Z(t.z));
    c.stroke();
    c.font = '11px sans-serif';
    c.fillText(`${this.avatar()} YOU`, X(cam.x) + 5, Z(cam.z) + 4);
    // other travellers
    for (const o of this.others()) {
      c.fillStyle = '#9fc3ff';
      c.beginPath();
      c.arc(X(o.x), Z(o.z), 3, 0, Math.PI * 2);
      c.fill();
      c.fillText(`${o.avatar} ${o.name}`, X(o.x) + 5, Z(o.z) + 4);
    }
  }
}
