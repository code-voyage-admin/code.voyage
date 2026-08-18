/** World Layers popover + presets. */
import { store, DEFAULT_LAYERS, type Layers } from '../state';

const PRESETS: Record<string, Partial<Layers>> = {
  Architecture: { services: true, apis: false, databases: true, queues: true, externals: true, routes: true, labels: true, classes: false, functions: false, docs: false },
  Data: { services: true, apis: false, databases: true, queues: false, externals: false, routes: true, labels: true, classes: false, functions: false, docs: false },
  API: { services: true, apis: true, databases: false, queues: false, externals: true, routes: true, labels: true, classes: false, functions: false, docs: false },
  Code: { services: true, apis: true, databases: true, queues: true, externals: false, routes: true, labels: true, classes: true, functions: true, docs: false },
  Documentation: { services: true, apis: false, databases: true, queues: true, externals: false, routes: false, labels: true, classes: false, functions: false, docs: true },
  All: { ...DEFAULT_LAYERS },
};
const LABELS: [keyof Layers, string][] = [
  ['services', 'Services (buildings)'],
  ['apis', 'APIs (doors)'],
  ['databases', 'Databases'],
  ['queues', 'Queues / brokers'],
  ['externals', 'External services'],
  ['routes', 'Routes'],
  ['labels', 'Labels'],
  ['classes', 'Classes (rooms) — x-ray on the map, rooms inside'],
  ['functions', 'Functions (machines)'],
  ['docs', 'Documentation markers'],
];

export class LayersPanel {
  private el: HTMLElement;
  private btn: HTMLButtonElement;
  constructor() {
    this.btn = document.createElement('button');
    this.btn.className = 'ghost';
    this.btn.textContent = '◫ LAYERS';
    this.btn.title = 'World layers (L)';
    document.querySelector('#topbar .controls')!.insertBefore(this.btn, document.getElementById('btn-connect'));
    this.el = document.createElement('div');
    this.el.id = 'layers-pop';
    this.el.classList.add('hidden');
    document.getElementById('viewport')!.appendChild(this.el);
    this.btn.addEventListener('click', () => this.toggle());
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'l' || e.key === 'L') this.toggle();
    });
    this.el.addEventListener('change', (e) => {
      const cb = e.target as HTMLInputElement;
      if (cb.dataset.layer) store.setLayers({ [cb.dataset.layer]: cb.checked } as Partial<Layers>);
    });
    this.el.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('[data-preset]') as HTMLElement | null;
      if (b) {
        store.setLayers(PRESETS[b.dataset.preset!]);
        this.render();
      }
    });
    store.on('layers', () => this.render());
  }
  toggle() {
    this.el.classList.toggle('hidden');
    this.render();
  }
  render() {
    const L = store.layers;
    this.el.innerHTML = `<div class="panel-title" style="margin:0 0 6px">WORLD LAYERS</div>${LABELS.map(([k, t]) => `<label><input type="checkbox" data-layer="${k}" ${L[k] ? 'checked' : ''}/> ${t}</label>`).join('')}
      <div class="panel-title" style="margin:8px 0 4px">VIEWS</div><div class="presets">${Object.keys(PRESETS).map((p) => `<button data-preset="${p}">${p}</button>`).join('')}</div>`;
  }
}
