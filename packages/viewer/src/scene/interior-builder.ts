import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { Building } from '../types';
import { label } from './world-builder';
import type { Pickable } from './meshes';

export const FLOOR_H = 6;

export interface InteriorObjects {
  root: THREE.Group;
  floors: THREE.Group[]; // index = floor index
  items: Map<string, THREE.Object3D>; // selection id -> object (for focusing)
  labels: CSS2DObject[];
  floorSize: { w: number; d: number };
}

// materials are per-object so floors can be peeled/dimmed independently
function mat(color: number, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...opts });
}

export function buildInterior(b: Building): InteriorObjects {
  const root = new THREE.Group();
  const floors: THREE.Group[] = [];
  const items = new Map<string, THREE.Object3D>();
  const labels: CSS2DObject[] = [];
  const addLabel = (l: CSS2DObject, parent: THREE.Object3D) => {
    parent.add(l);
    labels.push(l);
  };

  // overall floor size = max of floors, min 18
  let W = 18;
  let D = 18;
  for (const f of b.floors) {
    W = Math.max(W, f.size.w + 8);
    D = Math.max(D, f.size.d + 8);
  }
  if (b.kind === 'database') {
    const cols = Math.ceil(Math.sqrt(Math.max(1, b.halls.length) * 1.3));
    const rows = Math.ceil(Math.max(1, b.halls.length) / cols);
    W = Math.max(20, cols * 8 + 8);
    D = Math.max(16, rows * 6 + 8);
  }
  if (b.kind === 'broker') {
    W = Math.max(28, 24);
    D = Math.max(14, b.topics.length * 3 + 8);
  }

  // ground: big dark plane
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), mat(0x0d121b, { roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  ground.receiveShadow = true;
  ground.userData.pick = { kind: 'ground', id: 'ground' };
  root.add(ground);

  const floorList = b.floors.length ? b.floors : [];
  const levels = Math.max(1, floorList.length);

  for (let i = 0; i < levels; i++) {
    const f = floorList[i];
    const fg = new THREE.Group();
    fg.position.y = i * FLOOR_H;
    // slab
    const slab = new THREE.Mesh(new THREE.BoxGeometry(W, 0.4, D), mat(i === 0 ? 0x2a3242 : 0x323b4d, { roughness: 0.9 }));
    slab.position.y = -0.2;
    slab.receiveShadow = true;
    slab.userData.pick = f ? ({ kind: 'floor', id: f.id, buildingId: b.id } as Pickable) : { kind: 'ground', id: 'ground' };
    fg.add(slab);
    // low glass walls (back and left) so it reads as a floor plate
    const wallMat = mat(0x6ea8ff, { transparent: true, opacity: 0.08, side: THREE.DoubleSide });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(W, FLOOR_H - 0.6), wallMat);
    back.position.set(0, (FLOOR_H - 0.6) / 2, -D / 2);
    fg.add(back);
    const left = new THREE.Mesh(new THREE.PlaneGeometry(D, FLOOR_H - 0.6), wallMat);
    left.rotation.y = Math.PI / 2;
    left.position.set(-W / 2, (FLOOR_H - 0.6) / 2, 0);
    fg.add(left);
    // pillars
    for (const [px, pz] of [[-W / 2, -D / 2], [W / 2, -D / 2], [-W / 2, D / 2], [W / 2, D / 2]]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.4, FLOOR_H, 0.4), mat(0x3d4759));
      p.position.set(px, FLOOR_H / 2, pz);
      fg.add(p);
    }
    if (f) {
      const fl = label(`FLOOR ${i + 1} · ${f.name}<span class="sub">${f.rooms.length} rooms · ${f.rooms.reduce((a, r) => a + r.machines.length, 0)} machines · ${f.loc} loc</span>`, 'lbl district');
      fl.position.set(-W / 2 + 1, FLOOR_H - 0.8, D / 2 - 1);
      fl.center.set(0, 0.5);
      fl.element.dataset.pick = JSON.stringify({ kind: 'floor', id: f.id, buildingId: b.id });
      addLabel(fl, fg);
      items.set(f.id, slab);
      // rooms
      for (const r of f.rooms) {
        const rh = 2.4;
        const isFile = r.roomType === 'file';
        const rm = new THREE.Mesh(new THREE.BoxGeometry(r.size.w, rh, r.size.d), mat(isFile ? 0x8a94a6 : 0x6c8bd6, { transparent: true, opacity: 0.35, roughness: 0.6 }));
        rm.position.set(r.position.x, rh / 2, r.position.z);
        rm.userData.pick = { kind: 'room', id: r.id, buildingId: b.id } as Pickable;
        rm.castShadow = false;
        fg.add(rm);
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(rm.geometry), new THREE.LineBasicMaterial({ color: isFile ? 0xb8c2d2 : 0x9fbaff, transparent: true, opacity: 0.8 }));
        edges.position.copy(rm.position);
        fg.add(edges);
        items.set(r.id, rm);
        const rl = label(`${isFile ? '📄' : '🧱'} ${r.name}<span class="sub">${r.machines.length} machine${r.machines.length === 1 ? '' : 's'}</span>`, 'lbl small');
        rl.position.set(r.position.x, rh + 0.5, r.position.z);
        rl.element.dataset.pick = JSON.stringify({ kind: 'room', id: r.id, buildingId: b.id });
        addLabel(rl, fg);
        // machines
        const n = r.machines.length;
        const cols = Math.max(1, Math.ceil(Math.sqrt(n)));
        const cell = Math.min(1.1, (r.size.w - 0.6) / cols);
        r.machines.forEach((m, k) => {
          const c = k % cols;
          const row = Math.floor(k / cols);
          const rows = Math.ceil(n / cols);
          const mx = r.position.x - ((cols - 1) * cell) / 2 + c * cell;
          const mz = r.position.z - ((rows - 1) * cell) / 2 + row * cell;
          const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.7, 0.55), mat(0xf5c04a, { emissive: 0x6a4a00, emissiveIntensity: 0.4, roughness: 0.5, metalness: 0.4 }));
          mesh.position.set(mx, 0.35, mz);
          mesh.userData.pick = { kind: 'machine', id: m.id, buildingId: b.id } as Pickable;
          fg.add(mesh);
          items.set(m.id, mesh);
          if (n <= 16) {
            const ml = label(`⚙ ${m.name}`, 'lbl tiny');
            ml.position.set(mx, 1.0, mz);
            ml.element.dataset.pick = JSON.stringify({ kind: 'machine', id: m.id, buildingId: b.id });
            ml.visible = false; // shown when close / room selected
            (ml as any).userData.roomId = r.id;
            addLabel(ml, fg);
          }
        });
      }
    }
    // ground floor facilities
    if (i === 0) {
      addFacilities(b, fg, W, D, items, addLabel);
    }
    root.add(fg);
    floors.push(fg);
  }
  return { root, floors, items, labels, floorSize: { w: W, d: D } };
}

function addFacilities(b: Building, fg: THREE.Group, W: number, D: number, items: Map<string, THREE.Object3D>, addLabel: (l: CSS2DObject, p: THREE.Object3D) => void) {
  // Blueprint cabinet — front-left corner
  const cab = new THREE.Mesh(new THREE.BoxGeometry(2.2, 3.2, 1), mat(0x6b4a2e, { roughness: 0.7 }));
  cab.position.set(-W / 2 + 2, 1.6, D / 2 - 1.5);
  cab.userData.pick = { kind: 'blueprint', id: `cabinet:${b.id}`, buildingId: b.id } as Pickable;
  fg.add(cab);
  for (let s = 0; s < 3; s++) {
    const shelf = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.08, 0.9), mat(0xd9c7a8));
    shelf.position.set(cab.position.x, 0.6 + s * 0.9, cab.position.z + 0.06);
    fg.add(shelf);
    const books = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.6, 0.6), mat([0x3b6fd6, 0x2ecc71, 0xe25c5c][s]));
    books.position.set(cab.position.x - 0.1, 0.95 + s * 0.9, cab.position.z + 0.06);
    books.userData.pick = cab.userData.pick;
    fg.add(books);
  }
  items.set(`cabinet:${b.id}`, cab);
  const bl = label(`📐 Blueprint Cabinet<span class="sub">${b.blueprints.length} document${b.blueprints.length === 1 ? '' : 's'}</span>`, 'lbl small');
  bl.position.set(cab.position.x, 3.8, cab.position.z);
  bl.element.dataset.pick = JSON.stringify({ kind: 'blueprint', id: `cabinet:${b.id}`, buildingId: b.id });
  addLabel(bl, fg);

  // Control room — front-right corner
  if (b.controlRoom) {
    const cr = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.6, 2.4), mat(0x1f6f73, { transparent: true, opacity: 0.6, roughness: 0.4 }));
    cr.position.set(W / 2 - 2.5, 1.3, D / 2 - 2);
    cr.userData.pick = { kind: 'controlroom', id: `controlroom:${b.id}`, buildingId: b.id } as Pickable;
    fg.add(cr);
    for (let s = 0; s < 3; s++) {
      const screen = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.5, 0.06), mat(0x9ef0ff, { emissive: 0x2fd6ff, emissiveIntensity: 0.9 }));
      screen.position.set(cr.position.x - 1 + s, 1.9, cr.position.z + 1.22);
      fg.add(screen);
    }
    items.set(`controlroom:${b.id}`, cr);
    const cl = label(`🎛 Control Room<span class="sub">${b.controlRoom.entries.length} settings</span>`, 'lbl small');
    cl.position.set(cr.position.x, 3.2, cr.position.z);
    cl.element.dataset.pick = JSON.stringify({ kind: 'controlroom', id: `controlroom:${b.id}`, buildingId: b.id });
    addLabel(cl, fg);
  }

  // Cargo bay — objects
  if (b.objects.length) {
    const n = Math.min(b.objects.length, 12);
    const bay = new THREE.Group();
    bay.position.set(W / 2 - 3, 0, -D / 2 + 2.5);
    b.objects.slice(0, n).forEach((o, k) => {
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.9), mat(0xc9a36b, { roughness: 0.9 }));
      crate.position.set((k % 4) * 1.1 - 1.6, 0.45 + Math.floor(k / 4) * 0.95, 0);
      crate.userData.pick = { kind: 'object', id: o.id, buildingId: b.id } as Pickable;
      bay.add(crate);
      items.set(o.id, crate);
    });
    fg.add(bay);
    const ol = label(`📦 Cargo Bay<span class="sub">${b.objects.length} object${b.objects.length === 1 ? '' : 's'}</span>`, 'lbl small');
    ol.position.set(bay.position.x, 3.6, bay.position.z);
    ol.element.dataset.pick = JSON.stringify({ kind: 'object', id: b.objects[0].id, buildingId: b.id });
    addLabel(ol, fg);
  }

  // Storage halls (database)
  if (b.kind === 'database') {
    b.halls.forEach((h) => {
      const hall = new THREE.Mesh(new THREE.BoxGeometry(6, 2.2, 3.2), mat(h.inferred ? 0x4a5670 : 0x2f6fbf, { transparent: true, opacity: 0.45, roughness: 0.5 }));
      hall.position.set(h.position.x, 1.1, h.position.z);
      hall.userData.pick = { kind: 'hall', id: h.id, buildingId: b.id } as Pickable;
      fg.add(hall);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(hall.geometry), new THREE.LineBasicMaterial({ color: 0x8fb8ff }));
      edges.position.copy(hall.position);
      fg.add(edges);
      items.set(h.id, hall);
      const hl = label(`🗄 ${h.name}<span class="sub">${h.columns.length} column${h.columns.length === 1 ? '' : 's'}${h.inferred ? ' · inferred from code' : ''}</span>`, 'lbl small');
      hl.position.set(h.position.x, 2.9, h.position.z);
      hl.element.dataset.pick = JSON.stringify({ kind: 'hall', id: h.id, buildingId: b.id });
      addLabel(hl, fg);
      // columns as shelves
      h.columns.slice(0, 24).forEach((c, k) => {
        const plate = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.16, 0.6), mat(c.pk ? 0xf5c04a : c.fk ? 0x8fd68f : 0xd8e2f0));
        plate.position.set(h.position.x - 2.4 + (k % 6) * 0.96, 0.25 + Math.floor(k / 6) * 0.45, h.position.z);
        plate.userData.pick = { kind: 'column', id: c.id, buildingId: b.id } as Pickable;
        fg.add(plate);
        items.set(c.id, plate);
      });
    });
  }
  // Topics as tracks (broker)
  if (b.kind === 'broker') {
    b.topics.forEach((t, k) => {
      const z = -D / 2 + 4 + k * 3;
      const track = new THREE.Mesh(new THREE.BoxGeometry(W - 6, 0.12, 1.2), mat(0x5a4636));
      track.position.set(0, 0.06, z);
      track.userData.pick = { kind: 'topic', id: t.id, buildingId: b.id } as Pickable;
      fg.add(track);
      for (const off of [-0.35, 0.35]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(W - 6, 0.08, 0.1), mat(0xc9ced6, { metalness: 0.7, roughness: 0.3 }));
        rail.position.set(0, 0.16, z + off);
        fg.add(rail);
      }
      items.set(t.id, track);
      const tl = label(`🚂 ${t.name}<span class="sub">${t.producers.join(', ') || '?'} → ${t.consumers.join(', ') || '(no consumer)'}</span>`, 'lbl small');
      tl.position.set(0, 1.4, z);
      tl.element.dataset.pick = JSON.stringify({ kind: 'topic', id: t.id, buildingId: b.id });
      addLabel(tl, fg);
    });
  }
}
