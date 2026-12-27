// Document state, undo history, server calls and geometry shared by every module.

export const state = {
  name: '',
  pages: [],
  attachments: { existing: [], remove: [], add: [] },
};

export const ui = {
  zoom: 1,
  tool: 'select',
  variant: {},          // last sub-tool used per tool group
  sel: null,            // { uid, id } | { uid, widget } | { uid, annot }
  editing: null,        // id of the text object being typed in
  current: null,        // uid of the page in view
  opts: {
    text: { family: 'Arial', size: 14, color: '#111111', bold: false, italic: false },
    shape: { stroke: '#c92a2a', fill: 'none', width: 2, opacity: 1 },
    pen: { stroke: '#1c3d8f', width: 2 },
    marker: { stroke: '#ffd43b', width: 14 },
    highlight: { color: '#ffe066' },
    underline: { color: '#2f9e44' },
    strike: { color: '#e03131' },
    symbol: { color: '#111111' },
    cover: { color: '#ffffff', redact: true },
  },
};

let counter = 0;
export const newId = () => `o${Date.now().toString(36)}${(counter++).toString(36)}`;

// ------------------------------------------------------------ small DOM helper
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'data') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

const ICONS = {
  select: 'M6 3.5 18.5 12l-5.6 1.2L10 19z',
  text: 'M5 7V5h14v2M12 5v14M9 19h6',
  image: 'M4 5h16v14H4zM4 16l4.5-4.5 3.5 3.5 3-3L20 16.5M15 9h.01',
  sign: 'M3 17c3-1 4-11 6.5-11S9 17 11 17s2-4 3.5-4 .5 3 2 3 2-1 4.500-1M4 20.500h16',
  forms: 'M4 5h16v5H4zM4 14h7v5H4zM15 16.500l2 2 3.500-4',
  link: 'M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1',
  cover: 'M4 8h12v9H4zM16 12h4v8H9v-3',
  markup: 'M5 20h14M8 15.500 15.500 4.500l4 2.800L12 18H8z',
  draw: 'M4 20l1-4.500L16 4.500l3.500 3.500L8.500 19zM13.500 7l3.500 3.500',
  shapes: 'M4 4h9v9H4zM15.500 20a4.500 4.500 0 1 0 0-9 4.500 4.500 0 0 0 0 9z',
  note: 'M4 5h16v11h-8l-4 4v-4H4zM8 9h8M8 12h5',
  undo: 'M8 5 4 9l4 4M4 9h10a5.500 5.500 0 0 1 0 11h-3',
  redo: 'M16 5l4 4-4 4M20 9H10a5.500 5.500 0 0 0 0 11h3',
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
  trash: 'M5 7h14M10 7V4.500h4V7M7 7l1 13h8l1-13M10.500 11v5.500M13.500 11v5.500',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  left: 'M4 5v5h5M4.600 10A8 8 0 1 1 4 14', right: 'M20 5v5h-5M19.400 10A8 8 0 1 0 20 14',
  down: 'M12 4v11M7.500 11 12 15.500 16.500 11M5 20h14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4.500 4.500',
  close: 'M6 6l12 12M18 6 6 18', pages: 'M7 3h10v14H7zM4 7v14h10', clip: 'M18 10l-7.500 7.500a3.500 3.500 0 0 1-5-5L13 5a2.500 2.500 0 0 1 3.500 3.500L9 16',
  up: 'M6 15l6-6 6 6', next: 'M6 9l6 6 6-6',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.classList.add('icon');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]);
  s.append(p);
  return s;
}

let toastTimer;
export function toast(message, bad = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = bad ? 'show bad' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, bad ? 6000 : 3000);
}

// ------------------------------------------------------------ server
export async function api(path, options) {
  const res = await fetch('/api/' + path, options);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.error || `The server returned ${res.status}.`), body, { status: res.status });
  }
  return res;
}
export async function uploadAsset(blob) {
  const form = new FormData();
  form.append('file', blob, 'asset');
  return (await (await api('assets', { method: 'POST', body: form })).json()).id;
}

const infoCache = new Map();
const EMPTY = { runs: [], images: [], art: [], links: [], widgets: [], words: [], annots: [] };
const infoKey = (p) => `${p.src}:${p.index}:${p.rot}`;
export const infoOf = (p) => (p.src ? infoCache.get(infoKey(p))?.value : EMPTY);
export function loadInfo(p) {
  if (!p.src) return Promise.resolve(EMPTY);
  const key = infoKey(p);
  if (!infoCache.has(key)) {
    const entry = {};
    entry.promise = api(`docs/${p.src}/pages/${p.index}/info?rot=${p.rot}`).then((r) => r.json())
      .then((v) => (entry.value = v), (e) => { infoCache.delete(key); throw e; });
    infoCache.set(key, entry);
  }
  return infoCache.get(key).promise;
}

export function pageImage(p, scale) {
  if (!p.src) return null;
  const q = new URLSearchParams({ scale, rot: p.rot });
  const boxes = (list) => list.map((r) => r.map((v) => +v.toFixed(2)).join(',')).join(';');
  if (p.erase.length) q.set('erase', boxes(p.erase));
  if (p.eraseArt.length) q.set('eart', boxes(p.eraseArt));
  if (p.eraseImages.length) q.set('eimg', p.eraseImages.join(','));
  if (p.delAnnots.length) q.set('dannot', p.delAnnots.join(','));
  return `/api/docs/${p.src}/pages/${p.index}.png?${q}`;
}

// ------------------------------------------------------------ history
let history = [];
let at = -1;
let savedAt = 0;
const listeners = [];
export const onChange = (fn) => listeners.push(fn);
export const sync = () => { waiting = false; listeners.forEach((fn) => fn()); };

// Leaving a field saves it, which redraws. Redrawing in the middle of that click or Tab
// press would replace the control being moved to, so it waits until the action is over.
let held = false;
let waiting = false;
const flush = () => { if (waiting && !held) sync(); };
function release() { setTimeout(() => { held = false; flush(); }, 0); }
window.addEventListener('pointerdown', () => { held = true; }, true);
window.addEventListener('pointerup', release, true);
window.addEventListener('pointercancel', release, true);
function syncAfterAction() { waiting = true; setTimeout(flush, 0); }

/** Run a redraw, then put the cursor back in the same control if it was replaced. */
export function keepFocus(container, redraw) {
  const controls = () => [...(container()?.querySelectorAll('input, select, textarea, button') || [])];
  const old = document.activeElement;
  const i = controls().indexOf(old);
  const range = i >= 0 && typeof old.selectionStart === 'number' ? [old.selectionStart, old.selectionEnd] : null;
  redraw();
  const next = controls()[i];
  if (!next || next.tagName !== old.tagName) return;
  next.focus({ preventScroll: true });
  if (range) next.setSelectionRange?.(...range);
}

/** Finish whatever is being typed in a side field, so it is never lost by saving or moving on. */
export function finishTyping() {
  const el = document.activeElement;
  if (el?.matches?.('#inspector :is(input, textarea), .widget')) el.blur();
}

export function commit() {
  const snap = JSON.stringify({ pages: state.pages, attachments: state.attachments });
  if (snap !== history[at]) {
    history = history.slice(0, at + 1);
    history.push(snap);
    if (history.length > 150) { history.shift(); savedAt--; }
    at = history.length - 1;
  }
  if (['change', 'blur'].includes(window.event?.type)) syncAfterAction(); else sync();
}
export function resetHistory() { history = []; at = -1; savedAt = 0; commit(); }
export function step(by) {
  if (!history[at + by]) return;
  at += by;
  Object.assign(state, JSON.parse(history[at]));
  ui.sel = null;
  ui.editing = null;
  sync();
}
export const canStep = (by) => !!history[at + by];
export const isDirty = () => at !== savedAt;
export const markSaved = () => { savedAt = at; };

// ------------------------------------------------------------ pages and objects
export const pageBy = (uid) => state.pages.find((p) => p.uid === uid);
export function makePage(props) {
  return { uid: newId(), src: null, index: 0, rot: 0, w: 595.28, h: 841.89, objects: [], erase: [],
    eraseImages: [], eraseArt: [], delAnnots: [], widgets: {}, links: null, ...props };
}
export function linksOf(p) {
  if (p.links) return p.links;
  return (infoOf(p)?.links || []).map((l, i) => {
    const [x, y, x2, y2] = l.box;
    const target = l.page == null ? undefined : state.pages.find((q) => q.src === p.src && q.index === l.page)?.uid;
    return { id: `${p.uid}-L${i}`, type: 'link', x, y, w: x2 - x, h: y2 - y, url: l.url || '', target };
  });
}
export const ensureLinks = (p) => (p.links ||= linksOf(p));

export function selected() {
  const p = ui.sel && pageBy(ui.sel.uid);
  if (!p) return null;
  if (ui.sel.id) {
    const o = p.objects.find((x) => x.id === ui.sel.id) || linksOf(p).find((x) => x.id === ui.sel.id);
    return o ? { page: p, obj: o } : null;
  }
  if (ui.sel.widget != null) {
    const w = infoOf(p)?.widgets.find((x) => x.i === ui.sel.widget);
    return w ? { page: p, widget: w, edit: p.widgets[w.i] || {} } : null;
  }
  const a = infoOf(p)?.annots.find((x) => x.i === ui.sel.annot);
  return a ? { page: p, annot: a } : null;
}

export function removeSelected() {
  const s = selected();
  if (!s) return;
  if (s.obj?.type === 'link') { ensureLinks(s.page); s.page.links = s.page.links.filter((l) => l.id !== s.obj.id); }
  else if (s.obj) s.page.objects = s.page.objects.filter((o) => o.id !== s.obj.id);
  else if (s.widget) s.page.widgets[s.widget.i] = { ...s.edit, deleted: true };
  else s.page.delAnnots.push(s.annot.i);
  ui.sel = null;
  ui.editing = null;
  commit();
}

export function duplicateSelected() {
  const s = selected();
  if (!s?.obj) return;
  const o = structuredClone(s.obj);
  o.id = newId();
  delete o.origin;
  delete o.carry;
  moveBy(o, 12, 12);
  (o.type === 'link' ? ensureLinks(s.page) : s.page.objects).push(o);
  ui.sel = { uid: s.page.uid, id: o.id };
  commit();
}

export function bounds(o) {
  if (o.points || o.rects) {
    const xs = o.points ? o.points.map((p) => p[0]) : o.rects.flatMap((r) => [r[0], r[2]]);
    const ys = o.points ? o.points.map((p) => p[1]) : o.rects.flatMap((r) => [r[1], r[3]]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
  return { x: o.x, y: o.y, w: o.w ?? 20, h: o.h ?? 20 };
}
export function moveBy(o, dx, dy) {
  if (o.points) o.points = o.points.map(([x, y]) => [x + dx, y + dy]);
  else if (o.rects) o.rects = o.rects.map((r) => [r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy]);
  else { o.x += dx; o.y += dy; }
}

// Things picked up from the PDF remember where they came from. Until one is really
// changed it can be put back, leaving that part of the file exactly as it was.
const looks = (o) => JSON.stringify({ ...o, id: 0, origin: 0, _caret: 0 }, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v));
export function markOrigin(o, list, values) { o.origin = { list, values, same: looks(o) }; return o; }
export const isUntouched = (o) => !!o.origin && looks(o) === o.origin.same;
export function putBackUntouched() {
  for (const p of state.pages) {
    // Shapes first: text they carry can only go back once the shape under it has.
    const found = p.objects.filter((x) => x.origin).sort((a, b) => !!b.carry - !!a.carry);
    for (const o of found.filter((x) => x.origin && x.id !== ui.editing && x.id !== ui.sel?.id && isUntouched(x))) {
      if (p.objects.some((x) => x.carry?.includes(o.id))) continue;
      const back = o.origin.values.map(String);
      p[o.origin.list] = p[o.origin.list].filter((v) => !back.includes(String(v)));
      p.objects = p.objects.filter((x) => x !== o);
    }
  }
}

const turn = (rot, x, y) => ({ 0: [x, y], 90: [-y, x], 180: [-x, -y], 270: [y, -x] })[(rot || 0) % 360];
export const unturn = (rot, x, y) => turn((360 - (rot || 0)) % 360, x, y);
/** Resize keeping the corner or edge opposite (hx, hy) where it is, even when rotated. */
export function resizeAnchored(o, hx, hy, w, h2) {
  const [ax, ay] = turn(o.rot, (-hx * o.w) / 2, (-hy * o.h) / 2);
  const [bx, by] = turn(o.rot, (-hx * w) / 2, (-hy * h2) / 2);
  const cx = o.x + o.w / 2 + ax - bx, cy = o.y + o.h / 2 + ay - by;
  Object.assign(o, { x: cx - w / 2, y: cy - h2 / 2, w, h: h2 });
}

/** Turn a page a quarter turn clockwise, carrying everything added to it along. */
export function rotatePage(p, times) {
  for (let n = 0; n < times; n++) {
    const H = p.h;
    const pt = ([x, y]) => [H - y, x];
    const rect = ([x0, y0, x1, y1]) => [H - y1, x0, H - y0, x1];
    p.erase = p.erase.map(rect);
    p.eraseArt = p.eraseArt.map(rect);
    for (const o of [...p.objects, ...(p.links || [])]) {
      if (o.points) o.points = o.points.map(pt);
      else if (o.rects) o.rects = o.rects.map(rect);
      else if (o.type === 'note') [o.x, o.y] = [H - o.y - 20, o.x];
      else if (['text', 'image', 'symbol', 'art'].includes(o.type)) {
        const [cx, cy] = pt([o.x + o.w / 2, o.y + o.h / 2]);
        o.x = cx - o.w / 2; o.y = cy - o.h / 2; o.rot = ((o.rot || 0) + 90) % 360;
      } else {
        const [x0, y0, x1, y1] = rect([o.x, o.y, o.x + o.w, o.y + o.h]);
        Object.assign(o, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
      delete o.origin;
    }
    for (const e of Object.values(p.widgets)) if (e.box) e.box = rect(e.box);
    if (p.src) p.rot = (p.rot + 90) % 360;
    [p.w, p.h] = [p.h, p.w];
  }
}

// ------------------------------------------------------------ text measuring
const LINE = 1.2;
const ctx = document.createElement('canvas').getContext('2d');
const embedded = new Map();
const faceName = (fx) => `pw-${fx.src}-${fx.xref}`;

/** Load a font embedded in the PDF. Resolves to the characters it can draw. */
export function loadEmbedded(fx) {
  const key = faceName(fx);
  if (!embedded.has(key)) {
    const entry = { chars: null };
    entry.promise = (async () => {
      const { chars } = await (await api(`docs/${fx.src}/fonts/${fx.xref}`)).json();
      if (!chars) return;
      const face = new FontFace(key, `url(/api/docs/${fx.src}/fonts/${fx.xref}.bin)`);
      document.fonts.add(await face.load());
      entry.chars = new Set(chars + ' ');
    })().catch(() => {}); // the browser rejected it: the system lookalike is used instead
    embedded.set(key, entry);
  }
  return embedded.get(key).promise;
}
/** Whether this text can be drawn entirely in the document's own font. */
export function usesEmbedded(o) {
  const chars = o.fx && embedded.get(faceName(o.fx))?.chars;
  return !!chars && [...o.text].every((c) => c === '\n' || chars.has(c));
}
export function fontCss(o) {
  return { ...faceCss(o), letterSpacing: `${(o.ls || 0) / (o.sx || 1)}px`, wordSpacing: `${(o.ws || 0) / (o.sx || 1)}px`, transform: o.sx && o.sx !== 1 ? `scaleX(${o.sx})` : '' };
}
function faceCss(o) {
  if (usesEmbedded(o)) return { fontFamily: `"${faceName(o.fx)}"`, fontWeight: 400, fontStyle: 'normal' };
  return { fontFamily: `"${o.family}", "Nirmala UI", "Segoe UI Symbol", sans-serif`,
    fontWeight: o.bold ? 700 : 400, fontStyle: o.italic ? 'italic' : 'normal' };
}
function metrics(o) {
  const f = faceCss(o);
  ctx.font = `${f.fontStyle} ${f.fontWeight} 100px ${f.fontFamily}`;
  ctx.fontKerning = 'none';
  const m = ctx.measureText('Hg');
  const k = o.size / 100;
  const A = m.fontBoundingBoxAscent * k, D = m.fontBoundingBoxDescent * k;
  return { k, first: (LINE * o.size - A - D) / 2 + A };
}
export const baselineOffset = (o) => metrics(o).first;
/** Width of text, including any stretch (sx), letter (ls) and word spacing (ws) taken over from the PDF. */
export function textWidth(o, text) {
  const { k } = metrics(o);
  return ctx.measureText(text).width * k * (o.sx || 1) + (o.ls || 0) * [...text].length + (o.ws || 0) * (text.split(' ').length - 1);
}
/** Update a text object's box after its words or style change, keeping its start fixed. */
export function measure(o) {
  const lines = o.text.split('\n');
  const w = Math.max(4, ...lines.map((l) => textWidth(o, l)));
  const height = lines.length * LINE * o.size;
  if (o.w == null) Object.assign(o, { w, h: height });
  else resizeAnchored(o, 1, 1, w, height);
}
function textLines(o) {
  const { first } = metrics(o);
  return o.text.split('\n').map((t, i) => ({ t, x: 0, y: first + i * LINE * o.size }));
}

/** Everything the server needs to write the edited PDF. */
export function exportSpec(flatten) {
  return {
    flatten,
    attachments: { remove: state.attachments.remove, add: state.attachments.add },
    pages: state.pages.map((p) => ({
      ...p,
      objects: p.objects.map((o) => (o.type === 'text'
        ? { ...o, lines: textLines(o), fx: usesEmbedded(o) ? o.fx : null, origin: undefined } : { ...o, origin: undefined })),
    })),
  };
}
