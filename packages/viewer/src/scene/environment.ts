/**
 * Environment — day/night cycle and weather (P2). Purely atmospheric; carries no software meaning,
 * so it defaults to a calm day and is opt-in.
 */
import * as THREE from 'three';
import type { Viewer } from './viewer';

export type Weather = 'clear' | 'rain' | 'snow' | 'fog';

const lerpColor = (a: number, b: number, t: number) => new THREE.Color(a).lerp(new THREE.Color(b), t);

export class Environment {
  /** 0..24 hours */
  hour = 13;
  auto = false; // day/night cycle running
  speed = 60; // seconds of sim per real second when auto
  weather: Weather = 'clear';
  private particles?: THREE.Points;
  private velocities?: Float32Array;
  private baseFog: number;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private windowMats: THREE.MeshStandardMaterial[] = [];
  onChange?: () => void;

  constructor(private viewer: Viewer) {
    this.hemi = viewer.worldScene.children.find((o) => (o as THREE.HemisphereLight).isHemisphereLight) as THREE.HemisphereLight;
    this.sun = viewer.worldScene.userData.sun as THREE.DirectionalLight;
    this.baseFog = (viewer.worldScene.fog as THREE.FogExp2).density;
    const saved = localStorage.getItem('voyage:env');
    if (saved) {
      try {
        const j = JSON.parse(saved);
        this.hour = j.hour ?? this.hour;
        this.auto = !!j.auto;
        this.weather = j.weather ?? 'clear';
      } catch { /* ignore */ }
    }
    this.apply();
  }
  private save() {
    localStorage.setItem('voyage:env', JSON.stringify({ hour: this.hour, auto: this.auto, weather: this.weather }));
  }
  collectWindows() {
    this.windowMats = [];
    this.viewer.world?.root.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m && !Array.isArray(m) && m.map) this.windowMats.push(m);
    });
    this.apply();
  }
  setHour(h: number) {
    this.hour = ((h % 24) + 24) % 24;
    this.apply();
    this.save();
  }
  setAuto(a: boolean) {
    this.auto = a;
    this.save();
  }
  setWeather(w: Weather) {
    this.weather = w;
    this.rebuildParticles();
    this.apply();
    this.save();
  }
  /** daylight factor 0 (night) .. 1 (noon) */
  get daylight() {
    const h = this.hour;
    if (h < 5 || h > 21) return 0;
    if (h < 8) return (h - 5) / 3;
    if (h > 18) return (21 - h) / 3;
    return 1;
  }
  get label() {
    const h = Math.floor(this.hour);
    const m = Math.floor((this.hour - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  apply() {
    const d = this.daylight;
    const dusk = d > 0 && d < 1 ? 1 - Math.abs(d - 0.5) * 2 : 0; // 1 around dawn/dusk
    const sky = lerpColor(0x05070d, 0x0b0f19, 0.4).lerp(lerpColor(0x1a2233, 0x2a3f66, d), d);
    const skyDusk = sky.clone().lerp(new THREE.Color(0x4a2f3d), dusk * 0.5);
    const rainy = this.weather === 'rain' || this.weather === 'fog' || this.weather === 'snow';
    const bg = rainy ? skyDusk.clone().lerp(new THREE.Color(0x0e131c), 0.5) : skyDusk;
    this.viewer.worldScene.background = bg;
    const fog = this.viewer.worldScene.fog as THREE.FogExp2;
    fog.color = bg;
    fog.density = this.baseFog * (this.weather === 'fog' ? 4.5 : rainy ? 1.8 : 1);
    // sun
    const ang = ((this.hour - 6) / 12) * Math.PI; // 6h → sunrise (east), 18h → sunset
    this.sun.position.set(Math.cos(ang) * 160, Math.max(8, Math.sin(ang) * 180), 60);
    this.sun.intensity = (0.45 + 1.2 * d) * (rainy ? 0.6 : 1);
    this.sun.color = lerpColor(0xffb070, 0xfff1dc, Math.min(1, d + 0.2)).lerp(new THREE.Color(0x8fa3ff), 1 - d);
    this.hemi.intensity = (0.55 + 0.45 * d) * (rainy ? 0.75 : 1);
    this.viewer.renderer.toneMappingExposure = 0.95 + 0.15 * d;
    // windows glow at night
    const night = 1 - d;
    for (const m of this.windowMats) {
      m.emissive = new THREE.Color(0xffe4a8);
      m.emissiveIntensity = night * 0.9;
      m.emissiveMap = m.map;
      m.needsUpdate = true;
    }
    this.onChange?.();
  }
  private rebuildParticles() {
    if (this.particles) {
      this.viewer.worldScene.remove(this.particles);
      this.particles.geometry.dispose();
      (this.particles.material as THREE.Material).dispose();
      this.particles = undefined;
    }
    if (this.weather !== 'rain' && this.weather !== 'snow') return;
    const n = this.weather === 'rain' ? 4000 : 2500;
    const pos = new Float32Array(n * 3);
    this.velocities = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 240;
      pos[i * 3 + 1] = Math.random() * 90;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 240;
      this.velocities[i] = this.weather === 'rain' ? 40 + Math.random() * 30 : 3 + Math.random() * 3;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color: this.weather === 'rain' ? 0x9fc3ff : 0xffffff, size: this.weather === 'rain' ? 0.35 : 0.6, transparent: true, opacity: this.weather === 'rain' ? 0.55 : 0.85, depthWrite: false, sizeAttenuation: true });
    this.particles = new THREE.Points(geo, mat);
    this.viewer.worldScene.add(this.particles);
  }
  update(dt: number) {
    if (this.auto) {
      this.hour = (this.hour + (dt * this.speed) / 3600) % 24;
      this.apply();
    }
    if (this.particles && this.velocities) {
      const cam = this.viewer.camera.position;
      this.particles.position.set(cam.x, 0, cam.z);
      const attr = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = attr.array as Float32Array;
      const drift = this.weather === 'snow' ? Math.sin(performance.now() / 900) * 2 : 0;
      for (let i = 0; i < this.velocities.length; i++) {
        arr[i * 3 + 1] -= this.velocities[i] * dt;
        arr[i * 3] += drift * dt;
        if (arr[i * 3 + 1] < 0) {
          arr[i * 3 + 1] = 80 + Math.random() * 10;
          arr[i * 3] = (Math.random() - 0.5) * 240;
          arr[i * 3 + 2] = (Math.random() - 0.5) * 240;
        }
      }
      attr.needsUpdate = true;
    }
  }
}
