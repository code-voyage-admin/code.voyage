import * as THREE from 'three';
import type { Building, Road } from '../types';

export const KIND_COLORS: Record<string, number> = {
  backend: 0x9aa5b1,
  engine: 0xc9a36b,
  worker: 0xb8955e,
  frontend: 0xf0c674,
  gateway: 0xd9d2c5,
  library: 0xa8b8a0,
  database: 0x3f8fd6,
  broker: 0x7c6f64,
  external: 0x5a6270,
};
export const STATUS_COLORS: Record<string, number> = {
  isolated: 0x5c3d2e,
  deprecated: 0x55595e,
  error: 0xc0392b,
  warning: 0xd9a63a,
  offline: 0x2b2f36,
};
export const ROAD_STYLE: Record<string, { color: number; width: number; y: number; emissive?: number; dashed?: boolean }> = {
  road: { color: 0xb8bcc4, width: 1.3, y: 0.06 },
  express: { color: 0xf4d35e, width: 1.5, y: 0.07 },
  energy: { color: 0x5ee6ff, width: 0.35, y: 1.6, emissive: 0x5ee6ff },
  railway: { color: 0x8b5a2b, width: 1.6, y: 0.06 },
  logistics: { color: 0xe69a4b, width: 1.2, y: 0.06, dashed: true },
  pipe: { color: 0x2f7fd9, width: 0.7, y: -0.55, emissive: 0x1b4f8a },
  cargo: { color: 0xa0a0a0, width: 1.0, y: 0.06 },
  corridor: { color: 0xc8d6e5, width: 0.5, y: 0.04, dashed: true },
  bridge: { color: 0x8895a7, width: 0.5, y: 0.06 },
};

export interface Pickable {
  kind: string;
  id: string;
  buildingId?: string;
}

const geoCache = new Map<string, THREE.BufferGeometry>();
function box(w: number, h: number, d: number) {
  const k = `b${w},${h},${d}`;
  if (!geoCache.has(k)) geoCache.set(k, new THREE.BoxGeometry(w, h, d));
  return geoCache.get(k)!;
}

function windowTexture(color: number, lit = true): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#' + new THREE.Color(color).getHexString();
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = lit ? 'rgba(255,240,190,0.75)' : 'rgba(0,0,0,0.35)';
  for (let y = 8; y < 60; y += 16) for (let x = 8; x < 60; x += 16) ctx.fillRect(x, y, 8, 10);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
const texCache = new Map<number, THREE.Texture>();
function getWindowTex(color: number) {
  if (!texCache.has(color)) texCache.set(color, windowTexture(color));
  return texCache.get(color)!;
}

export function baseColorFor(b: Building): number {
  if (b.status in STATUS_COLORS) return STATUS_COLORS[b.status];
  if (b.style?.color) { try { return new THREE.Color(b.style.color).getHex(); } catch { /* ignore */ } }
  return KIND_COLORS[b.kind] ?? 0x9aa5b1;
}

/** Build a building group. All materials are unique so we can dim/highlight per building. */
export function buildBuilding(b: Building): THREE.Group {
  const g = new THREE.Group();
  const color = baseColorFor(b);
  const { w, h, d } = b.size;
  const dim = b.status === 'isolated' || b.status === 'deprecated';
  const mat = (c = color, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, metalness: 0.08, ...extra });
  const add = (mesh: THREE.Mesh) => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.pick = { kind: 'building', id: b.id } as Pickable;
    g.add(mesh);
    return mesh;
  };
  switch (b.kind) {
    case 'database': {
      const r = w / 2;
      const body = add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 24), mat(color, { metalness: 0.35, roughness: 0.4 })));
      body.position.y = h / 2;
      const dome = add(new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat(color, { metalness: 0.35, roughness: 0.4 })));
      dome.position.y = h;
      // rings
      for (let i = 1; i <= 2; i++) {
        const ring = add(new THREE.Mesh(new THREE.TorusGeometry(r + 0.05, 0.08, 6, 32), mat(0x223a55)));
        ring.rotation.x = Math.PI / 2;
        ring.position.y = (h / 3) * i;
      }
      // hall count plate
      break;
    }
    case 'broker': {
      const body = add(new THREE.Mesh(box(w, h * 0.7, d), mat(color)));
      body.position.y = (h * 0.7) / 2;
      const roofGeo = new THREE.CylinderGeometry(d / 2 + 0.2, d / 2 + 0.2, w + 0.4, 24, 1, false, 0, Math.PI);
      roofGeo.rotateZ(Math.PI / 2);
      const roof = add(new THREE.Mesh(roofGeo, mat(0x3b342e, { roughness: 0.6, side: THREE.DoubleSide })));
      roof.position.y = h * 0.7;
      // platform + rails
      const platform = add(new THREE.Mesh(box(w + 2, 0.3, d + 3), mat(0x555a60)));
      platform.position.y = 0.15;
      for (const off of [-0.6, 0.6]) {
        const rail = add(new THREE.Mesh(box(w + 6, 0.12, 0.15), mat(0xbfc7cf, { metalness: 0.7, roughness: 0.3 })));
        rail.position.set(0, 0.36, d / 2 + 1.2 + off);
      }
      break;
    }
    case 'external': {
      const body = add(new THREE.Mesh(box(w, h, d), mat(color, { transparent: true, opacity: 0.55, roughness: 0.9 })));
      body.position.y = h / 2;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box(w, h, d)), new THREE.LineBasicMaterial({ color: 0xaab4c4 }));
      edges.position.y = h / 2;
      g.add(edges);
      const globe = add(new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 12), mat(0x8fb3ff, { emissive: 0x2a4a80, wireframe: true })));
      globe.position.y = h + 1.4;
      break;
    }
    case 'frontend': {
      const body = add(new THREE.Mesh(box(w, h, d), mat(color, { map: getWindowTex(color) })));
      body.position.y = h / 2;
      const awning = add(new THREE.Mesh(box(w + 0.6, 0.15, 1.6), mat(0xe25c5c)));
      awning.position.set(0, h * 0.55, d / 2 + 0.6);
      awning.rotation.x = 0.35;
      const sign = add(new THREE.Mesh(box(w * 0.7, 0.9, 0.15), mat(0x2b2f36, { emissive: 0x6ea8ff, emissiveIntensity: 0.6 })));
      sign.position.set(0, h + 0.5, d / 2 - 0.2);
      break;
    }
    case 'gateway': {
      const body = add(new THREE.Mesh(box(w, h, d), mat(color)));
      body.position.y = h / 2;
      const roof = add(new THREE.Mesh(box(w + 1.2, 0.5, d + 1.2), mat(0xbfb6a6)));
      roof.position.y = h + 0.25;
      const cols = Math.max(3, Math.min(6, Math.round(w / 2)));
      for (let i = 0; i < cols; i++) {
        const x = -w / 2 + 0.6 + (i * (w - 1.2)) / (cols - 1);
        const col = add(new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, h, 10), mat(0xe8e2d6)));
        col.position.set(x, h / 2, d / 2 + 0.6);
      }
      const arch = add(new THREE.Mesh(box(w * 0.4, h * 0.6, 0.3), mat(0x1b2130)));
      arch.position.set(0, h * 0.3, d / 2 + 0.05);
      break;
    }
    case 'library': {
      const body = add(new THREE.Mesh(box(w, h, d), mat(color)));
      body.position.y = h / 2;
      const roof = add(new THREE.Mesh(new THREE.ConeGeometry(Math.max(w, d) * 0.78, h * 0.5, 4), mat(0x8a5a44)));
      roof.position.y = h + h * 0.25;
      roof.rotation.y = Math.PI / 4;
      break;
    }
    case 'engine':
    case 'worker': {
      const body = add(new THREE.Mesh(box(w, h * 0.75, d), mat(color, { map: getWindowTex(color) })));
      body.position.y = (h * 0.75) / 2;
      // sawtooth roof
      const teeth = Math.max(2, Math.round(w / 3));
      for (let i = 0; i < teeth; i++) {
        const tw = w / teeth;
        const r = tw * 0.6;
        const tg = new THREE.CylinderGeometry(r, r, d, 3, 1);
        tg.rotateX(-Math.PI / 2);
        const t = add(new THREE.Mesh(tg, mat(0x6f6459)));
        t.position.set(-w / 2 + tw / 2 + i * tw, h * 0.75 + r * 0.5, 0);
      }
      const chimney = add(new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.6, h * 0.6, 12), mat(0x4a4038)));
      chimney.position.set(w / 2 - 1, h * 0.75 + h * 0.3, -d / 2 + 1);
      break;
    }
    default: {
      // backend office tower with floor bands
      const body = add(new THREE.Mesh(box(w, h, d), mat(color, { map: getWindowTex(color) })));
      body.position.y = h / 2;
      (body.material as THREE.MeshStandardMaterial).map!.repeat.set(Math.max(1, Math.round(w / 3)), Math.max(1, Math.round(h / 3)));
      const roof = add(new THREE.Mesh(box(w * 0.5, 0.6, d * 0.5), mat(0x2b3240)));
      roof.position.y = h + 0.3;
      const base = add(new THREE.Mesh(box(w + 0.8, 0.3, d + 0.8), mat(0x50575f)));
      base.position.y = 0.15;
    }
  }
  if (b.style?.sign) {
    // custom rooftop sign
    const sign = new THREE.Mesh(box(Math.min(w, 8), 0.9, 0.2), new THREE.MeshStandardMaterial({ color: 0x1b2130, emissive: new THREE.Color(b.style.color ?? '#6ea8ff'), emissiveIntensity: 0.6 }));
    sign.position.set(0, h + 1.2, 0);
    g.add(sign);
  }
  if (b.status === 'isolated') {
    // warning post
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 3, 6), new THREE.MeshStandardMaterial({ color: 0x777 }));
    post.position.set(w / 2 + 1.5, 1.5, d / 2 + 1.5);
    g.add(post);
    const sign = new THREE.Mesh(new THREE.ConeGeometry(0.9, 0.9, 3), new THREE.MeshStandardMaterial({ color: 0xffb020, emissive: 0x7a4a00 }));
    sign.position.set(w / 2 + 1.5, 3.3, d / 2 + 1.5);
    sign.rotation.x = Math.PI;
    sign.rotation.y = Math.PI / 6;
    g.add(sign);
    // dead trees around isolated buildings
    for (const [dx, dz] of [[-w / 2 - 1.5, d / 2 + 1], [w / 2 + 1.2, -d / 2 - 1.5], [-w / 2 - 1.8, -d / 2 - 1.2]]) {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.16, 2.2, 5), new THREE.MeshStandardMaterial({ color: 0x4a3a2a }));
      trunk.position.set(dx, 1.1, dz);
      g.add(trunk);
    }
  }
  if (dim) g.traverse((o) => { if ((o as THREE.Mesh).isMesh) ((o as THREE.Mesh).material as THREE.MeshStandardMaterial).roughness = 0.95; });
  g.position.set(b.position.x, 0, b.position.z);
  g.userData.building = b;
  return g;
}

/** Doors on the front (+z) facade of a building. Returns a group positioned relative to the building group. */
export function buildDoors(b: Building): THREE.Group {
  const g = new THREE.Group();
  if (!b.doors.length || b.kind === 'database' || b.kind === 'broker' || b.kind === 'external') return g;
  const maxDoors = 6;
  const shown = b.doors.slice(0, maxDoors);
  const total = shown.length;
  const spacing = Math.min(1.4, (b.size.w - 0.6) / Math.max(1, total));
  const startX = -((total - 1) * spacing) / 2;
  shown.forEach((door, i) => {
    const color = methodColor(door.method);
    const m = new THREE.Mesh(box(0.8, 1.6, 0.14), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.25 }));
    m.position.set(startX + i * spacing, 0.8, b.size.d / 2 + 0.08);
    m.userData.pick = { kind: 'door', id: door.id, buildingId: b.id } as Pickable;
    g.add(m);
    const frame = new THREE.Mesh(box(1.0, 1.8, 0.06), new THREE.MeshStandardMaterial({ color: 0x1b2130 }));
    frame.position.set(startX + i * spacing, 0.9, b.size.d / 2 + 0.02);
    g.add(frame);
  });
  if (b.doors.length > maxDoors) {
    // entrance area sign
    const sign = new THREE.Mesh(box(2.2, 0.5, 0.1), new THREE.MeshStandardMaterial({ color: 0x1b2130, emissive: 0x6ea8ff, emissiveIntensity: 0.4 }));
    sign.position.set(0, 2.2, b.size.d / 2 + 0.1);
    sign.userData.pick = { kind: 'building', id: b.id } as Pickable;
    g.add(sign);
  }
  return g;
}

export function methodColor(method: string): number {
  switch (method) {
    case 'GET': return 0x2ecc71;
    case 'POST': return 0x3b82f6;
    case 'PUT':
    case 'PATCH': return 0xf39c12;
    case 'DELETE': return 0xe74c3c;
    case 'WS': return 0xa55eea;
    case 'GRPC': return 0xd4d43a;
    default: return 0x95a5a6;
  }
}

/** Build a road mesh between two points. */
export function buildRoad(r: Road, fromH: number, toH: number): THREE.Group {
  const g = new THREE.Group();
  const s = ROAD_STYLE[r.type] ?? ROAD_STYLE.road;
  const a = new THREE.Vector3(r.points[0].x, s.y, r.points[0].z);
  const b = new THREE.Vector3(r.points[1].x, s.y, r.points[1].z);
  const dir = b.clone().sub(a);
  const len = dir.length();
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const angle = Math.atan2(dir.x, dir.z);
  const pick = { kind: 'road', id: r.id } as Pickable;
  const mat = new THREE.MeshStandardMaterial({ color: s.color, roughness: 0.9, emissive: s.emissive ?? 0x000000, emissiveIntensity: s.emissive ? 0.6 : 0, transparent: r.type === 'pipe', opacity: r.type === 'pipe' ? 0.9 : 1 });

  if (r.type === 'bridge') {
    // arched bridge leaving the world
    const curve = new THREE.QuadraticBezierCurve3(a, new THREE.Vector3(mid.x, 14 + len * 0.06, mid.z), b);
    mat.transparent = true;
    mat.opacity = 0.55;
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 32, s.width / 2, 6, false), mat);
    tube.userData.pick = pick;
    g.add(tube);
    for (const t of [0.12, 0.88]) {
      const p = curve.getPoint(t);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, p.y, 6), new THREE.MeshStandardMaterial({ color: 0x6b7482, transparent: true, opacity: 0.5 }));
      post.position.set(p.x, p.y / 2, p.z);
      g.add(post);
    }
    addArrow(g, curve.getPoint(0.6), curve.getTangent(0.6), s.color, pick);
    return g;
  }
  if (r.type === 'energy' || r.type === 'pipe') {
    const curve = new THREE.LineCurve3(a, b);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 2, s.width / 2, 8, false), mat);
    tube.userData.pick = pick;
    g.add(tube);
    if (r.type === 'pipe') {
      // access shafts at both ends so the underground pipe is discoverable from above
      for (const p of [a, b]) {
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.25, 12), new THREE.MeshStandardMaterial({ color: 0x1f5fa8, emissive: 0x143d6b, emissiveIntensity: 0.5 }));
        shaft.position.set(p.x, 0.12, p.z);
        shaft.userData.pick = pick;
        g.add(shaft);
      }
      // faint surface marker line
      const marker = new THREE.Mesh(box(0.15, 0.02, len), new THREE.MeshStandardMaterial({ color: 0x2f7fd9, transparent: true, opacity: 0.35 }));
      marker.position.set(mid.x, 0.03, mid.z);
      marker.rotation.y = angle;
      g.add(marker);
    } else {
      // pylons for energy line
      const n = Math.max(2, Math.floor(len / 8));
      for (let i = 0; i <= n; i++) {
        const p = a.clone().lerp(b, i / n);
        const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.1, s.y, 6), new THREE.MeshStandardMaterial({ color: 0x8894a8 }));
        pylon.position.set(p.x, s.y / 2, p.z);
        g.add(pylon);
      }
    }
    addArrow(g, a.clone().lerp(b, 0.6), dir.clone().normalize(), s.color, pick, s.y);
    return g;
  }
  // flat roads
  const slab = new THREE.Mesh(box(s.width, 0.08, len), mat);
  slab.position.copy(mid);
  slab.rotation.y = angle;
  slab.userData.pick = pick;
  slab.receiveShadow = true;
  g.add(slab);
  if (r.type === 'railway') {
    for (const off of [-0.45, 0.45]) {
      const rail = new THREE.Mesh(box(0.12, 0.08, len), new THREE.MeshStandardMaterial({ color: 0xc9ced6, metalness: 0.7, roughness: 0.3 }));
      rail.position.set(mid.x + Math.cos(angle) * off, s.y + 0.06, mid.z - Math.sin(angle) * off);
      rail.rotation.y = angle;
      g.add(rail);
    }
    const sleepers = Math.floor(len / 1.6);
    const sg = new THREE.InstancedMesh(box(1.4, 0.06, 0.4), new THREE.MeshStandardMaterial({ color: 0x4d3a2a }), sleepers);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < sleepers; i++) {
      const p = a.clone().lerp(b, (i + 0.5) / sleepers);
      m4.makeRotationY(angle).setPosition(p.x, s.y + 0.03, p.z);
      sg.setMatrixAt(i, m4);
    }
    g.add(sg);
  } else if (r.type === 'road' || r.type === 'express') {
    // center dashes
    const dashes = Math.floor(len / 3);
    const dg = new THREE.InstancedMesh(box(0.12, 0.02, 1.2), new THREE.MeshStandardMaterial({ color: r.type === 'express' ? 0x222 : 0xffffff }), dashes);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < dashes; i++) {
      const p = a.clone().lerp(b, (i + 0.5) / dashes);
      m4.makeRotationY(angle).setPosition(p.x, s.y + 0.05, p.z);
      dg.setMatrixAt(i, m4);
    }
    g.add(dg);
  } else if (s.dashed) {
    slab.visible = false;
    const dashes = Math.max(1, Math.floor(len / 2));
    const dg = new THREE.InstancedMesh(box(s.width, 0.08, 1.2), mat, dashes);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < dashes; i++) {
      const p = a.clone().lerp(b, (i + 0.5) / dashes);
      m4.makeRotationY(angle).setPosition(p.x, s.y, p.z);
      dg.setMatrixAt(i, m4);
    }
    dg.userData.pick = pick;
    g.add(dg);
    // keep an invisible slab for picking
    slab.visible = true;
    (slab.material as THREE.MeshStandardMaterial).transparent = true;
    (slab.material as THREE.MeshStandardMaterial).opacity = 0.0;
    (slab.material as THREE.MeshStandardMaterial).depthWrite = false;
  }
  addArrow(g, a.clone().lerp(b, 0.62), dir.clone().normalize(), s.color, pick, s.y);
  return g;
}

function addArrow(g: THREE.Group, p: THREE.Vector3, dir: THREE.Vector3, color: number, pick: Pickable, y?: number) {
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.4, 10), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.3 }));
  cone.position.set(p.x, (y ?? p.y) + 0.5, p.z);
  const target = cone.position.clone().add(dir);
  cone.lookAt(target);
  cone.rotateX(Math.PI / 2);
  cone.userData.pick = pick;
  g.add(cone);
}
