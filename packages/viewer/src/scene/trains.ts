/**
 * Advanced shipment visualisation (P2): little trains shuttle on Kafka railways / RabbitMQ logistics
 * routes; during a voyage the cargo rides a shipment train. Trains only exist where a real
 * message route exists — the world grammar still holds.
 */
import * as THREE from 'three';
import type { Road } from '../types';

function box(w: number, h: number, d: number, color: number, emissive = 0) {
  return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: emissive ? 0.8 : 0, roughness: 0.6, metalness: 0.3 }));
}

export function makeTrain(kind: 'railway' | 'logistics'): THREE.Group {
  const g = new THREE.Group();
  if (kind === 'railway') {
    const loco = box(1.4, 0.9, 2.2, 0x8b2f2f);
    loco.position.y = 0.6;
    const cab = box(1.2, 0.6, 0.9, 0x5c1f1f);
    cab.position.set(0, 1.3, -0.5);
    const lamp = box(0.3, 0.3, 0.1, 0xfff1a8, 0xffe08a);
    lamp.position.set(0, 0.7, 1.15);
    g.add(loco, cab, lamp);
    for (let i = 1; i <= 2; i++) {
      const wagon = box(1.2, 0.8, 1.8, 0x6b6f76);
      wagon.position.set(0, 0.55, -2.4 * i);
      g.add(wagon);
    }
  } else {
    const truck = box(1.3, 1.0, 2.6, 0xe69a4b);
    truck.position.y = 0.65;
    const cabin = box(1.2, 0.8, 0.9, 0x3b3f46);
    cabin.position.set(0, 1.4, 0.9);
    g.add(truck, cabin);
  }
  return g;
}

interface Shuttle {
  road: Road;
  group: THREE.Group;
  a: THREE.Vector3;
  b: THREE.Vector3;
  t: number;
  dir: 1 | -1;
  speed: number;
}

export class Trains {
  root = new THREE.Group();
  private shuttles: Shuttle[] = [];
  constructor(scene: THREE.Scene) {
    scene.add(this.root);
  }
  build(roads: Road[]) {
    this.clear();
    for (const r of roads) {
      if (r.type !== 'railway' && r.type !== 'logistics') continue;
      const a = new THREE.Vector3(r.points[0].x, 0.15, r.points[0].z);
      const b = new THREE.Vector3(r.points[1].x, 0.15, r.points[1].z);
      if (a.distanceTo(b) < 8) continue;
      const group = makeTrain(r.type);
      group.userData.pick = { kind: 'road', id: r.id };
      this.root.add(group);
      this.shuttles.push({ road: r, group, a, b, t: Math.random(), dir: 1, speed: (r.type === 'railway' ? 6 : 4.5) / a.distanceTo(b) });
    }
  }
  clear() {
    for (const s of this.shuttles) this.root.remove(s.group);
    this.shuttles = [];
  }
  setVisible(v: boolean) {
    this.root.visible = v;
  }
  update(dt: number) {
    if (!this.root.visible) return;
    for (const s of this.shuttles) {
      s.t += s.dir * s.speed * dt;
      if (s.t > 1) { s.t = 1; s.dir = -1; }
      if (s.t < 0) { s.t = 0; s.dir = 1; }
      const p = s.a.clone().lerp(s.b, s.t);
      s.group.position.copy(p);
      const look = s.dir === 1 ? s.b : s.a;
      s.group.lookAt(look.x, p.y, look.z);
    }
  }
}
