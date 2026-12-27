// Opening, saving, zoom and keyboard shortcuts.
import {
  api, canStep, commit, duplicateSelected, exportSpec, finishTyping, h, icon, isDirty, makePage, markSaved, onChange, removeSelected,
  resetHistory, state, step, sync, toast, ui,
} from './store.js';
import { drawPages, endEditing, nudge } from './view.js';
import { addImage, GROUPS, onAddPdf, pickFile, setGroup } from './panels.js';
import { openFind } from './find.js';

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');

function dialog(...content) {
  const dlg = h('dialog', { onclose: () => dlg.remove() }, ...content);
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

// ------------------------------------------------------------ opening
async function send(file) {
  let password;
  for (;;) {
    const form = new FormData();
    form.append('file', file);
    if (password != null) form.append('password', password);
    try {
      return await (await api('docs', { method: 'POST', body: form })).json();
    } catch (e) {
      if (!e.needPassword) throw e;
      password = await askPassword(file.name, e.tried);
      if (password == null) return null;
    }
  }
}

function askPassword(name, wrong) {
  return new Promise((done) => {
    let answer = null;
    const input = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'PDF password' });
    const dlg = dialog(h('form', { method: 'dialog', onsubmit: () => { answer = input.value; } },
      h('h2', {}, 'This PDF is locked'),
      h('p', { class: 'hint' }, wrong ? 'That password did not work. Try again.' : `Enter the password for ${name}.`), input,
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { class: 'btn primary' }, 'Unlock'))));
    dlg.addEventListener('close', () => done(answer));
  });
}

const toPages = (doc) => doc.pages.map((s, index) => makePage({ src: doc.id, index, w: s.w, h: s.h }));

function begin(name, pages, attachments, src) {
  state.pages = pages;
  state.attachments = { existing: attachments, remove: [], add: [], src };
  Object.assign(ui, { sel: null, editing: null, tool: 'text', current: pages[0].uid });
  document.body.dataset.view = 'editor';
  $('name').value = name;
  fitWidth();
  canvas.scrollTop = 0;
  resetHistory();
}

async function open(file) {
  if (!file) return;
  document.body.classList.add('busy');
  try {
    const doc = await send(file);
    if (!doc) return;
    begin(file.name.replace(/\.pdf$/i, ''), toPages(doc), doc.attachments, doc.id);
    if (doc.encrypted) toast('Unlocked. The saved copy will not have a password.');
  } catch (e) { toast(e.message, true); } finally { document.body.classList.remove('busy'); }
}

async function append(given) {
  const file = given || await pickFile('application/pdf,.pdf');
  if (!file) return;
  try {
    const doc = await send(file);
    if (!doc) return;
    const i = state.pages.findIndex((p) => p.uid === ui.current);
    state.pages.splice(i < 0 ? state.pages.length : i + 1, 0, ...toPages(doc));
    commit();
    toast(`Added ${doc.pages.length} ${doc.pages.length === 1 ? 'page' : 'pages'} from ${file.name}.`);
  } catch (e) { toast(e.message, true); }
}
onAddPdf(append);

$('openfile').addEventListener('change', (e) => { open(e.target.files[0]); e.target.value = ''; });
$('blank').addEventListener('click', () => begin('Untitled', [makePage({})], [], null));

function leave() { markSaved(); document.body.dataset.view = 'start'; }
$('home').addEventListener('click', () => {
  endEditing();
  if (!isDirty()) { leave(); return; }
  const dlg = dialog(h('h2', {}, 'Leave without saving?'), h('p', { class: 'hint' }, 'Changes since your last save will be lost.'),
    h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => dlg.close() }, 'Keep editing'),
      h('button', { class: 'btn danger', onclick: () => { dlg.close(); leave(); } }, 'Leave')));
});

document.addEventListener('dragover', (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  document.body.classList.add('dropping');
});
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', (e) => {
  const f = e.dataTransfer.files[0];
  document.body.classList.remove('dropping');
  if (!f) return;
  e.preventDefault();
  const editing = document.body.dataset.view === 'editor';
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) (editing ? append : open)(f);
  else if (editing && f.type.startsWith('image/')) addImage(f);
  else toast('Drop a PDF here.', true);
});

// ------------------------------------------------------------ saving
async function save() {
  finishTyping();
  endEditing();
  const b = $('save');
  if (b.disabled) return;
  b.disabled = true;
  try {
    const res = await api('export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(exportSpec($('flatten').checked)) });
    const url = URL.createObjectURL(await res.blob());
    const name = `${($('name').value.trim() || 'document').replace(/[\\/:*?"<>|]/g, '-')}-edited.pdf`;
    h('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    markSaved();
    toast(`Saved ${name} to your downloads.`);
  } catch (e) { toast(`Could not save: ${e.message}`, true); } finally { b.disabled = false; }
}
$('save').addEventListener('click', save);
window.addEventListener('beforeunload', (e) => {
  if (document.body.dataset.view === 'editor' && isDirty()) e.preventDefault();
});

// ------------------------------------------------------------ zoom
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
function setZoom(z) {
  const from = ui.zoom;
  const mid = canvas.scrollTop + canvas.clientHeight / 2;
  ui.zoom = Math.min(5, Math.max(0.2, z));
  $('zoom').textContent = `${Math.round(ui.zoom * 100)}%`;
  drawPages();
  canvas.scrollTop = (mid * ui.zoom) / from - canvas.clientHeight / 2;
  canvas.scrollLeft = (canvas.scrollWidth - canvas.clientWidth) / 2;
}
function fitWidth() {
  const p = state.pages.find((q) => q.uid === ui.current) || state.pages[0];
  setZoom(Math.min(1.6, (canvas.clientWidth - 68) / p.w));
}
$('zoomin').onclick = () => setZoom(STEPS.find((s) => s > ui.zoom + 0.01) || 5);
$('zoomout').onclick = () => setZoom(STEPS.findLast((s) => s < ui.zoom - 0.01) || 0.25);
$('zoom').onclick = fitWidth;
canvas.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  setZoom(ui.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
}, { passive: false });

// ------------------------------------------------------------ history and keys
$('undo').onclick = () => { endEditing(); step(-1); };
$('redo').onclick = () => { endEditing(); step(1); };
onChange(() => { $('undo').disabled = !canStep(-1); $('redo').disabled = !canStep(1); });
for (const [id, name] of [['undo', 'undo'], ['redo', 'redo'], ['zoomin', 'plus'], ['zoomout', 'minus']]) $(id).append(icon(name));
$('save').prepend(icon('down'));

const ARROWS = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
document.addEventListener('keydown', (e) => {
  if (document.body.dataset.view !== 'editor' || document.querySelector('dialog[open]')) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  const run = (fn) => { e.preventDefault(); fn(); };
  if (mod && k === 's') return run(save);
  if (mod && k === 'f') return run(openFind);
  if (e.target.closest('input, textarea, select')) return;
  if (mod && k === 'z') return run(() => step(e.shiftKey ? 1 : -1));
  if (mod && k === 'y') return run(() => step(1));
  if (mod && k === 'd') return run(duplicateSelected);
  if (mod || e.altKey) return;
  if (k === 'delete' || k === 'backspace') return run(removeSelected);
  if (k === 'escape') {
    if (ui.sel) { ui.sel = null; sync(); } else setGroup('select');
    return;
  }
  if (ARROWS[k] && ui.sel) return run(() => nudge(...ARROWS[k].map((n) => n * (e.shiftKey ? 10 : 1))));
  const g = Object.keys(GROUPS).find((x) => GROUPS[x][2] === k);
  if (g) setGroup(g);
});
document.addEventListener('paste', (e) => {
  if (document.body.dataset.view !== 'editor' || e.target.closest?.('input, textarea')) return;
  const f = [...e.clipboardData.files].find((x) => x.type.startsWith('image/'));
  if (f) addImage(f);
});
