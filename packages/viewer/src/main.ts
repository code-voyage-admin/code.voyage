import './style.css';
import { analyze, getState, getWorld, type WorldPayload } from './api';
import { store, type Selection } from './state';
import { Viewer } from './scene/viewer';
import { Inspector, type InspectorActions } from './ui/inspector';
import { Navigator } from './ui/navigator';
import { Search } from './ui/search';
import { hideLoading, initModal, showBanner, showLoading } from './ui/overlays';
import { VoyagePlayer } from './scene/voyage-player';
import { PlayerBar } from './ui/voyage-panel';
import { MiniMap } from './ui/minimap';
import { LayersPanel } from './ui/layers';
import { AskTheWorld } from './ui/ask';
import { Environment } from './scene/environment';
import { Trains } from './scene/trains';
import { Achievements, Presence, loadProfile } from './ui/traveller';
import { SkyPanel } from './ui/sky';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const labels = document.getElementById('labels')!;
const viewer = new Viewer(canvas, labels);
initModal();

const actions: InspectorActions = {
  focusBuilding: (id) => {
    const b = store.building(id);
    if (b) viewer.focusBuilding(b);
  },
  focusRoad: (id) => viewer.focusRoad(id),
  focusDistrict: (id) => viewer.focusDistrict(id),
  enter: (id, floor = 0) => {
    const b = store.building(id);
    if (!b) return;
    if (store.inside?.id === id) viewer.focusFloor(floor);
    else viewer.enterBuilding(b, floor);
  },
  exit: () => viewer.leaveInterior(true),
  select: (sel: Selection) => store.select(sel),
  focusInterior: (id) => viewer.focusInteriorItem(id),
};
viewer.onEnterRequest = (b) => actions.enter(b.id, 0);

const inspector = new Inspector(actions);
const navigator = new Navigator(actions);
const search = new Search(actions);

// ------------------------------------------------------------ V0.2: voyages
const player = new VoyagePlayer(viewer);
const playerBar = new PlayerBar(player);
void playerBar;
inspector.player = player;
inspector.highlightBuildings = (ids) => {
  if (!ids) {
    if (store.voyage && store.voyageStep >= 0) viewer.highlightOverride = { buildings: new Set(store.voyage.buildingIds), roads: new Set(store.voyage.roadIds), current: store.voyage.steps[store.voyageStep]?.buildingId };
    else viewer.highlightOverride = null;
  } else {
    const set = new Set(ids);
    const roads = new Set(store.world?.roads.filter((r) => set.has(r.from) && set.has(r.to)).map((r) => r.id) ?? []);
    viewer.highlightOverride = { buildings: set, roads };
  }
  viewer.refreshHighlight();
};
function selectVoyage(id: string, field?: string) {
  const v = store.voyageById(id);
  if (!v) return;
  if (store.inside) actions.exit();
  player.stop();
  store.setVoyage(v);
  store.select(undefined);
  if (field) {
    store.fieldFocus = field;
    const f = v.fields.find((x) => x.name === field);
    inspector.highlightBuildings(f ? f.buildingIds : null);
    store.emit('voyage');
  }
  actions.focusBuilding(v.origin.buildingId);
}
navigator.onVoyage = (id) => selectVoyage(id);
const minimap = new MiniMap(viewer);
const layersPanel = new LayersPanel();
void layersPanel;
const ask = new AskTheWorld({
  select: (sel) => store.select(sel),
  focusBuilding: actions.focusBuilding,
  focusRoad: actions.focusRoad,
  enter: actions.enter,
  focusInterior: actions.focusInterior,
  selectVoyage,
  jumpToStep: (i) => { if (store.voyage) { if (store.voyageStep < 0) player.start(store.voyage); player.jumpTo(i); } },
  highlightBuildings: (ids) => inspector.highlightBuildings(ids),
});
void ask;
// ------------------------------------------------------------ P2: atmosphere, trains, traveller identity, presence, achievements
const env = new Environment(viewer);
const trains = new Trains(viewer.worldScene);
const profile = loadProfile();
const sky = new SkyPanel(env, profile);
const achievements = new Achievements();
const presence = new Presence(viewer, profile);
sky.onProfile = () => minimap.render?.();
store.on('world', () => {
  env.collectWindows();
  trains.build(store.world?.roads ?? []);
});
store.on('layers', () => trains.setVisible(store.layers.queues && store.layers.routes));
store.on('inside', () => trains.setVisible(!store.inside && store.layers.queues));
minimap.avatar = () => profile.avatar;
minimap.others = () => [...presence.others.values()];
viewer.onFrame = (now, dt) => {
  player.update(now, dt);
  minimap.update();
  env.update(dt);
  trains.update(dt);
  if (env.daylight === 0) achievements.unlock('night');
};
document.addEventListener('voyage:ask', () => achievements.unlock('ask'));
document.addEventListener('voyage:teleport', () => achievements.unlock('teleport'));
document.addEventListener('voyage:code', () => achievements.unlock('code'));
document.addEventListener('voyage:blueprint', () => achievements.unlock('blueprint'));
store.on('world', () => viewer.applyLayers());
search.onVoyage = (id, field) => selectVoyage(id, field);
store.on('selection', () => {
  // selecting something else while a voyage is merely selected (not playing) deselects the voyage
  if (store.voyage && store.voyageStep < 0 && store.selection && store.selection.kind !== 'voyage') store.setVoyage(undefined);
});

// ------------------------------------------------------------ mode toggle & shortcuts
const modeToggle = document.getElementById('mode-toggle')!;
modeToggle.querySelectorAll('button').forEach((btn) =>
  btn.addEventListener('click', () => {
    store.setMode(btn.dataset.mode as 'god' | 'walk');
  }),
);
store.on('mode', () => {
  modeToggle.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.mode === store.mode));
});
document.getElementById('btn-exit')!.addEventListener('click', () => actions.exit());
window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (e.key === 'g' || e.key === 'G') store.setMode('god');
  if (e.key === 'v' || e.key === 'V') store.setMode('walk');
  if (e.key === 'Backspace') { if (store.inside) actions.exit(); }
  if (e.key === 'Enter' && store.selection?.kind === 'building') actions.enter(store.selection.id, 0);
  if (e.key === 'Home' || e.key === 'h' || e.key === 'H') { if (!store.inside) viewer.overview(); }
  if (e.key === 'Escape' && store.mode === 'god' && document.getElementById('modal')!.classList.contains('hidden')) { if (store.voyage && store.voyageStep >= 0) { player.stop(); store.setVoyage(undefined); } else store.select(undefined); }
});

// ------------------------------------------------------------ world loading
function applyWorld(payload: WorldPayload, cinematic: boolean) {
  store.setWorld(payload.world, payload.graph, payload.root);
  viewer.setWorld(payload.world);
  document.getElementById('world-name')!.textContent = `· ${payload.world.name}`;
  document.title = `${payload.world.name} — Code.Voyage`;
  if (cinematic) {
    viewer.reveal(payload.world);
    setTimeout(() => showBanner(), 900);
  } else viewer.overview();
}

const connectEl = document.getElementById('connect')!;
const repoInput = document.getElementById('repo-path') as HTMLInputElement;
const errEl = document.getElementById('connect-error')!;
document.getElementById('btn-connect')!.addEventListener('click', () => {
  connectEl.classList.remove('hidden');
  repoInput.focus();
});
document.getElementById('btn-cancel-connect')!.addEventListener('click', () => connectEl.classList.add('hidden'));
document.getElementById('btn-demo')!.addEventListener('click', () => runAnalysis('self'));
document.getElementById('btn-analyze')!.addEventListener('click', () => runAnalysis(repoInput.value.trim()));
repoInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runAnalysis(repoInput.value.trim());
});

async function runAnalysis(path: string) {
  if (!path) {
    errEl.textContent = 'Please enter a repository path.';
    errEl.classList.remove('hidden');
    return;
  }
  errEl.classList.add('hidden');
  connectEl.classList.add('hidden');
  const ai = (document.getElementById('use-ai') as HTMLInputElement).checked;
  const lines: string[] = [];
  showLoading(['Setting sail — connecting repository...']);
  try {
    const payload = await analyze(path, ai, (m) => {
      lines.push(m);
      showLoading(lines.slice(-8));
    });
    lines.push('Drawing the world map...', 'World ready.');
    showLoading(lines.slice(-8));
    await new Promise((r) => setTimeout(r, 500));
    hideLoading();
    localStorage.setItem('voyage:lastPath', path);
    applyWorld(payload, true);
  } catch (e) {
    hideLoading();
    connectEl.classList.remove('hidden');
    errEl.textContent = (e as Error).message;
    errEl.classList.remove('hidden');
  }
}

async function boot() {
  repoInput.value = localStorage.getItem('voyage:lastPath') ?? '';
  try {
    const st = await getState();
    if (st.ready) {
      const payload = await getWorld();
      connectEl.classList.add('hidden');
      applyWorld(payload, true);
      setTimeout(() => showBanner(), 900);
      return;
    }
    if (st.analyzing) {
      connectEl.classList.add('hidden');
      showLoading(st.log.slice(-8));
      const poll = setInterval(async () => {
        const s2 = await getState();
        showLoading(s2.log.slice(-8));
        if (s2.ready) {
          clearInterval(poll);
          hideLoading();
          applyWorld(await getWorld(), true);
        } else if (!s2.analyzing) {
          clearInterval(poll);
          hideLoading();
          connectEl.classList.remove('hidden');
        }
      }, 700);
      return;
    }
    if (st.root && !repoInput.value) repoInput.value = st.root;
    document.getElementById('btn-cancel-connect')!.classList.add('hidden');
    connectEl.classList.remove('hidden');
  } catch (e) {
    connectEl.classList.remove('hidden');
    errEl.textContent = `Engine not reachable. Start it with:  pnpm serve  (or: voyage serve <repo>)\n${(e as Error).message}`;
    errEl.classList.remove('hidden');
  }
}
store.on('world', () => document.getElementById('btn-cancel-connect')!.classList.remove('hidden'));
boot();
