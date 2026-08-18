import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { World, Building, Road } from '../types';
import { buildBuilding, buildDoors, buildRoad, type Pickable } from './meshes';

export interface WorldObjects {
  root: THREE.Group;
  buildings: Map<string, THREE.Group>;
  doors: Map<string, THREE.Group>;
  roads: Map<string, THREE.Group>;
  districts: Map<string, THREE.Group>;
  labels: Map<string, CSS2DObject>; // key: building id / district id / road id
  ground: THREE.Mesh;
}

export function label(html: string, cls = 'lbl'): CSS2DObject {
  const el = document.createElement('div');
  el.className = cls;
  el.innerHTML = html;
  const o = new CSS2DObject(el);
  o.center.set(0.5, 1);
  return o;
}

export function buildWorld(world: World): WorldObjects {
  const root = new THREE.Group();
  const buildings = new Map<string, THREE.Group>();
  const doors = new Map<string, THREE.Group>();
  const roads = new Map<string, THREE.Group>();
  const districts = new Map<string, THREE.Group>();
  const labels = new Map<string, CSS2DObject>();

  // ground
  const size = Math.max(world.bounds.maxX - world.bounds.minX, world.bounds.maxZ - world.bounds.minZ) + 200;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ color: 0x1b2430, roughness: 1, transparent: true, opacity: 0.86 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set((world.bounds.minX + world.bounds.maxX) / 2, 0, (world.bounds.minZ + world.bounds.maxZ) / 2);
  ground.receiveShadow = true;
  ground.userData.pick = { kind: 'ground', id: 'ground' };
  root.add(ground);
  // underground plane (so pipes are seen against something)
  const under = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ color: 0x0a0e15, roughness: 1 }));
  under.rotation.x = -Math.PI / 2;
  under.position.set(ground.position.x, -1.2, ground.position.z);
  root.add(under);
  const grid = new THREE.GridHelper(size, Math.round(size / 10), 0x2a3646, 0x1f2937);
  grid.position.set(ground.position.x, 0.01, ground.position.z);
  (grid.material as THREE.Material).transparent = true;
  (grid.material as THREE.Material).opacity = 0.35;
  root.add(grid);

  // districts
  for (const d of world.districts) {
    const g = new THREE.Group();
    const color = new THREE.Color(d.color);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(d.rect.w, 0.12, d.rect.d), new THREE.MeshStandardMaterial({ color, transparent: true, opacity: d.outside ? 0.0 : 0.16, roughness: 1, depthWrite: !d.outside }));
    slab.position.set(d.rect.x + d.rect.w / 2, 0.02, d.rect.z + d.rect.d / 2);
    slab.receiveShadow = true;
    slab.userData.pick = { kind: 'district', id: d.id } as Pickable;
    g.add(slab);
    if (!d.outside) {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(d.rect.w, d.rect.d)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.6 }));
      edges.rotation.x = -Math.PI / 2;
      edges.position.set(slab.position.x, 0.1, slab.position.z);
      g.add(edges);
    } else {
      // dashed horizon ring marking the edge of the world
      const ring = new THREE.Mesh(new THREE.RingGeometry(d.rect.w / 2 - 10, d.rect.w / 2 - 9.4, 96), new THREE.MeshBasicMaterial({ color: 0x3a4658, transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(slab.position.x, 0.05, slab.position.z);
      g.add(ring);
      slab.visible = false;
    }
    const lbl = label(`${d.outside ? '🌐 ' : ''}${d.name}<span class="sub">${d.buildingIds.length} building${d.buildingIds.length === 1 ? '' : 's'}</span>`, 'lbl district');
    lbl.position.set(slab.position.x, 0.5, d.outside ? d.rect.z + d.rect.d - 6 : d.rect.z + 1.5);
    lbl.center.set(0.5, 1);
    lbl.element.dataset.pick = JSON.stringify({ kind: 'district', id: d.id });
    g.add(lbl);
    labels.set(d.id, lbl);
    root.add(g);
    districts.set(d.id, g);
  }

  // buildings
  const byId = new Map<string, Building>();
  for (const b of world.buildings) {
    byId.set(b.id, b);
    const g = buildBuilding(b);
    root.add(g);
    buildings.set(b.id, g);
    const dg = buildDoors(b);
    dg.position.copy(g.position);
    dg.visible = false;
    root.add(dg);
    doors.set(b.id, dg);
    const lbl = label(buildingLabelHtml(b), 'lbl');
    lbl.position.set(b.position.x, b.size.h + 1.2, b.position.z);
    lbl.element.dataset.pick = JSON.stringify({ kind: 'building', id: b.id });
    root.add(lbl);
    labels.set(b.id, lbl);
    // door labels
    b.doors.slice(0, 6).forEach((door, i, arr) => {
      const spacing = Math.min(1.4, (b.size.w - 0.6) / Math.max(1, arr.length));
      const x = -((arr.length - 1) * spacing) / 2 + i * spacing;
      const dl = label(`<span class="m ${door.method}">${door.method}</span> ${door.path}`, 'lbl door');
      dl.position.set(x, 2.1 + (i % 2) * 0.5, b.size.d / 2 + 0.3);
      dl.element.dataset.pick = JSON.stringify({ kind: 'door', id: door.id, buildingId: b.id });
      dg.add(dl);
    });
  }

  // roads
  for (const r of world.roads) {
    const from = byId.get(r.from)!;
    const to = byId.get(r.to)!;
    const g = buildRoad(r, from.size.h, to.size.h);
    root.add(g);
    roads.set(r.id, g);
    const mid = { x: (r.points[0].x + r.points[1].x) / 2, z: (r.points[0].z + r.points[1].z) / 2 };
    const lbl = label(roadLabelHtml(r), 'lbl road');
    lbl.position.set(mid.x, r.type === 'energy' ? 2.4 : r.type === 'bridge' ? 15 + Math.hypot(r.points[1].x - r.points[0].x, r.points[1].z - r.points[0].z) * 0.06 : 0.9, mid.z);
    lbl.element.dataset.pick = JSON.stringify({ kind: 'road', id: r.id });
    lbl.visible = false;
    root.add(lbl);
    labels.set(r.id, lbl);
  }

  return { root, buildings, doors, roads, districts, labels, ground };
}

export function buildingLabelHtml(b: Building): string {
  const icon = b.style?.emoji ?? ({ backend: '🏢', engine: '🏭', worker: '🏭', frontend: '🏪', gateway: '🏛', library: '🏠', database: '🛢', broker: '🚉', external: '🌐' }[b.kind] ?? '🏢');
  const badge = b.status === 'isolated' ? '<span class="badge isolated">🏝 LONELY ISLAND</span>' : b.status === 'deprecated' ? '<span class="badge deprecated">deprecated</span>' : '';
  const sub =
    b.kind === 'database'
      ? `${b.halls.length} tables`
      : b.kind === 'broker'
        ? `${b.topics.length} topics`
        : b.kind === 'external'
          ? 'external'
          : `${b.summary.endpoints} endpoints · ${b.summary.dependencies} deps`;
  return `${icon} ${b.name}${badge}<span class="sub">${sub}</span>`;
}

export function roadLabelHtml(r: Road): string {
  const icons: Record<string, string> = { road: '🛣', express: '🛤', energy: '⚡', railway: '🚂', logistics: '🚚', pipe: '🔵', cargo: '🚛', corridor: '🚶', bridge: '🌉' };
  const n = (r.meta.calls as any[])?.length ?? 1;
  return `${icons[r.type] ?? ''} ${r.label}${n > 1 ? ` <span class="sub">+${n - 1} more</span>` : ''}`;
}
