import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { store, type Selection } from '../state';
import type { Building, World } from '../types';
import { buildWorld, type WorldObjects } from './world-builder';
import { buildInterior, FLOOR_H, type InteriorObjects } from './interior-builder';
import type { Pickable } from './meshes';

const EYE = 1.7;

export class Viewer {
  renderer: THREE.WebGLRenderer;
  labelRenderer: CSS2DRenderer;
  camera: THREE.PerspectiveCamera;
  orbit: OrbitControls;
  lock: PointerLockControls;
  worldScene = new THREE.Scene();
  interiorScene = new THREE.Scene();
  active: THREE.Scene;
  world?: WorldObjects;
  interior?: InteriorObjects;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private clock = new THREE.Clock();
  private keys = new Set<string>();
  private focusAnim?: { from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; start: number; dur: number };
  private frame = 0;
  private hoverEl: HTMLElement;
  private enterTarget?: Building;
  onEnterRequest?: (b: Building) => void;
  /** when the user grabs the camera (orbit / keys) */
  onUserCameraInput?: () => void;
  onFrame?: (now: number, dt: number) => void;
  /** V0.2: highlight override used by the voyage player (null = selection-based) */
  highlightOverride?: { buildings: Set<string>; roads: Set<string>; current?: string } | null;
  private highlighted = new Set<string>();
  /** Fallback when the Pointer Lock API is unavailable (embedded browsers, iframes): drag to look around. */
  private dragLook = false;
  private dragging = false;
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(private canvas: HTMLCanvasElement, private labelsEl: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.labelRenderer = new CSS2DRenderer({ element: labelsEl });
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 2000);
    this.camera.position.set(80, 90, 120);
    this.orbit = new OrbitControls(this.camera, this.labelsEl);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.maxPolarAngle = Math.PI / 2 - 0.02;
    this.orbit.minDistance = 4;
    this.orbit.maxDistance = 600;
    this.lock = new PointerLockControls(this.camera, this.labelsEl);
    this.active = this.worldScene;
    this.hoverEl = document.getElementById('hint')!;
    for (const scene of [this.worldScene, this.interiorScene]) this.setupLights(scene);
    this.worldScene.background = new THREE.Color(0x0b0f19);
    this.worldScene.fog = new THREE.FogExp2(0x0b0f19, 0.0016);
    this.interiorScene.background = new THREE.Color(0x0a0d14);
    this.interiorScene.fog = new THREE.FogExp2(0x0a0d14, 0.006);

    window.addEventListener('resize', () => this.resize());
    this.resize();
    labelsEl.addEventListener('pointermove', (e) => this.onPointerMove(e));
    labelsEl.addEventListener('pointerdown', () => this.onUserCameraInput?.());
    labelsEl.addEventListener('wheel', () => this.onUserCameraInput?.(), { passive: true });
    labelsEl.addEventListener('pointerdown', (e) => {
      if (store.mode === 'walk' && !this.lock.isLocked) {
        this.dragging = true;
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      }
    });
    labelsEl.addEventListener('pointerup', () => (this.dragging = false));
    labelsEl.addEventListener('click', (e) => this.onClick(e));
    labelsEl.addEventListener('dblclick', (e) => this.onDblClick(e));
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    this.lock.addEventListener('unlock', () => {
      document.getElementById('crosshair')?.classList.add('hidden');
    });
    this.lock.addEventListener('lock', () => {
      document.getElementById('crosshair')?.classList.remove('hidden');
    });
    store.on('mode', () => this.applyMode());
    store.on('selection', () => this.applyHighlight());
    store.on('layers', () => this.applyLayers());
    this.loop();
  }

  private setupLights(scene: THREE.Scene) {
    scene.add(new THREE.HemisphereLight(0xbfd4ff, 0x30281c, 0.9));
    const sun = new THREE.DirectionalLight(0xfff1dc, 1.6);
    sun.position.set(120, 180, 80);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -220;
    sun.shadow.camera.right = 220;
    sun.shadow.camera.top = 220;
    sun.shadow.camera.bottom = -220;
    sun.shadow.camera.far = 600;
    sun.shadow.bias = -0.0005;
    scene.add(sun);
    scene.userData.sun = sun;
  }

  resize() {
    const w = this.canvas.clientWidth || this.canvas.parentElement!.clientWidth;
    const h = this.canvas.clientHeight || this.canvas.parentElement!.clientHeight;
    this.renderer.setSize(w, h, false);
    this.labelRenderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private setLabelsHidden(root: THREE.Object3D, hidden: boolean) {
    root.traverse((o) => {
      const el = (o as any).isCSS2DObject ? ((o as any).element as HTMLElement) : undefined;
      if (el) el.style.display = hidden ? 'none' : '';
    });
  }
  private removeLabels(root: THREE.Object3D) {
    root.traverse((o) => {
      if ((o as any).isCSS2DObject) ((o as any).element as HTMLElement).remove();
    });
  }

  // ------------------------------------------------------------ world
  setWorld(world: World) {
    if (this.world) {
      this.removeLabels(this.world.root);
      this.worldScene.remove(this.world.root);
    }
    this.world = buildWorld(world);
    this.worldScene.add(this.world.root);
    const sun = this.worldScene.userData.sun as THREE.DirectionalLight;
    const span = Math.max(world.bounds.maxX - world.bounds.minX, world.bounds.maxZ - world.bounds.minZ);
    sun.shadow.camera.left = -span;
    sun.shadow.camera.right = span;
    sun.shadow.camera.top = span;
    sun.shadow.camera.bottom = -span;
    sun.shadow.camera.updateProjectionMatrix();
    this.leaveInterior(false);
  }

  /** Cinematic reveal from darkness to overview. */
  /** Framing of the city proper (districts, excluding the outside world). */
  private cityFrame(world: World) {
    const ds = world.districts.filter((d) => !d.outside);
    const minX = Math.min(...ds.map((d) => d.rect.x), -20);
    const maxX = Math.max(...ds.map((d) => d.rect.x + d.rect.w), 20);
    const minZ = Math.min(...ds.map((d) => d.rect.z), -20);
    const maxZ = Math.max(...ds.map((d) => d.rect.z + d.rect.d), 20);
    const span = Math.max(50, maxX - minX, (maxZ - minZ) * 1.3);
    const center = new THREE.Vector3((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    return { span, center, cam: new THREE.Vector3(center.x + span * 0.25, span * 0.62, center.z + span * 0.72) };
  }
  reveal(world: World) {
    const { center, cam } = this.cityFrame(world);
    this.camera.position.set(center.x + 8, 3, center.z + 20);
    this.orbit.target.copy(center);
    this.focus(center, cam, 3200);
  }
  overview() {
    if (!store.world) return;
    const { center, cam } = this.cityFrame(store.world);
    this.focus(center, cam, 1200);
  }

  focus(target: THREE.Vector3, camPos: THREE.Vector3, dur = 900) {
    this.focusAnim = { from: this.camera.position.clone(), to: camPos, tFrom: this.orbit.target.clone(), tTo: target, start: performance.now(), dur };
  }
  focusBuilding(b: Building) {
    const dist = Math.max(18, b.size.w * 2.2, b.size.h * 1.6);
    const target = new THREE.Vector3(b.position.x, b.size.h / 2, b.position.z);
    const cam = new THREE.Vector3(b.position.x + dist * 0.6, b.size.h / 2 + dist * 0.55, b.position.z + dist * 0.9);
    if (store.mode === 'walk') {
      // walk up to the front door instead of flying
      this.camera.position.set(b.position.x, EYE, b.position.z + b.size.d / 2 + 6);
      this.camera.lookAt(target.x, EYE, target.z);
      return;
    }
    this.focus(target, cam);
  }
  focusDistrict(id: string) {
    const d = store.district(id);
    if (!d) return;
    const c = new THREE.Vector3(d.rect.x + d.rect.w / 2, 0, d.rect.z + d.rect.d / 2);
    const span = Math.max(d.rect.w, d.rect.d);
    this.focus(c, new THREE.Vector3(c.x + span * 0.3, span * 0.9, c.z + span * 0.8));
  }
  focusRoad(id: string) {
    const r = store.road(id);
    if (!r) return;
    const c = new THREE.Vector3((r.points[0].x + r.points[1].x) / 2, 0, (r.points[0].z + r.points[1].z) / 2);
    const len = Math.hypot(r.points[1].x - r.points[0].x, r.points[1].z - r.points[0].z);
    this.focus(c, new THREE.Vector3(c.x + len * 0.35, Math.max(14, len * 0.55), c.z + len * 0.5));
  }
  focusInteriorItem(id: string) {
    const obj = this.interior?.items.get(id);
    if (!obj) return;
    const p = new THREE.Vector3();
    obj.getWorldPosition(p);
    const floorIdx = Math.max(0, Math.round((p.y - 0.5) / FLOOR_H));
    if (floorIdx !== store.interiorFloor) {
      store.interiorFloor = floorIdx;
      this.applyFloorVisibility();
    }
    if (store.mode === 'walk') {
      this.camera.position.set(p.x + 3, floorIdx * FLOOR_H + EYE, p.z + 3);
      this.camera.lookAt(p.x, floorIdx * FLOOR_H + 1, p.z);
      return;
    }
    const isRoomLike = obj.userData.pick?.kind === 'room' || obj.userData.pick?.kind === 'hall' || obj.userData.pick?.kind === 'floor';
    const d = isRoomLike ? 14 : 8;
    this.focus(new THREE.Vector3(p.x, floorIdx * FLOOR_H + 0.8, p.z), new THREE.Vector3(p.x + d * 0.7, floorIdx * FLOOR_H + d * 0.55, p.z + d));
  }
  focusFloor(i: number) {
    if (!this.interior) return;
    const y = i * FLOOR_H;
    const { w, d } = this.interior.floorSize;
    const c = new THREE.Vector3(0, y + 1, 0);
    if (store.mode === 'walk') {
      this.camera.position.set(0, y + EYE, d / 2 - 2);
      this.camera.lookAt(0, y + EYE, 0);
      return;
    }
    this.focus(c, new THREE.Vector3(w * 0.5, y + Math.max(w, d) * 0.7, d * 0.95));
    store.interiorFloor = i;
    this.applyFloorVisibility();
  }

  // ------------------------------------------------------------ interior
  enterBuilding(b: Building, floor = 0) {
    if (this.interior) this.interiorScene.remove(this.interior.root);
    if (this.interior) this.removeLabels(this.interior.root);
    this.interior = buildInterior(b);
    this.interiorScene.add(this.interior.root);
    this.active = this.interiorScene;
    if (this.world) this.setLabelsHidden(this.world.root, true);
    document.getElementById('enter-prompt')?.classList.add('hidden');
    store.enter(b, floor);
    document.getElementById('btn-exit')?.classList.remove('hidden');
    this.orbit.maxPolarAngle = Math.PI - 0.05;
    this.orbit.minDistance = 1;
    if (store.mode === 'walk') {
      const { d } = this.interior.floorSize;
      this.camera.position.set(0, floor * FLOOR_H + EYE, d / 2 - 1.5);
      this.camera.lookAt(0, floor * FLOOR_H + EYE, 0);
    } else {
      const { w, d } = this.interior.floorSize;
      this.camera.position.set(w * 0.9, FLOOR_H * Math.max(1, b.floors.length) + 12, d * 1.4);
      this.orbit.target.set(0, floor * FLOOR_H, 0);
      this.focusFloor(floor);
    }
    this.applyFloorVisibility();
  }
  leaveInterior(refocus = true) {
    if (!this.interior && this.active === this.worldScene) return;
    const b = store.inside;
    if (this.interior) {
      this.removeLabels(this.interior.root);
      this.interiorScene.remove(this.interior.root);
    }
    this.interior = undefined;
    this.active = this.worldScene;
    if (this.world) this.setLabelsHidden(this.world.root, false);
    store.enter(undefined);
    document.getElementById('btn-exit')?.classList.add('hidden');
    this.orbit.maxPolarAngle = Math.PI / 2 - 0.02;
    this.orbit.minDistance = 4;
    if (b && refocus) {
      if (store.mode === 'walk') {
        this.camera.position.set(b.position.x, EYE, b.position.z + b.size.d / 2 + 6);
        this.camera.lookAt(b.position.x, EYE, b.position.z);
      } else {
        this.camera.position.set(b.position.x + 30, 30, b.position.z + 40);
        this.orbit.target.set(b.position.x, 0, b.position.z);
        this.focusBuilding(b);
      }
      store.select({ kind: 'building', id: b.id });
    }
  }
  private applyFloorVisibility() {
    if (!this.interior) return;
    // in walk mode only current floor + the one above are shown, in god view all floors but current is emphasized
    this.interior.floors.forEach((f, i) => {
      const above = i > store.interiorFloor;
      f.userData.peeled = above && store.mode !== 'walk';
      f.visible = store.mode === 'walk' ? Math.abs(i - store.interiorFloor) <= 1 : true;
      f.traverse((o) => {
        if ((o as any).isCSS2DObject) {
          ((o as any).element as HTMLElement).style.opacity = above && store.mode !== 'walk' ? '0.15' : '';
          return;
        }
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh && !(o as any).isLineSegments) return;
        const m = mesh.material as THREE.Material & { opacity: number; transparent: boolean };
        if (!m || Array.isArray(m)) return;
        if (o.userData.baseOpacity === undefined) o.userData.baseOpacity = m.transparent ? m.opacity : 1;
        // floors above the active one are "peeled" so the active floor is visible from above
        const peel = above && store.mode !== 'walk';
        m.transparent = peel || o.userData.baseOpacity < 1;
        m.opacity = peel ? Math.min(0.08, o.userData.baseOpacity) : o.userData.baseOpacity;
        m.depthWrite = !peel;
        m.needsUpdate = true;
      });
    });
    for (const l of this.interior.labels) {
      const roomId = (l as any).userData.roomId;
      if (roomId) l.visible = store.selection?.kind === 'room' && store.selection.id === roomId;
    }
  }

  // ------------------------------------------------------------ mode
  private applyMode() {
    const walk = store.mode === 'walk';
    document.getElementById('walk-help')?.classList.toggle('hidden', !walk);
    if (walk) {
      this.orbit.enabled = false;
      // drop the camera to eye level at the current target
      const t = this.orbit.target.clone();
      const y = this.active === this.interiorScene ? store.interiorFloor * FLOOR_H + EYE : EYE;
      const dir = this.camera.position.clone().sub(t).setY(0).normalize();
      if (dir.lengthSq() < 0.01) dir.set(0, 0, 1);
      // if the target sits inside a building footprint, start in front of its doors instead of inside the walls
      const inside = this.active === this.worldScene ? store.world?.buildings.find((b) => Math.abs(b.position.x - t.x) < b.size.w / 2 + 1 && Math.abs(b.position.z - t.z) < b.size.d / 2 + 1) : undefined;
      if (inside) {
        this.camera.position.set(inside.position.x, y, inside.position.z + inside.size.d / 2 + 8);
        this.camera.lookAt(inside.position.x, y, inside.position.z);
      } else {
        this.camera.position.set(t.x + dir.x * 8, y, t.z + dir.z * 8);
        this.camera.lookAt(t.x, y, t.z);
      }
      this.tryLock();
    } else {
      if (this.lock.isLocked) this.lock.unlock();
      this.dragging = false;
      this.orbit.enabled = true;
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      const t = this.camera.position.clone().add(dir.multiplyScalar(20)).setY(0);
      this.orbit.target.copy(t);
      this.focus(t, new THREE.Vector3(this.camera.position.x - dir.x * 10, Math.max(this.camera.position.y, 30), this.camera.position.z - dir.z * 10), 700);
    }
    this.applyFloorVisibility();
  }
  relock() {
    if (store.mode === 'walk' && !this.lock.isLocked) this.tryLock();
  }
  private tryLock() {
    try {
      const r: any = (this.labelsEl as any).requestPointerLock?.();
      if (r && typeof r.catch === 'function') r.catch(() => this.enableDragLook());
      setTimeout(() => {
        if (store.mode === 'walk' && !this.lock.isLocked) this.enableDragLook();
      }, 400);
    } catch {
      this.enableDragLook();
    }
  }
  private enableDragLook() {
    if (this.dragLook) return;
    this.dragLook = true;
    const help = document.getElementById('walk-help');
    if (help) help.textContent = 'WASD move · Shift run · drag to look · E visit building (pointer lock unavailable here)';
    document.getElementById('crosshair')?.classList.remove('hidden');
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
    if (down && e.code === 'KeyE' && store.mode === 'walk' && this.enterTarget && this.active === this.worldScene) {
      this.onEnterRequest?.(this.enterTarget);
    }
  }

  // ------------------------------------------------------------ picking
  private pickAt(clientX: number, clientY: number): Pickable | undefined {
    const rect = this.labelsEl.getBoundingClientRect();
    this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const root = this.active === this.worldScene ? this.world?.root : this.interior?.root;
    if (!root) return undefined;
    const hits = this.raycaster.intersectObjects(root.children, true);
    outer: for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      let pick: Pickable | undefined;
      while (o) {
        if (o.userData.peeled) continue outer; // peeled floors are see-through for picking too
        const p = o.userData.pick as Pickable | undefined;
        if (p && !pick) pick = p;
        o = o.parent;
      }
      if (pick) return pick.kind === 'ground' ? undefined : pick;
    }
    return undefined;
  }
  private pickFromEvent(e: MouseEvent): Pickable | undefined {
    const el = (e.target as HTMLElement).closest?.('[data-pick]') as HTMLElement | null;
    if (el?.dataset.pick) return JSON.parse(el.dataset.pick);
    return this.pickAt(e.clientX, e.clientY);
  }
  private onPointerMove(e: PointerEvent) {
    if (this.lock.isLocked) return;
    if (store.mode === 'walk' && this.dragging) {
      this.euler.setFromQuaternion(this.camera.quaternion);
      this.euler.y -= e.movementX * 0.0035;
      this.euler.x -= e.movementY * 0.0035;
      this.euler.x = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, this.euler.x));
      this.camera.quaternion.setFromEuler(this.euler);
      return;
    }
    const p = this.pickFromEvent(e);
    this.labelsEl.style.cursor = p ? 'pointer' : '';
    store.hover(p ? { kind: p.kind as any, id: p.id, buildingId: p.buildingId } : undefined);
    if (p) {
      this.hoverEl.textContent = this.describe(p);
      this.hoverEl.classList.remove('hidden');
    } else this.hoverEl.classList.add('hidden');
  }
  private onClick(e: MouseEvent) {
    if (store.mode === 'walk') {
      if (!this.lock.isLocked && !this.dragLook) {
        this.tryLock();
        return;
      }
      if (!this.lock.isLocked && this.dragLook) {
        const p = this.pickFromEvent(e);
        if (p) store.select({ kind: p.kind as any, id: p.id, buildingId: p.buildingId });
        return;
      }
      // pick from screen center
      const rect = this.labelsEl.getBoundingClientRect();
      const p = this.pickAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (p) store.select({ kind: p.kind as any, id: p.id, buildingId: p.buildingId });
      return;
    }
    const p = this.pickFromEvent(e);
    if (p) store.select({ kind: p.kind as any, id: p.id, buildingId: p.buildingId });
    else store.select(undefined);
  }
  private onDblClick(e: MouseEvent) {
    const p = this.pickFromEvent(e);
    if (!p) return;
    if (p.kind === 'building') {
      const b = store.building(p.id);
      if (b) this.onEnterRequest?.(b);
    } else if (p.kind === 'district') this.focusDistrict(p.id);
    else if (p.kind === 'floor') {
      const idx = store.inside?.floors.findIndex((f) => f.id === p.id) ?? -1;
      if (idx >= 0) this.focusFloor(idx);
    }
  }
  private describe(p: Pickable): string {
    switch (p.kind) {
      case 'building': {
        const b = store.building(p.id);
        return b ? `${b.name} — ${b.kind}${b.status === 'isolated' ? ' · LONELY ISLAND' : b.status !== 'ok' ? ' · ' + b.status.toUpperCase() : ''} · click to inspect, double-click to visit` : '';
      }
      case 'road': {
        const r = store.road(p.id);
        return r ? `${r.label} — click to follow the route` : '';
      }
      case 'district': return `${store.district(p.id)?.name} district — double-click to zoom`;
      case 'door': return 'Door (API endpoint) — click to inspect';
      case 'floor': return 'Floor (module) — double-click to focus';
      case 'room': return 'Room (class / file) — click to inspect';
      case 'machine': return 'Machine (function) — click to inspect';
      case 'hall': return 'Storage hall (table)';
      case 'column': return 'Storage attribute (column)';
      case 'topic': return 'Topic / queue';
      case 'blueprint': return 'Blueprint cabinet (documentation)';
      case 'controlroom': return 'Control room (configuration)';
      case 'object': return 'Cargo (data object)';
      default: return p.kind;
    }
  }

  // ------------------------------------------------------------ layers
  applyLayers() {
    if (!this.world || !store.world) return;
    const L = store.layers;
    for (const b of store.world.buildings) {
      const on = b.kind === 'database' ? L.databases : b.kind === 'broker' ? L.queues : b.kind === 'external' ? L.externals : L.services;
      const g = this.world.buildings.get(b.id);
      if (g) g.visible = on;
      const lbl = this.world.labels.get(b.id);
      if (lbl) lbl.element.style.visibility = on && L.labels ? '' : 'hidden';
      const dg = this.world.doors.get(b.id);
      if (dg) dg.userData.layerOff = !on || !L.apis;
      // x-ray sublabels: classes / functions / blueprints
      if (lbl) {
        let xray = lbl.element.querySelector('.xray') as HTMLElement | null;
        if (!xray) {
          xray = document.createElement('span');
          xray.className = 'sub xray';
          lbl.element.appendChild(xray);
        }
        const parts: string[] = [];
        if (L.classes && b.summary.classes) {
          const rooms = b.floors.flatMap((f) => f.rooms).sort((a, c) => c.machines.length - a.machines.length).slice(0, 3).map((r) => r.name);
          parts.push(`🧱 ${b.summary.classes} rooms${rooms.length ? ' · ' + rooms.join(', ') : ''}`);
        }
        if (L.functions && b.summary.functions) parts.push(`⚙ ${b.summary.functions} machines`);
        if (L.docs && b.blueprints.length) parts.push(`📐 ${b.blueprints.length} blueprint${b.blueprints.length === 1 ? '' : 's'}`);
        xray.textContent = parts.join(' · ');
        xray.style.display = parts.length ? '' : 'none';
      }
    }
    if (this.interior) this.applyInteriorLayers();
    for (const r of store.world.roads) {
      const from = store.building(r.from)!;
      const to = store.building(r.to)!;
      const bOn = (b: Building) => (b.kind === 'database' ? L.databases : b.kind === 'broker' ? L.queues : b.kind === 'external' ? L.externals : L.services);
      const on = L.routes && bOn(from) && bOn(to);
      const g = this.world.roads.get(r.id);
      if (g) g.visible = on;
      const lbl = this.world.labels.get(r.id);
      if (lbl) lbl.element.style.visibility = on && L.labels ? '' : 'hidden';
    }
    for (const d of store.world.districts) {
      const lbl = this.world.labels.get(d.id);
      if (lbl) lbl.element.style.visibility = L.labels ? '' : 'hidden';
    }
  }
  /** Inside a building: classes / functions layers toggle rooms and machines. */
  private applyInteriorLayers() {
    if (!this.interior) return;
    const L = store.layers;
    // when the layer is explicitly off hide the objects; default (both false) inside a building still shows everything
    const hideRooms = !L.classes && L.functions === false && store.layersTouched;
    const hideMachines = !L.functions && store.layersTouched;
    for (const [id, o] of this.interior.items) {
      const kind = (o.userData.pick as Pickable | undefined)?.kind;
      if (kind === 'room') o.visible = !hideRooms;
      if (kind === 'machine') o.visible = !hideMachines;
      void id;
    }
    for (const l of this.interior.labels) {
      const pick = l.element.dataset.pick ? JSON.parse(l.element.dataset.pick) : undefined;
      if (pick?.kind === 'room') l.element.style.visibility = hideRooms ? 'hidden' : '';
      if (pick?.kind === 'machine') l.element.style.visibility = hideMachines ? 'hidden' : '';
    }
  }
  /** Re-apply the current highlight (selection or override). */
  refreshHighlight() {
    this.applyHighlight();
  }

  // ------------------------------------------------------------ highlight
  private applyHighlight() {
    if (!this.world) return;
    const sel = store.selection;
    if (this.highlightOverride) {
      this.applyDim(this.highlightOverride.buildings, this.highlightOverride.roads, true, this.highlightOverride.current);
      return;
    }
    const focusBuilding = sel?.kind === 'building' ? sel.id : sel?.kind === 'door' ? sel.buildingId : undefined;
    const road = sel?.kind === 'road' ? store.road(sel.id) : undefined;
    const district = sel?.kind === 'district' ? store.district(sel.id) : undefined;
    const keepB = new Set<string>();
    const keepR = new Set<string>();
    if (focusBuilding) {
      keepB.add(focusBuilding);
      for (const r of store.roadsOf(focusBuilding)) {
        keepR.add(r.id);
        keepB.add(r.from);
        keepB.add(r.to);
      }
    } else if (road) {
      keepR.add(road.id);
      keepB.add(road.from);
      keepB.add(road.to);
    } else if (district) {
      for (const id of district.buildingIds) keepB.add(id);
      for (const r of store.world!.roads) if (district.buildingIds.includes(r.from) && district.buildingIds.includes(r.to)) keepR.add(r.id);
    }
    const dimming = keepB.size > 0 || keepR.size > 0;
    this.applyDim(keepB, keepR, dimming);
    // interior: emphasize selected room/machine
    if (this.interior && sel && sel.buildingId === store.inside?.id) {
      const target = this.interior.items.get(sel.id);
      for (const [id, o] of this.interior.items) {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (!m) continue;
        m.emissiveIntensity = id === sel.id ? 1.2 : m.userData?.baseEmissive ?? (m.emissiveIntensity > 0 ? 0.4 : 0);
        if (m.userData) m.userData.baseEmissive = m.userData.baseEmissive ?? m.emissiveIntensity;
      }
      if (target && sel.kind === 'room') this.applyFloorVisibility();
      void target;
    }
  }
  private applyDim(keepB: Set<string>, keepR: Set<string>, dimming: boolean, current?: string) {
    if (!this.world) return;
    const setDim = (g: THREE.Object3D, dim: boolean) => {
      g.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const m = mesh.material as THREE.MeshStandardMaterial;
        if (!m || Array.isArray(m)) return;
        if (o.userData.baseOpacity === undefined) o.userData.baseOpacity = m.transparent ? m.opacity : 1;
        if (o.userData.baseOpacity === 0) return;
        m.transparent = dim || o.userData.baseOpacity < 1;
        m.opacity = dim ? Math.min(0.18, o.userData.baseOpacity) : o.userData.baseOpacity;
        m.needsUpdate = true;
      });
    };
    for (const [id, g] of this.world.buildings) {
      const dim = dimming && !keepB.has(id);
      setDim(g, dim);
      const lbl = this.world.labels.get(id);
      lbl?.element.classList.toggle('dim', dim);
      lbl?.element.classList.toggle('current', current === id);
      const dg = this.world.doors.get(id);
      if (dg) setDim(dg, dim);
    }
    for (const [id, g] of this.world.roads) {
      const dim = dimming && !keepR.has(id);
      setDim(g, dim);
      const l = this.world.labels.get(id);
      if (l) {
        l.visible = keepR.has(id) || (!dimming && this.camera.position.y < 70);
        l.element.classList.toggle('dim', dim);
      }
    }
  }

  // ------------------------------------------------------------ loop
  private loop = () => {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    this.frame++;
    if (this.focusAnim) {
      const a = this.focusAnim;
      const t = Math.min(1, (performance.now() - a.start) / a.dur);
      const k = 1 - Math.pow(1 - t, 3);
      this.camera.position.lerpVectors(a.from, a.to, k);
      this.orbit.target.lerpVectors(a.tFrom, a.tTo, k);
      if (t >= 1) this.focusAnim = undefined;
    }
    this.onFrame?.(performance.now(), dt);
    if (store.mode === 'walk') this.updateWalk(dt);
    else this.orbit.update();
    if (this.frame % 8 === 0) this.updateLOD();
    this.renderer.render(this.active, this.camera);
    this.labelRenderer.render(this.active, this.camera);
  };

  private updateWalk(dt: number) {
    if (!this.lock.isLocked && !this.dragLook) return;
    const speed = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 26 : 10) * dt;
    const forward = Number(this.keys.has('KeyW') || this.keys.has('ArrowUp')) - Number(this.keys.has('KeyS') || this.keys.has('ArrowDown'));
    const right = Number(this.keys.has('KeyD') || this.keys.has('ArrowRight')) - Number(this.keys.has('KeyA') || this.keys.has('ArrowLeft'));
    if (forward) this.lock.moveForward(forward * speed);
    if (right) this.lock.moveRight(right * speed);
    if (this.keys.has('KeyQ')) this.camera.position.y -= speed;
    if (this.keys.has('KeyR')) this.camera.position.y += speed;
    const floorY = this.active === this.interiorScene ? store.interiorFloor * FLOOR_H : 0;
    // clamp height: keep at eye level unless flying with Q/R
    if (!this.keys.has('KeyQ') && !this.keys.has('KeyR')) this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, floorY + EYE, 0.2);
    if (this.camera.position.y < floorY + 0.5) this.camera.position.y = floorY + 0.5;
    // enter prompt: nearest building in front within 12 units
    if (this.active === this.worldScene && store.world) {
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      let best: Building | undefined;
      let bestD = 14;
      for (const b of store.world.buildings) {
        const dx = b.position.x - this.camera.position.x;
        const dz = b.position.z - this.camera.position.z;
        const dist = Math.hypot(dx, dz) - Math.max(b.size.w, b.size.d) / 2;
        if (dist < bestD && dx * dir.x + dz * dir.z > 0) {
          best = b;
          bestD = dist;
        }
      }
      this.enterTarget = best;
      let prompt = document.getElementById('enter-prompt');
      if (best) {
        if (!prompt) {
          prompt = document.createElement('div');
          prompt.id = 'enter-prompt';
          prompt.className = 'enter-prompt';
          this.labelsEl.parentElement!.appendChild(prompt);
        }
        prompt.textContent = `Press E to visit ${best.name}`;
        prompt.classList.remove('hidden');
      } else prompt?.classList.add('hidden');
    } else document.getElementById('enter-prompt')?.classList.add('hidden');
  }

  private updateLOD() {
    const camPosI = this.camera.position;
    if (this.interior && this.active === this.interiorScene) {
      for (const l of this.interior.labels) {
        const roomId = (l as any).userData.roomId;
        if (!roomId) continue;
        const p = new THREE.Vector3();
        l.getWorldPosition(p);
        l.visible = p.distanceTo(camPosI) < 12 || (store.selection?.kind === 'room' && store.selection.id === roomId);
      }
    }
    if (this.active !== this.worldScene || !this.world || !store.world) return;
    const camY = this.camera.position.y;
    const camPos = this.camera.position;
    const far = camY > Math.max(120, this.cityFrame(store.world).span * 0.85);
    for (const b of store.world.buildings) {
      const lbl = this.world.labels.get(b.id);
      const dg = this.world.doors.get(b.id);
      const dist = Math.hypot(b.position.x - camPos.x, b.position.z - camPos.z, camY);
      if (lbl) lbl.visible = !far && dist < 260;
      if (dg) dg.visible = dist < 60 && !dg.userData.layerOff;
    }
    for (const d of store.world.districts) {
      const lbl = this.world.labels.get(d.id);
      if (lbl) lbl.element.style.opacity = far ? '1' : camY > 60 ? '0.9' : '0.45';
    }
    const dimming = !!store.selection && (store.selection.kind === 'building' || store.selection.kind === 'road' || store.selection.kind === 'district' || store.selection.kind === 'door');
    if (!dimming) for (const r of store.world.roads) {
      const lbl = this.world.labels.get(r.id);
      if (lbl) {
        const mid = { x: (r.points[0].x + r.points[1].x) / 2, z: (r.points[0].z + r.points[1].z) / 2 };
        lbl.visible = camY < 70 && Math.hypot(mid.x - camPos.x, mid.z - camPos.z) < 90;
      }
    }
  }
}
