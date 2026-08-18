import { getDoc, getSource } from '../api';
import { esc } from './inspector';

const modal = () => document.getElementById('modal')!;
const modalTitle = () => document.getElementById('modal-title')!;
const modalBody = () => document.getElementById('modal-body')!;

export function initModal() {
  document.getElementById('modal-close')!.addEventListener('click', closeModal);
  modal().addEventListener('click', (e) => {
    if (e.target === modal()) closeModal();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal().classList.contains('hidden')) closeModal();
  });
}
export function closeModal() {
  modal().classList.add('hidden');
}
function openModal(title: string, html: string) {
  modalTitle().textContent = title;
  modalBody().innerHTML = html;
  modal().classList.remove('hidden');
}

export async function showSource(file: string, from?: number, to?: number) {
  document.dispatchEvent(new CustomEvent('voyage:code'));
  openModal(`${file}${from ? `:${from}` : ''}`, '<div class="muted" style="padding:20px">Loading…</div>');
  try {
    const src = await getSource(file, from, to, from ? 8 : 0);
    const [h1, h2] = src.highlight;
    const rows = src.lines.map((l, i) => {
      const n = src.from + i;
      const hl = from && n >= h1 && n <= h2 ? ' hl' : '';
      return `<div class="cline${hl}"><span class="no">${n}</span><pre>${esc(l) || ' '}</pre></div>`;
    });
    openModal(`${file}${from ? `:${from}${to && to !== from ? '–' + to : ''}` : ''}  ·  ${src.total} lines`, `<div class="code">${rows.join('')}</div>`);
    const first = modalBody().querySelector('.hl') as HTMLElement | null;
    first?.scrollIntoView({ block: 'center' });
  } catch (e) {
    openModal(file, `<div class="error" style="padding:20px">${esc((e as Error).message)}</div>`);
  }
}

export async function showDoc(file: string) {
  document.dispatchEvent(new CustomEvent('voyage:blueprint'));
  if (/\.pdf$/i.test(file)) {
    window.open(`/api/doc?file=${encodeURIComponent(file)}`, '_blank');
    return;
  }
  openModal(file, '<div class="muted" style="padding:20px">Loading…</div>');
  try {
    const d = await getDoc(file);
    const isMd = /\.(md|mdx|markdown)$/i.test(file);
    openModal(file, isMd ? `<div class="md">${renderMarkdown(d.text)}</div>` : `<div class="code">${d.text.split('\n').map((l, i) => `<div class="cline"><span class="no">${i + 1}</span><pre>${esc(l) || ' '}</pre></div>`).join('')}</div>`);
  } catch (e) {
    openModal(file, `<div class="error" style="padding:20px">${esc((e as Error).message)}</div>`);
  }
}

/** Tiny markdown renderer (headings, lists, code, tables, links, emphasis). Enough for READMEs. */
export function renderMarkdown(md: string): string {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let inCode = false;
  let list: 'ul' | 'ol' | null = null;
  let table: string[][] | null = null;
  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const flushList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const flushTable = () => {
    if (table) {
      const [head, ...rows] = table;
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      table = null;
    }
  };
  for (const raw of lines) {
    if (raw.startsWith('```')) {
      flushList(); flushTable();
      if (inCode) out.push('</pre>');
      else out.push('<pre>');
      inCode = !inCode;
      continue;
    }
    if (inCode) { out.push(esc(raw)); continue; }
    const l = raw.trimEnd();
    if (/^\|.*\|$/.test(l)) {
      const cells = l.slice(1, -1).split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      flushList();
      (table ??= []).push(cells);
      continue;
    } else flushTable();
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    const li = l.match(/^\s*([-*]|\d+\.)\s+(.*)$/);
    if (li) {
      const kind = /\d/.test(li[1]) ? 'ol' : 'ul';
      if (list !== kind) { flushList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline(li[2])}</li>`);
      continue;
    }
    flushList();
    if (!l.trim()) continue;
    if (/^>\s?/.test(l)) { out.push(`<blockquote>${inline(l.replace(/^>\s?/, ''))}</blockquote>`); continue; }
    out.push(`<p>${inline(l)}</p>`);
  }
  flushList(); flushTable();
  if (inCode) out.push('</pre>');
  return out.join('\n');
}

// ------------------------------------------------------------ loading / banner
export function showLoading(lines: string[]) {
  const el = document.getElementById('loading')!;
  el.classList.remove('hidden');
  document.getElementById('loading-lines')!.innerHTML = lines.map((l) => `<div>${esc(l)}</div>`).join('');
}
export function hideLoading() {
  document.getElementById('loading')!.classList.add('hidden');
}
export function showBanner(text = 'YOUR WORLD IS READY — GO EXPLORE IT') {
  const b = document.getElementById('banner')!;
  b.textContent = text;
  b.classList.remove('hidden');
  b.style.animation = 'none';
  void b.offsetWidth;
  b.style.animation = '';
  setTimeout(() => b.classList.add('hidden'), 3500);
}
