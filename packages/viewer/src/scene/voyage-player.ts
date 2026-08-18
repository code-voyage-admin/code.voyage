/**
 * Voyage Player — makes the world move.
 * A glowing Cargo travels along the voyage steps; visited routes light up; the camera follows.
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { store } from '../state';
import type { Building, Voyage, VoyageStep } from '../types';
import type { Viewer } from './viewer';
import { makeTrain } from './trains';

const DWELL_MS = 2200; // pause at each stop when playing
const MIN_TRAVEL_MS = 700;
const MAX_TRAVEL_MS = 2600;

interface Leg {
  from: THREE.Vector3;
  to: THREE.Vector3;
  mid?: THREE.Vector3; // arc control point
}

export class VoyagePlayer {
  private root = new THREE.Group();
  private cargo: THREE.Mesh;
  private glow: THREE.PointLight;
  private label: CSS2DObject;
  private trail = new THREE.Group();
  private stopMarkers = new THREE.Group();
  private voyage?: Voyage;
  private positions: THREE.Vector3[] = [];
  private phase: 'idle' | 'travel' | 'dwell' = 'idle';
  private leg?: Leg;
  private legStart = 0;
  private legDur = 0;
  private dwellStart = 0;
  private targetStep = 0;
  private pulse = 0;
  /** shipment vehicle the cargo rides on railway / logistics legs */
  private vehicle?: THREE.Group;
  /** ghost cargos for fan-out branches (several consumers of one shipment, several calls from one function) */
  private ghosts: { mesh: THREE.Mesh; leg: Leg; start: number; dur: number; label: CSS2DObject }[] = [];
  onArrive?: (step: number) => void;
  onComplete?: () => void;

  constructor(private viewer: Viewer) {
    const geo = new THREE.SphereGeometry(0.9, 24, 18);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffd36e, emissive: 0xffb020, emissiveIntensity: 1.4, roughness: 0.3, metalness: 0.2 });
    this.cargo = new THREE.Mesh(geo, mat);
    this.cargo.castShadow = true;
    const halo = new THREE.Mesh(new THREE.SphereGeometry(1.5, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffc94a, transparent: true, opacity: 0.18, depthWrite: false }));
    this.cargo.add(halo);
    this.glow = new THREE.PointLight(0xffc14a, 40, 26, 2);
    this.cargo.add(this.glow);
    const el = document.createElement('div');
    el.className = 'lbl cargo';
    this.label = new CSS2DObject(el);
    this.label.center.set(0.5, 1.4);
    this.cargo.add(this.label);
    this.root.add(this.cargo, this.trail, this.stopMarkers);
    this.root.visible = false;
    viewer.worldScene.add(this.root);
    viewer.onUserCameraInput = () => {
      if (store.voyage && store.follow && this.phase !== 'idle') {
        store.follow = false;
        store.emit('voyage');
      }
    };
  }

  // ------------------------------------------------------------ lifecycle
  start(v: Voyage) {
    this.stop();
    this.voyage = v;
    this.positions = v.steps.map((s) => this.stepPosition(v, s));
    this.root.visible = true;
    this.cargo.position.copy(this.positions[0]);
    this.label.element.innerHTML = this.cargoLabel(v, 0);
    this.viewer.highlightOverride = { buildings: new Set(v.buildingIds), roads: new Set(v.roadIds), current: v.steps[0].buildingId };
    this.viewer.refreshHighlight();
    // stop markers
    v.steps.forEach((s, i) => {
      const p = this.positions[i];
      const m = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.25, 24), new THREE.MeshBasicMaterial({ color: 0xffc14a, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
      m.rotation.x = -Math.PI / 2;
      m.position.set(p.x, 0.15, p.z);
      m.userData.stepIndex = i;
      this.stopMarkers.add(m);
    });
    store.setVoyageStep(0, false);
    if (store.follow) this.cameraArrive(0, true);
    this.phase = 'dwell';
    this.dwellStart = performance.now();
    this.onArrive?.(0);
  }
  stop() {
    this.voyage = undefined;
    this.phase = 'idle';
    this.removeVehicle();
    this.clearGhosts();
    this.leg = undefined;
    this.root.visible = false;
    this.clearGroup(this.trail);
    this.clearGroup(this.stopMarkers);
    this.viewer.highlightOverride = null;
    this.viewer.refreshHighlight();
    for (const l of this.viewer.world?.labels.values() ?? []) l.element.classList.remove('current');
  }
  private clearGroup(g: THREE.Group) {
    while (g.children.length) {
      const c = g.children[0];
      g.remove(c);
      (c as THREE.Mesh).geometry?.dispose?.();
    }
  }

  // ------------------------------------------------------------ controls
  play() {
    if (!this.voyage) return;
    if (store.voyageDone) this.restart();
    store.setPlaying(true);
    if (this.phase === 'idle' || this.phase === 'dwell') this.advance();
  }
  pause() {
    store.setPlaying(false);
  }
  restart() {
    if (!this.voyage) return;
    const v = this.voyage;
    this.start(v);
  }
  next() {
    if (!this.voyage) return;
    if (store.voyageDone) return;
    store.setPlaying(false);
    if (this.phase === 'travel') this.arrive(this.targetStep); // finish the current leg first
    this.advance(true);
  }
  prev() {
    if (!this.voyage) return;
    const i = Math.max(0, store.voyageStep - 1);
    this.jumpTo(i);
  }
  jumpTo(i: number) {
    if (!this.voyage) return;
    store.setPlaying(false);
    this.leg = undefined;
    this.phase = 'dwell';
    this.dwellStart = performance.now();
    this.cargo.position.copy(this.positions[i]);
    this.rebuildTrail(i);
    store.voyageDone = false;
    store.setVoyageStep(i, false);
    this.updateCurrent(i);
    if (store.follow) this.cameraArrive(i, true);
    this.onArrive?.(i);
  }
  private advance(manual = false) {
    if (!this.voyage) return;
    const cur = store.voyageStep;
    if (cur >= this.voyage.steps.length - 1) {
      store.setDone();
      this.cameraOverview();
      this.onComplete?.();
      return;
    }
    const nextIdx = cur + 1;
    const step = this.voyage.steps[nextIdx];
    const fromIdx = step.parent ?? cur;
    // travel from the parent stop (branching) — but if we are already elsewhere, first "return" instantly
    const from = this.positions[fromIdx].clone();
    const to = this.positions[nextIdx].clone();
    const dist = from.distanceTo(to);
    const sameBuilding = step.buildingId === this.voyage.steps[fromIdx].buildingId;
    const mid = sameBuilding ? undefined : new THREE.Vector3((from.x + to.x) / 2, Math.max(from.y, to.y) + Math.min(14, 3 + dist * 0.12), (from.z + to.z) / 2);
    this.leg = { from, to, mid };
    this.legStart = performance.now();
    const base = THREE.MathUtils.clamp(dist * 45, MIN_TRAVEL_MS, MAX_TRAVEL_MS);
    this.legDur = (manual ? Math.min(base, 900) : base) / store.speed;
    this.targetStep = nextIdx;
    this.phase = 'travel';
    this.cargo.position.copy(from);
    // ride a train / truck when the leg is a shipment
    this.removeVehicle();
    if (step.transport?.type === 'railway' || step.transport?.type === 'logistics') {
      this.vehicle = makeTrain(step.transport.type);
      this.root.add(this.vehicle);
    }
    // fan-out: other branches leaving the same parent travel at the same time as ghost cargos
    this.clearGhosts();
    const siblings = this.voyage.steps.map((s, i) => ({ s, i })).filter(({ s, i }) => i > nextIdx && (s.parent ?? i - 1) === fromIdx && s.buildingId !== this.voyage!.steps[fromIdx].buildingId);
    for (const { s: sib, i } of siblings.slice(0, 4)) {
      const gto = this.positions[i].clone();
      const gd = from.distanceTo(gto);
      const gmid = new THREE.Vector3((from.x + gto.x) / 2, Math.max(from.y, gto.y) + Math.min(14, 3 + gd * 0.12), (from.z + gto.z) / 2);
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.7, 16, 12), new THREE.MeshStandardMaterial({ color: 0xffd36e, emissive: 0xffb020, emissiveIntensity: 1, transparent: true, opacity: 0.75 }));
      const el = document.createElement('div');
      el.className = 'lbl cargo ghost';
      el.textContent = `📦 → ${sib.title}`;
      const label = new CSS2DObject(el);
      label.center.set(0.5, 1.4);
      mesh.add(label);
      mesh.position.copy(from);
      this.root.add(mesh);
      this.ghosts.push({ mesh, leg: { from: from.clone(), to: gto, mid: gmid }, start: performance.now(), dur: THREE.MathUtils.clamp(gd * 45, MIN_TRAVEL_MS, MAX_TRAVEL_MS) / store.speed, label });
    }
    if (store.follow) this.cameraTravel(fromIdx, nextIdx);
  }
  private removeVehicle() {
    if (this.vehicle) {
      this.root.remove(this.vehicle);
      this.vehicle = undefined;
    }
  }
  private clearGhosts() {
    for (const g of this.ghosts) {
      g.label.element.remove();
      this.root.remove(g.mesh);
    }
    this.ghosts = [];
  }

  // ------------------------------------------------------------ per frame
  update(now: number, dt: number) {
    if (!this.voyage || this.phase === 'idle') return;
    this.pulse += dt * 4;
    const s = 1 + Math.sin(this.pulse) * 0.08;
    this.cargo.scale.setScalar(s);
    (this.cargo.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.2 + Math.sin(this.pulse * 1.3) * 0.4;
    if (this.phase === 'travel' && this.leg) {
      const t = Math.min(1, (now - this.legStart) / this.legDur);
      const k = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const p = this.legPoint(this.leg, k);
      this.cargo.position.copy(p);
      if (this.vehicle) {
        const ahead = this.legPoint(this.leg, Math.min(1, k + 0.02));
        this.vehicle.position.set(p.x, 0.15, p.z);
        this.vehicle.lookAt(ahead.x, 0.15, ahead.z);
        this.cargo.position.y = Math.max(p.y, 1.6);
      }
      if (store.follow) this.cameraFollowCargo(p);
      if (t >= 1) {
        this.arrive(this.targetStep);
      }
    }
    // ghost cargos (fan-out branches)
    for (const g of this.ghosts) {
      const gt = Math.min(1, (now - g.start) / g.dur);
      const gk = gt < 0.5 ? 2 * gt * gt : 1 - Math.pow(-2 * gt + 2, 2) / 2;
      g.mesh.position.copy(this.legPoint(g.leg, gk));
      (g.mesh.material as THREE.MeshStandardMaterial).opacity = gt < 0.85 ? 0.75 : 0.75 * (1 - (gt - 0.85) / 0.15);
      g.label.element.style.opacity = String(gt < 0.85 ? 1 : 1 - (gt - 0.85) / 0.15);
    }
    if (this.ghosts.length && this.ghosts.every((g) => now - g.start > g.dur + 400)) this.clearGhosts();
    if (this.phase === 'dwell' && store.playing) {
      const dwell = DWELL_MS / store.speed;
      if (now - this.dwellStart > dwell) this.advance();
    }
  }
  private legPoint(leg: Leg, k: number): THREE.Vector3 {
    if (!leg.mid) return leg.from.clone().lerp(leg.to, k);
    const a = leg.from.clone().lerp(leg.mid, k);
    const b = leg.mid.clone().lerp(leg.to, k);
    return a.lerp(b, k);
  }
  private arrive(i: number) {
    if (!this.voyage) return;
    this.removeVehicle();
    this.phase = 'dwell';
    this.dwellStart = performance.now();
    this.leg = undefined;
    this.cargo.position.copy(this.positions[i]);
    this.addTrailSegment(i);
    store.setVoyageStep(i, store.playing);
    this.updateCurrent(i);
    if (store.follow) this.cameraArrive(i);
    this.onArrive?.(i);
    if (i === this.voyage.steps.length - 1) {
      // last stop: complete after dwell when playing; when stepping manually, complete immediately
      if (!store.playing) {
        store.setDone();
        this.cameraOverview();
        this.onComplete?.();
      }
    }
  }
  private updateCurrent(i: number) {
    if (!this.voyage) return;
    const step = this.voyage.steps[i];
    this.label.element.innerHTML = this.cargoLabel(this.voyage, i);
    if (this.viewer.highlightOverride) this.viewer.highlightOverride.current = step.buildingId;
    this.viewer.refreshHighlight();
    this.stopMarkers.children.forEach((m, k) => {
      const mat = (m as THREE.Mesh).material as THREE.MeshBasicMaterial;
      mat.opacity = k === i ? 0.95 : k < i ? 0.55 : 0.25;
      mat.color.set(k === i ? 0xffffff : 0xffc14a);
    });
  }

  // ------------------------------------------------------------ trail
  private addTrailSegment(i: number) {
    if (!this.voyage) return;
    const step = this.voyage.steps[i];
    if (step.parent === null) return;
    const from = this.positions[step.parent];
    const to = this.positions[i];
    const same = step.buildingId === this.voyage.steps[step.parent].buildingId;
    const pts: THREE.Vector3[] = [];
    const mid = same ? undefined : new THREE.Vector3((from.x + to.x) / 2, Math.max(from.y, to.y) + Math.min(14, 3 + from.distanceTo(to) * 0.12), (from.z + to.z) / 2);
    for (let k = 0; k <= 16; k++) pts.push(this.legPoint({ from, to, mid }, k / 16));
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, same ? 0.12 : 0.22, 6, false), new THREE.MeshBasicMaterial({ color: 0xffc14a, transparent: true, opacity: 0.85 }));
    tube.userData.stepIndex = i;
    this.trail.add(tube);
  }
  private rebuildTrail(upTo: number) {
    this.clearGroup(this.trail);
    for (let i = 1; i <= upTo; i++) this.addTrailSegment(i);
  }

  // ------------------------------------------------------------ positions
  private stepPosition(v: Voyage, s: VoyageStep): THREE.Vector3 {
    const b = store.building(s.buildingId);
    if (!b) return new THREE.Vector3();
    // successive stops inside the same building are placed on a small ring above it
    const siblings = v.steps.filter((x) => x.buildingId === s.buildingId);
    const k = siblings.indexOf(s);
    const n = siblings.length;
    const r = n > 1 ? Math.min(b.size.w, b.size.d) * 0.28 : 0;
    const ang = (k / Math.max(1, n)) * Math.PI * 2 - Math.PI / 2;
    const y = b.kind === 'database' ? b.size.h + 1.6 : b.size.h + 1.4;
    return new THREE.Vector3(b.position.x + Math.cos(ang) * r, y, b.position.z + Math.sin(ang) * r);
  }
  private cargoLabel(v: Voyage, i: number): string {
    const step = v.steps[i];
    const obj = step.output ?? step.input ?? [...v.objects].reverse().find((o) => o.firstStep <= i)?.name ?? 'Cargo';
    return `📦 ${obj}<span class="sub">${step.operation}</span>`;
  }

  // ------------------------------------------------------------ camera
  private buildingOf(i: number): Building | undefined {
    return this.voyage ? store.building(this.voyage.steps[i].buildingId) : undefined;
  }
  private cameraArrive(i: number, instant = false) {
    const b = this.buildingOf(i);
    if (!b) return;
    const p = this.positions[i];
    const dist = Math.max(20, b.size.w * 2.4, b.size.h * 1.5);
    const target = new THREE.Vector3(p.x, p.y - 1, p.z);
    const cam = new THREE.Vector3(p.x + dist * 0.55, p.y + dist * 0.5, p.z + dist * 0.85);
    this.viewer.focus(target, cam, instant ? 900 : 700);
  }
  private cameraTravel(fromIdx: number, toIdx: number) {
    const a = this.positions[fromIdx];
    const b = this.positions[toIdx];
    const dist = a.distanceTo(b);
    if (dist < 4) return;
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const d = Math.max(28, dist * 1.15);
    const cam = new THREE.Vector3(mid.x + d * 0.35, mid.y + d * 0.55, mid.z + d * 0.75);
    this.viewer.focus(mid, cam, Math.min(this.legDur * 0.9, 1600));
  }
  private cameraFollowCargo(p: THREE.Vector3) {
    // gently pull the orbit target toward the cargo while travelling long legs
    const t = this.viewer.orbit.target;
    t.lerp(new THREE.Vector3(p.x, Math.max(0, p.y - 2), p.z), 0.04);
  }
  private cameraOverview() {
    if (!this.voyage) return;
    const bs = this.voyage.buildingIds.map((id) => store.building(id)!).filter(Boolean);
    if (!bs.length) return;
    const minX = Math.min(...bs.map((b) => b.position.x));
    const maxX = Math.max(...bs.map((b) => b.position.x));
    const minZ = Math.min(...bs.map((b) => b.position.z));
    const maxZ = Math.max(...bs.map((b) => b.position.z));
    const c = new THREE.Vector3((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    const span = Math.max(40, maxX - minX, (maxZ - minZ) * 1.3);
    if (store.follow) this.viewer.focus(c, new THREE.Vector3(c.x + span * 0.3, span * 0.7, c.z + span * 0.8), 1600);
  }
}
