// Find and replace across the PDF's own text and text added in the editor.
import { commit, h, icon, loadInfo, measure, onChange, pageBy, state, toast, ui } from './store.js';
import { convertRun, endEditing, isErased, scrollToBox } from './view.js';

const bar = document.getElementById('find');
let matches = [];
let at = -1;
let ticket = 0;
let busy = false;

const query = h('input', { type: 'text', placeholder: 'Find', 'aria-label': 'Find', oninput: () => search() });
const swap = h('input', { type: 'text', placeholder: 'Replace with', 'aria-label': 'Replace with' });
const cased = h('input', { type: 'checkbox', onchange: () => search() });
const count = h('span', { class: 'count' });
const btn = (label, fn, ic) => h('button', { type: 'button', class: ic ? 'tiny' : 'btn', title: label, 'aria-label': label, onclick: fn }, ic ? icon(ic) : label);
bar.append(query, btn('Previous match', () => go(-1), 'up'), btn('Next match', () => go(1), 'next'), count,
  h('label', { class: 'check' }, cased, 'Match case'), swap,
  btn('Replace', () => replace(false)), btn('Replace all', () => replace(true)), btn('Close', close, 'close'));
bar.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') close();
  else if (e.key === 'Enter' && e.target === query) go(e.shiftKey ? -1 : 1);
  else if (e.key === 'Enter' && e.target === swap) replace(false);
});

const pattern = () => new RegExp(
  query.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ \\u00a0]'), cased.checked ? 'g' : 'gi');

export function openFind() {
  endEditing();
  bar.hidden = false;
  query.focus();
  query.select();
  search();
}
function close() {
  bar.hidden = true;
  matches = [];
  at = -1;
  mark();
}

async function search(keep = 0) {
  const mine = ++ticket;
  matches = [];
  at = -1;
  if (!query.value) { count.textContent = ''; mark(); return; }
  const found = [];
  const re = pattern();
  const pages = state.pages.slice();
  for (const [i, p] of pages.entries()) {
    if (i % 6 === 0) pages.slice(i, i + 12).forEach((q) => loadInfo(q).catch(() => {})); // fetch ahead
    const info = await loadInfo(p).catch(() => null);
    if (mine !== ticket) return;
    if (!info) continue;
    const here = [];
    const scan = (text, box, ref) => {
      for (const m of text.matchAll(re)) here.push({ uid: p.uid, ...ref, start: m.index, length: m[0].length, total: text.length, box });
    };
    info.runs.forEach((r, i) => { if (!isErased(p, r)) scan(r.t, r.box, { run: i }); });
    p.objects.forEach((o) => { if (o.type === 'text') scan(o.text, [o.x, o.y, o.x + o.w, o.y + o.h], { id: o.id }); });
    found.push(...here.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]));
    count.textContent = `${found.length} so far`;
  }
  matches = found;
  at = matches.length ? Math.min(keep, matches.length - 1) : -1;
  mark(true);
}

function go(by) {
  if (!matches.length) return;
  at = (at + by + matches.length) % matches.length;
  mark(true);
}

function mark(reveal) {
  document.querySelectorAll('.found').forEach((n) => n.remove());
  if (bar.hidden) return;
  if (query.value) count.textContent = matches.length ? `${at + 1} of ${matches.length}` : 'No matches';
  const m = matches[at];
  if (!m) return;
  if (reveal) scrollToBox(m.uid, m.box[1]);
  const w = m.box[2] - m.box[0];
  const [from, share] = m.id ? [0, 1] : [m.start / m.total, m.length / m.total]; // close enough to point at the word
  document.querySelector(`.page[data-uid="${m.uid}"] .layer`)?.append(h('div', { class: 'found', style: {
    left: `${m.box[0] + w * from}px`, top: `${m.box[1]}px`, width: `${w * share}px`, height: `${m.box[3] - m.box[1]}px` } }));
}
onChange(() => { if (!bar.hidden) requestAnimationFrame(() => mark()); });

async function replace(all) {
  if (busy || !matches.length) return;
  busy = true;
  try {
    const todo = all ? matches : [matches[at]];
    const seen = new Set();
    const re = pattern();
    for (const m of todo) {
      const key = `${m.uid}/${m.id || m.run}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const p = pageBy(m.uid);
      const o = m.id ? p.objects.find((x) => x.id === m.id) : await convertRun(p, (await loadInfo(p)).runs[m.run]);
      if (all) o.text = o.text.replace(re, () => swap.value);
      else o.text = o.text.slice(0, m.start) + swap.value + o.text.slice(m.start + m.length);
      if (o.text.trim()) measure(o);
      else p.objects = p.objects.filter((x) => x !== o);
    }
    ui.sel = null;
    commit();
    if (all) toast(`Replaced ${todo.length} ${todo.length === 1 ? 'match' : 'matches'}.`);
    await search(all ? 0 : at);
  } finally { busy = false; }
}
document.addEventListener('openfind', openFind);
