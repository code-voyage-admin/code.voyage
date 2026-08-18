/** Sky & traveller settings popover: day/night, weather, avatar (P2 — atmosphere only). */
import type { Environment, Weather } from '../scene/environment';
import { AVATARS, type Profile } from './traveller';
import { esc } from './inspector';

export class SkyPanel {
  private pop: HTMLElement;
  private btn: HTMLButtonElement;
  onProfile?: (p: Profile) => void;
  constructor(private env: Environment, private profile: Profile) {
    this.btn = document.createElement('button');
    this.btn.className = 'ghost';
    this.btn.title = 'Sky, weather & avatar';
    document.querySelector('#topbar .controls')!.insertBefore(this.btn, document.getElementById('btn-connect'));
    this.pop = document.createElement('div');
    this.pop.id = 'sky-pop';
    this.pop.classList.add('hidden');
    document.getElementById('viewport')!.appendChild(this.pop);
    this.btn.addEventListener('click', () => { this.pop.classList.toggle('hidden'); this.render(); });
    env.onChange = () => this.updateBtn();
    this.updateBtn();
    this.pop.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.id === 'sky-hour') { env.setHour(Number(t.value)); this.pop.querySelector('#sky-time')!.textContent = env.label; }
      if (t.id === 'sky-name') { profile.name = t.value.slice(0, 24); localStorage.setItem('voyage:profile', JSON.stringify(profile)); this.onProfile?.(profile); }
    });
    this.pop.addEventListener('click', (e) => {
      const el = e.target as HTMLElement;
      const w = el.closest('[data-weather]') as HTMLElement | null;
      if (w) { env.setWeather(w.dataset.weather as Weather); this.render(); }
      const a = el.closest('[data-avatar]') as HTMLElement | null;
      if (a) { profile.avatar = a.dataset.avatar!; localStorage.setItem('voyage:profile', JSON.stringify(profile)); this.onProfile?.(profile); this.render(); }
      const p = el.closest('[data-preset-hour]') as HTMLElement | null;
      if (p) { env.setAuto(false); env.setHour(Number(p.dataset.presetHour)); this.render(); }
      if (el.id === 'sky-auto') { env.setAuto((el as HTMLInputElement).checked); }
      if (el.closest('[data-close]')) this.pop.classList.add('hidden');
    });
  }
  private updateBtn() {
    const icon = this.env.weather === 'rain' ? '🌧' : this.env.weather === 'snow' ? '🌨' : this.env.weather === 'fog' ? '🌫' : this.env.daylight === 0 ? '🌙' : this.env.daylight < 1 ? '🌇' : '☀️';
    this.btn.textContent = `${icon} ${this.env.label}`;
  }
  render() {
    const e = this.env;
    this.pop.innerHTML = `<div class="panel-title" style="margin:0 0 6px;display:flex;justify-content:space-between">SKY & TRAVELLER <a data-close style="cursor:pointer;color:var(--muted)">✕</a></div>
      <label class="row-lbl">Time of day <b id="sky-time">${e.label}</b></label>
      <input id="sky-hour" type="range" min="0" max="24" step="0.25" value="${e.hour}" style="width:100%" />
      <div class="presets"><button data-preset-hour="7">🌅 Dawn</button><button data-preset-hour="13">☀️ Day</button><button data-preset-hour="19">🌇 Dusk</button><button data-preset-hour="23">🌙 Night</button></div>
      <label class="check" style="margin:6px 0"><input id="sky-auto" type="checkbox" ${e.auto ? 'checked' : ''}/> Day/night cycle</label>
      <div class="panel-title" style="margin:8px 0 4px">WEATHER</div>
      <div class="presets">${(['clear', 'rain', 'snow', 'fog'] as Weather[]).map((w) => `<button data-weather="${w}" class="${e.weather === w ? 'primary' : ''}">${{ clear: '☀️ Clear', rain: '🌧 Rain', snow: '🌨 Snow', fog: '🌫 Fog' }[w]}</button>`).join('')}</div>
      <div class="panel-title" style="margin:10px 0 4px">YOUR AVATAR</div>
      <div class="avatars">${AVATARS.map((a) => `<button data-avatar="${a}" class="${this.profile.avatar === a ? 'primary' : ''}">${a}</button>`).join('')}</div>
      <input id="sky-name" type="text" value="${esc(this.profile.name)}" placeholder="Traveller name" style="margin-top:6px" />
      <div class="muted" style="margin-top:6px;font-size:11px">Other travellers connected to this engine see your avatar in the world and on the mini-map.</div>`;
  }
}
