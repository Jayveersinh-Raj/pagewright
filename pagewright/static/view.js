// Draws pages and everything on them, and handles all pointer work on a page.
import {
  api, baselineOffset, bounds, commit, ensureLinks, fontCss, h, icon, infoOf, isUntouched, keepFocus, linksOf, loadEmbedded, loadInfo,
  makePage, markOrigin, measure, moveBy, newId, onChange, pageBy, pageImage, putBackUntouched, resizeAnchored, rotatePage, selected, state, sync, textWidth, toast, ui, unturn, usesEmbedded,
} from './store.js';

const canvas = document.getElementById('canvas');
const list = document.getElementById('pages');
const views = new Map(); // uid -> { root, sheet, img, layer, sig, near }
const SVG = 'http://www.w3.org/2000/svg';

const FIELD_SIZES = { text: [160, 22], multiline: [220, 70], dropdown: [160, 22], checkbox: [16, 16], radio: [16, 16], signature: [190, 48] };
export const BOX_TOOLS = ['cover', 'rect', 'ellipse', 'link'];
export const MARKUP_TOOLS = ['highlight', 'underline', 'strike'];
const KEEPS_SHAPE = ['image', 'symbol', 'art'];
const fieldTool = () => (ui.tool.startsWith('field:') ? ui.tool.slice(6) : null);

function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}

// ------------------------------------------------------------ objects
const place = (b, rot) => ({
  left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px`, transform: rot ? `rotate(${rot}deg)` : '',
});

function objectNode(p, o) {
  const b = bounds(o);
  const el = h('div', { class: `obj ${o.type}`, data: { id: o.id }, style: place(b, o.rot) });
  const draw = (...shapes) => el.append(svg('svg', { width: Math.max(b.w, 1), height: Math.max(b.h, 1) }, ...shapes));
  const path = (pts) => 'M' + pts.map(([x, y]) => `${x - b.x} ${y - b.y}`).join('L') + (pts.length === 1 ? 'l0.01 0' : '');
  const stroke = (d) => svg('path', { d, fill: 'none', stroke: o.stroke, 'stroke-width': o.width,
    'stroke-opacity': o.opacity ?? 1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });

  if (o.type === 'text') {
    const style = { ...fontCss(o), fontSize: `${o.size}px`, color: o.color };
    if (ui.editing === o.id) el.append(textEditor(p, o, el, style));
    else el.append(h('div', { class: 'words', style }, o.text));
  } else if (o.type === 'image') {
    el.append(h('img', { src: `/api/assets/${o.asset}`, alt: '', draggable: false }));
  } else if (o.type === 'art') {
    const kx = b.w / (o.vw || 1), ky = b.h / (o.vh || 1);
    draw(...o.parts.map((part) => svg('path', { d: artPath(part, kx, ky), fill: part.fill || 'none', 'fill-rule': part.evenodd ? 'evenodd' : 'nonzero',
      stroke: part.stroke || 'none', 'stroke-width': part.width, opacity: part.opacity })));
  } else if (o.type === 'whiteout') {
    el.style.background = o.color;
  } else if (o.type === 'rect' || o.type === 'ellipse') {
    const a = { fill: o.fill, stroke: o.width ? o.stroke : 'none', 'stroke-width': o.width, opacity: o.opacity };
    draw(o.type === 'rect' ? svg('rect', { width: b.w, height: b.h, ...a })
      : svg('ellipse', { cx: b.w / 2, cy: b.h / 2, rx: b.w / 2, ry: b.h / 2, ...a }));
  } else if (o.type === 'line') {
    const [[x1, y1], [x2, y2]] = o.points;
    const parts = [stroke(path(o.points))];
    if (o.arrow) {
      const s = 6 + o.width * 2.5, a = Math.atan2(y2 - y1, x2 - x1);
      const wing = (d) => [x2 - s * Math.cos(a + d), y2 - s * Math.sin(a + d)];
      parts.push(stroke(path([wing(0.5), [x2, y2], wing(-0.5)])));
    }
    draw(...parts);
  } else if (o.type === 'ink') {
    draw(stroke(path(o.points)));
  } else if (o.type === 'symbol') {
    const pt = (u, v) => `${u * b.w} ${v * b.h}`;
    const line = (d) => svg('path', { d, fill: 'none', stroke: o.color, 'stroke-width': b.w * 0.12, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    if (o.symbol === 'dot') draw(svg('ellipse', { cx: b.w / 2, cy: b.h / 2, rx: b.w * 0.3, ry: b.h * 0.3, fill: o.color }));
    else if (o.symbol === 'check') draw(line(`M${pt(0.12, 0.55)}L${pt(0.4, 0.84)}L${pt(0.9, 0.16)}`));
    else draw(line(`M${pt(0.15, 0.15)}L${pt(0.85, 0.85)}M${pt(0.85, 0.15)}L${pt(0.15, 0.85)}`));
  } else if (o.type === 'markup') {
    for (const r of o.rects) {
      const hh = r[3] - r[1];
      const s = { left: `${r[0] - b.x}px`, width: `${r[2] - r[0]}px`, background: o.color };
      if (o.style === 'highlight') Object.assign(s, { top: `${r[1] - b.y}px`, height: `${hh}px`, mixBlendMode: 'multiply' });
      else Object.assign(s, { top: `${r[1] - b.y + hh * (o.style === 'strike' ? 0.54 : 0.9)}px`, height: '1px' });
      el.append(h('i', { style: s }));
    }
  } else if (o.type === 'note') {
    el.append(icon('note'));
    el.title = o.text || 'Empty comment';
  } else if (o.type === 'field') {
    el.classList.add('kind-' + o.kind);
    el.append(h('span', {}, o.kind === 'checkbox' ? (o.checked ? '✓' : '') : o.kind === 'radio' ? (o.checked ? '●' : '')
      : o.value || o.name));
  }
  return el;
}

function artPath(part, kx, ky) {
  let d = '', x = null, y = null;
  for (const [kind, ...v] of part.ops) {
    const n = v.map((q, i) => +(q * (i % 2 ? ky : kx)).toFixed(3));
    if (n[0] !== x || n[1] !== y) d += `M${n[0]} ${n[1]}`;
    d += `${kind === 'c' ? 'C' : 'L'}${n.slice(2).join(' ')}${kind === 'q' ? 'Z' : ''}`;
    [x, y] = kind === 'q' ? [null, null] : n.slice(-2);
  }
  return d + (part.close ? 'Z' : '');
}

function linkNode(l) {
  return h('div', { class: 'obj link', data: { id: l.id }, style: place(l), title: l.url || (l.target ? 'Goes to another page' : 'No destination yet') });
}

// ------------------------------------------------------------ text editing
function textEditor(p, o, box, style) {
  const area = h('textarea', { class: 'words', style, value: o.text, spellcheck: false, wrap: 'off', 'aria-label': 'Text' });
  const fit = () => {
    Object.assign(box.style, place(o, o.rot));
    area.style.width = `${o.w / (o.sx || 1) + o.size}px`;
    area.style.height = `${o.h + 2}px`;
    Object.assign(area.style, fontCss(o));
  };
  area.addEventListener('input', () => { o.text = area.value; measure(o); fit(); placeSelection(p); });
  area.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); area.blur(); } e.stopPropagation(); });
  area.addEventListener('blur', (e) => {
    // Moving to the style controls, or being redrawn, is not the end of an edit.
    if (redrawing || ui.editing !== o.id || document.getElementById('inspector').contains(e.relatedTarget)) return;
    endEditing();
  });
  fit();
  requestAnimationFrame(() => {
    if (!area.isConnected || document.getElementById('inspector').contains(document.activeElement)) return;
    area.focus({ preventScroll: true });
    if (o._caret === 'all') area.select(); else area.setSelectionRange(area.value.length, area.value.length);
    delete o._caret;
  });
  return area;
}

export function startEditing(p, o) {
  ui.sel = { uid: p.uid, id: o.id };
  ui.editing = o.id;
  sync();
}

export function endEditing() {
  if (!ui.editing) return;
  const id = ui.editing;
  ui.editing = null;
  for (const p of state.pages) {
    const o = p.objects.find((x) => x.id === id);
    if (!o) continue;
    if (isUntouched(o)) ui.sel = null;
    else if (!o.text.trim()) {
      p.objects = p.objects.filter((x) => x !== o);
      if (o.restore) p.objects.push(o.restore); // nothing was typed: keep the original lettering
      ui.sel = null;
    }
    else if (o.restore) { // retyped lettering: match its old length when the words are about the same
      const fit = o.restore.w / o.w;
      if (fit > 0.8 && fit < 1.25) { o.size = +(o.size * fit).toFixed(1); measure(o); }
    }
    delete o.restore;
  }
  putBackUntouched();
  commit();
}

/** Turn a piece of the PDF's own text into an editable object. */
export async function convertRun(p, run) {
  const fx = run.fx && { src: p.src, xref: run.fx };
  if (fx) await loadEmbedded(fx);
  const o = { id: newId(), type: 'text', rot: 0, text: run.t.replace(/\u00a0/g, ' '), size: run.size, color: run.color,
    family: run.family, bold: run.bold, italic: run.italic, fx };
  // Keep lines the PDF squeezes, stretches or spaces out exactly as wide as they were.
  const spaces = o.text.split(' ').length - 1;
  let sx = run.ink / textWidth(o, o.text.replaceAll(' ', ''));
  if (usesEmbedded(o) && Math.abs(sx - 1) > 0.004) {
    // For stretched text the reported size blends width and height; undo that.
    o.size = +(run.size / sx).toFixed(2);
    sx *= sx;
  }
  const ls = (run.box[2] - run.box[0] - run.ink - run.blank) / Math.max(1, [...o.text].length - 1);
  if (sx > 0.3 && sx < 3 && Math.abs(sx - 1) > 0.004) o.sx = +sx.toFixed(4);
  const ws = spaces ? (run.blank - textWidth(o, ' '.repeat(spaces))) / spaces : 0;
  if (Math.abs(ls) > 0.01) o.ls = +ls.toFixed(3);
  if (Math.abs(ws) > 0.02) o.ws = +ws.toFixed(3);
  o.x = run.x;
  o.y = run.y - baselineOffset(o);
  measure(o);
  markOrigin(o, 'erase', [run.strip]);
  p.erase.push(run.strip);
  p.objects.push(o);
  return o;
}
export const isErased = (p, run) => p.erase.some((r) => String(r) === String(run.strip));

function newText(p, x, y) {
  const o = { id: newId(), type: 'text', rot: 0, text: '', ...ui.opts.text, x, y: y - ui.opts.text.size * 0.6 };
  measure(o);
  p.objects.push(o);
  startEditing(p, o);
}

// ------------------------------------------------------------ form fields already in the PDF
function widgetNode(p, w) {
  const e = p.widgets[w.i] || {};
  if (e.deleted) return null;
  const [x, y, x2, y2] = e.box || w.box;
  const style = place({ x, y, w: x2 - x, h: y2 - y });
  if (ui.tool === 'editfields') {
    return h('div', { class: 'widget handle-only', data: { widget: w.i }, style, title: e.name || w.name }, h('span', {}, e.name || w.name));
  }
  if (w.kind === 'signature' || w.kind === 'button') return null;
  style.fontSize = `${w.size || Math.min((y2 - y) * 0.68, 12)}px`;
  const set = (patch) => { p.widgets[w.i] = { ...(p.widgets[w.i] || {}), ...patch }; };
  const common = { class: `widget ${w.kind}`, style, disabled: w.readonly, 'aria-label': w.name, title: w.name };
  if (w.kind === 'checkbox' || w.kind === 'radio') {
    return h('button', { ...common, type: 'button', 'aria-pressed': String(e.checked ?? w.checked), onclick: () => {
      const on = !(e.checked ?? w.checked);
      if (w.kind === 'radio') {
        if (!on) return;
        for (const q of state.pages.filter((q) => q.src === p.src)) {
          for (const other of infoOf(q)?.widgets || []) {
            if (other.kind === 'radio' && other.name === w.name) q.widgets[other.i] = { ...(q.widgets[other.i] || {}), checked: false };
          }
        }
      }
      set({ checked: on });
      commit();
    } }, h('span', {}, (e.checked ?? w.checked) ? (w.kind === 'radio' ? '●' : '✓') : ''));
  }
  const value = e.value ?? w.value;
  const save = (ev) => { set({ value: ev.target.value }); commit(); };
  if (w.kind === 'dropdown' || w.kind === 'list') {
    const options = w.options.includes(value) ? w.options : [value, ...w.options];
    return h('select', { ...common, onchange: save }, options.map((o) => h('option', { value: o, selected: o === value }, o)));
  }
  return h(w.multiline ? 'textarea' : 'input', { ...common, value, maxLength: w.max || 524288, spellcheck: false, onchange: save });
}

// ------------------------------------------------------------ page drawing
let redrawing = false;
function drawLayer(p, v) {
  redrawing = true;
  const info = infoOf(p);
  const t = ui.tool;
  const hits = h('div', { class: 'hits' });
  const hit = (cls, box, data, title) => hits.append(h('b', { class: cls, data, title, style: place({ x: box[0], y: box[1], w: box[2] - box[0], h: box[3] - box[1] }) }));
  if (info) {
    if (t === 'text' || t === 'select') {
      info.art.forEach((a, i) => {
        if ((t === 'text' && !a.letters) || artErased(p, a.box)) return;
        const [x, y, x2, y2] = a.box, px = Math.max(1, (5 - (x2 - x)) / 2), py = Math.max(1, (5 - (y2 - y)) / 2); // thin lines need a wider target
        hit(`art${a.hollow && x2 - x > 12 && y2 - y > 12 ? ' hollow' : ''}`, [x - px, y - py, x2 + px, y2 + py], { art: i });
      });
    }
    if (t === 'image' || t === 'select') {
      const small = (b) => (b[2] - b[0]) * (b[3] - b[1]) < p.w * p.h * 0.7; // page backgrounds need the Image tool
      for (const im of info.images) if (!p.eraseImages.includes(im.xref) && (t === 'image' || small(im.box))) hit('pic', im.box, { xref: im.xref });
    }
    if (t === 'text' || t === 'select') {
      info.runs.forEach((r, i) => {
        if (!isErased(p, r)) hit('run', r.box, { run: i });
      });
    }
    if (MARKUP_TOOLS.includes(t) || t === 'note' || t === 'select') {
      for (const a of info.annots) {
        if (!p.delAnnots.includes(a.i)) hit('annot', a.box, { annot: a.i }, a.text || a.type);
      }
    }
  }
  keepFocus(() => v.layer.querySelector('.fields'), () => v.layer.replaceChildren(
    v.img, // inside the layer so highlights can blend with it
    hits,
    h('div', { class: 'fields' }, (info?.widgets || []).map((w) => widgetNode(p, w))),
    h('div', { class: 'objs' }, p.objects.map((o) => objectNode(p, o)), t === 'link' ? linksOf(p).map(linkNode) : []),
    h('div', { class: 'selection' }),
  ));
  redrawing = false;
  placeSelection(p);
}

function selectionBox(p) {
  const s = selected();
  if (!s || s.page.uid !== p.uid) return null;
  if (s.obj) return { ...bounds(s.obj), rot: s.obj.rot, obj: s.obj };
  const [x, y, x2, y2] = s.widget ? s.edit.box || s.widget.box : s.annot.box;
  return { x, y, w: x2 - x, h: y2 - y, widget: s.widget };
}

export function placeSelection(p) {
  const v = views.get(p.uid);
  const holder = v?.layer.querySelector('.selection');
  if (!holder) return;
  const b = selectionBox(p);
  holder.replaceChildren();
  if (!b) return;
  const frame = h('div', { class: `frame${ui.editing ? ' editing' : ''}`, style: place(b, b.rot) });
  const o = b.obj;
  if (o?.type === 'line') {
    o.points.forEach(([x, y], i) => frame.append(h('u', { class: 'handle', data: { end: i }, style: { left: `${x - b.x}px`, top: `${y - b.y}px` } })));
  } else if (b.widget || (o && !['text', 'markup', 'note'].includes(o.type))) {
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const sides = KEEPS_SHAPE.includes(o?.type) ? [] : [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (const [hx, hy] of [...corners, ...sides]) {
      frame.append(h('u', { class: 'handle', data: { hx, hy }, style: { left: `${50 + hx * 50}%`, top: `${50 + hy * 50}%`, cursor: hx * hy === 0 ? (hx ? 'ew-resize' : 'ns-resize') : hx * hy > 0 ? 'nwse-resize' : 'nesw-resize' } }));
    }
  }
  if (o?.type === 'text') frame.append(h('u', { class: 'grip', title: 'Drag to move' }));
  holder.append(frame);
}

function drawImage(p, v) {
  if (!p.src || !v.near) return;
  const need = ui.zoom * (window.devicePixelRatio || 1);
  const url = pageImage(p, [1, 1.5, 2, 3, 4].find((s) => s >= need) || 4);
  if (v.url === url) return;
  v.url = url;
  const next = new Image();
  next.onload = () => { if (v.url === url) { v.img.src = url; v.sheet.classList.remove('loading'); } };
  next.onerror = () => { if (v.url === url) { v.url = null; toast(`Page ${state.pages.indexOf(p) + 1} could not be drawn.`, true); } };
  next.src = url;
}

const watcher = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const v = views.get(e.target.dataset.uid);
    if (!v) continue;
    v.near = e.isIntersecting;
    const p = pageBy(e.target.dataset.uid);
    if (!p) continue;
    if (v.near) {
      drawImage(p, v);
      if (!infoOf(p)) loadInfo(p).then(() => { if (views.get(p.uid) === v) drawLayer(pageBy(p.uid) || p, v); }, (err) => toast(err.message, true));
    } else if (state.pages.length > 25 && p.src) { v.img.removeAttribute('src'); v.url = null; }
  }
}, { root: canvas, rootMargin: '900px 0px' });

function makeView(p) {
  const uid = p.uid;
  const act = (name, label, fn) => h('button', { class: 'tiny', title: label, 'aria-label': label, onclick: () => fn(pageBy(uid)) }, icon(name));
  const img = h('img', { class: 'bg', alt: '', draggable: false });
  const layer = h('div', { class: 'layer' });
  const sheet = h('div', { class: 'sheet' + (p.src ? ' loading' : '') }, layer);
  const root = h('section', { class: 'page', data: { uid } },
    h('header', {}, h('span', { class: 'num' }),
      act('left', 'Rotate left', (q) => turnPage(q, 3)), act('right', 'Rotate right', (q) => turnPage(q, 1)),
      act('copy', 'Duplicate page', duplicatePage), act('trash', 'Delete page', deletePage),
      h('button', { class: 'tiny wide', onclick: () => insertBlank(pageBy(uid)) }, icon('plus'), 'Blank page below')),
    sheet);
  const v = { root, sheet, img, layer, sig: '', near: false };
  sheet.addEventListener('pointerdown', (e) => pointerDown(e, uid));
  sheet.addEventListener('dblclick', (e) => {
    if (ui.tool !== 'select' || e.target.closest('.widget')) return;
    Promise.resolve(lifting).then(() => { // the first click may still be picking the text up
      const s = selected();
      if (s?.page.uid === uid && s.obj?.type === 'text') startEditing(s.page, s.obj);
    });
  });
  views.set(uid, v);
  watcher.observe(root);
  return v;
}

const editRun = async (p, run) => { if (!isErased(p, run)) startEditing(p, await convertRun(p, run)); };

export function drawPages() {
  putBackUntouched();
  const live = new Set(state.pages.map((p) => p.uid));
  for (const [uid, v] of views) if (!live.has(uid)) { watcher.unobserve(v.root); v.root.remove(); views.delete(uid); }
  state.pages.forEach((p, i) => {
    const v = views.get(p.uid) || makeView(p);
    if (list.children[i] !== v.root) list.insertBefore(v.root, list.children[i] || null);
    v.root.querySelector('.num').textContent = `Page ${i + 1}`;
    v.sheet.style.width = `${p.w * ui.zoom}px`;
    v.sheet.style.height = `${p.h * ui.zoom}px`;
    v.layer.style.width = `${p.w}px`;
    v.layer.style.height = `${p.h}px`;
    v.layer.style.transform = `scale(${ui.zoom})`;
    v.layer.style.setProperty('--px', 1 / ui.zoom);
    v.sheet.dataset.tool = ui.tool.split(':')[0];
    const mine = ui.sel?.uid === p.uid;
    const sig = JSON.stringify([p, ui.tool, mine && ui.sel, mine && ui.editing, !!infoOf(p)]);
    if (sig !== v.sig) {
      v.sig = sig;
      drawLayer(p, v);
      if (v.near && !infoOf(p)) loadInfo(p).then(() => { v.sig = ''; drawPages(); }, () => {});
    }
    drawImage(p, v);
  });
}
onChange(drawPages);

// ------------------------------------------------------------ page operations
export function turnPage(p, times) { endEditing(); rotatePage(p, times); ui.sel = null; commit(); }
export function deletePage(p) {
  if (state.pages.length === 1) return toast('A document needs at least one page.', true);
  state.pages = state.pages.filter((q) => q !== p);
  ui.sel = null;
  commit();
  toast('Page deleted. Undo brings it back.');
}
export function insertBlank(after) {
  const p = makePage({ w: after.w, h: after.h });
  state.pages.splice(state.pages.indexOf(after) + 1, 0, p);
  commit();
  scrollToPage(p.uid);
}
function duplicatePage(p) {
  const q = structuredClone(p);
  q.uid = newId();
  const ids = new Map(q.objects.map((o) => [o.id, newId()]));
  q.objects.forEach((o) => { o.id = ids.get(o.id); if (o.carry) o.carry = o.carry.map((c) => ids.get(c)); });
  q.links?.forEach((l) => { l.id = newId(); });
  state.pages.splice(state.pages.indexOf(p) + 1, 0, q);
  commit();
}
export function scrollToPage(uid) { views.get(uid)?.root.scrollIntoView({ block: 'start', behavior: 'instant' }); }
export function scrollToBox(uid, y) {
  const v = views.get(uid);
  if (v) canvas.scrollTop += v.sheet.getBoundingClientRect().top + y * ui.zoom - canvas.getBoundingClientRect().top - canvas.clientHeight / 3;
}

/** Middle of the visible part of the current page, in page coordinates. */
export function viewCentre() {
  const p = pageBy(ui.current) || state.pages[0];
  const r = views.get(p.uid).sheet.getBoundingClientRect(), c = canvas.getBoundingClientRect();
  const mid = (a0, a1, b0, b1) => (Math.max(a0, b0) + Math.min(a1, b1)) / 2;
  return { page: p, x: (mid(r.left, r.right, c.left, c.right) - r.left) / ui.zoom, y: (mid(r.top, r.bottom, c.top, c.bottom) - r.top) / ui.zoom };
}

canvas.addEventListener('scroll', () => {
  const mid = canvas.getBoundingClientRect().top + canvas.clientHeight * 0.4;
  let best = null;
  for (const p of state.pages) {
    const r = views.get(p.uid)?.root.getBoundingClientRect();
    if (r && r.top <= mid) best = p.uid; else if (r) break;
  }
  if (best && best !== ui.current) { ui.current = best; document.dispatchEvent(new Event('currentpage')); }
}, { passive: true });

// ------------------------------------------------------------ pointer work
function track(e, move, done) {
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  const onMove = (ev) => move(ev);
  const finish = (ev) => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', finish);
    target.removeEventListener('pointercancel', finish);
    done(ev);
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', finish);
}

function pointerDown(e, uid) {
  if (e.button !== 0 || e.target.closest('textarea, input, select, button')) return;
  const p = pageBy(uid);
  const v = views.get(uid);
  const at = (ev) => {
    const r = v.sheet.getBoundingClientRect();
    return [(ev.clientX - r.left) / ui.zoom, (ev.clientY - r.top) / ui.zoom];
  };
  const [x, y] = at(e);
  e.preventDefault();
  if (document.activeElement !== document.body) document.activeElement.blur();
  const hit = e.target;
  const s = selected();

  if (hit.classList.contains('handle')) return resize(e, p, v, s, hit, at);
  if (hit.classList.contains('grip') && s) return drag(e, p, v, s, at);
  const wasEditing = !!ui.editing;
  endEditing();

  const widget = hit.closest('[data-widget]');
  if (widget) {
    ui.sel = { uid, widget: +widget.dataset.widget };
    sync();
    return drag(e, p, v, selected(), at);
  }
  const node = hit.closest('.obj');
  const o = node && [...p.objects, ...linksOf(p)].find((q) => q.id === node.dataset.id);
  if (o && ui.tool === 'text' && o.type === 'text') return startEditing(p, o);
  // Any tool can pick up what it makes; freehand and markup tools always draw.
  if (o && !['pen', 'marker', 'cross', 'check', 'dot', ...MARKUP_TOOLS].includes(ui.tool)) {
    ui.sel = { uid, id: o.id };
    sync();
    return drag(e, p, v, selected(), at);
  }
  const annot = hit.closest('.annot');
  if (annot && ui.tool === 'select') { ui.sel = { uid, annot: +annot.dataset.annot }; return sync(); }
  if (ui.sel) { ui.sel = null; sync(); }
  const t = ui.tool;
  const { run, xref, art } = hit.dataset;
  const info = infoOf(p);
  if (run != null && t === 'select') return liftAndDrag(e, p, v, at, () => convertRun(p, info.runs[run]));
  if (xref != null) return liftAndDrag(e, p, v, at, () => liftImage(p, info.images.find((im) => im.xref === +xref)));
  if (art != null) return liftAndDrag(e, p, v, at, () => liftArt(p, info.art[art]));
  if (t === 'text') {
    if (run != null) return editRun(p, info.runs[run]);
    if (!wasEditing) newText(p, x, y);
  } else if (t === 'note') {
    add(p, { type: 'note', x: x - 10, y: y - 10, text: '' });
    document.querySelector('#inspector textarea')?.focus();
  } else if (['cross', 'check', 'dot'].includes(t)) {
    p.objects.push({ id: newId(), type: 'symbol', symbol: t, rot: 0, x: x - 7, y: y - 7, w: 14, h: 14, ...ui.opts.symbol });
    commit();
  } else if (t === 'pen' || t === 'marker') ink(e, p, v, at, x, y);
  else if (t === 'line' || t === 'arrow') line(e, p, v, at, x, y);
  else if (BOX_TOOLS.includes(t) || fieldTool()) box(e, p, v, at, x, y);
  else if (MARKUP_TOOLS.includes(t)) markup(e, p, v, at, x, y);
}

function add(p, props) {
  const o = { id: newId(), ...props };
  if (o.type === 'link') ensureLinks(p).push(o); else p.objects.push(o);
  ui.sel = { uid: p.uid, id: o.id };
  commit();
  return o;
}
export const addObject = add;

/** Everything that moves with an object: itself, its frame and any text printed on it. */
const movingNodes = (v, o) => [v.layer.querySelector('.frame'), ...[o.id, ...(o.carry || [])].map((id) => v.layer.querySelector(`.obj[data-id="${id}"]`))];

function drag(e, p, v, s, at) {
  if (!s || s.annot) return;
  const [x0, y0] = at(e);
  const id = ui.sel.id;
  let dx = 0, dy = 0;
  const nodes = id ? movingNodes(v, s.obj) : [v.layer.querySelector(`[data-widget="${ui.sel.widget}"]`), v.layer.querySelector('.frame')];
  track(e, (ev) => {
    const [x, y] = at(ev);
    dx = x - x0; dy = y - y0;
    if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    nodes.forEach((n) => { if (n) n.style.translate = `${dx}px ${dy}px`; });
  }, () => {
    if (Math.hypot(dx, dy) * ui.zoom < 3) { nodes.forEach((n) => { if (n) n.style.translate = ''; }); return; }
    nudge(dx, dy);
  });
}

export function nudge(dx, dy) {
  const s = selected();
  if (!s) return;
  if (s.obj) {
    if (s.obj.type === 'link') ensureLinks(s.page);
    const o = selected().obj;
    [o, ...s.page.objects.filter((q) => o.carry?.includes(q.id))].forEach((q) => moveBy(q, dx, dy));
  } else if (s.widget) {
    const b = s.edit.box || s.widget.box;
    s.page.widgets[s.widget.i] = { ...s.edit, box: [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy] };
  }
  commit();
}

function resize(e, p, v, s, handle, at) {
  if (s.obj?.type === 'link') { ensureLinks(p); s = selected(); }
  const [x0, y0] = at(e);
  const { hx, hy, end } = handle.dataset;
  const o = s.obj;
  const start = o ? structuredClone(o) : null;
  const wb = s.widget && (s.edit.box || s.widget.box);
  track(e, (ev) => {
    const [x, y] = at(ev);
    if (end != null) {
      let pt = [x, y];
      if (ev.shiftKey) pt = snapLine(o.points[1 - end], pt);
      o.points[end] = pt;
    } else {
      const [dx, dy] = unturn(o?.rot, x - x0, y - y0);
      const b = o ? bounds(start) : { x: wb[0], y: wb[1], w: wb[2] - wb[0], h: wb[3] - wb[1] };
      let w = Math.max(4, b.w + dx * hx), hh = Math.max(4, b.h + dy * hy);
      if (KEEPS_SHAPE.includes(o?.type) !== ev.shiftKey && hx * hy !== 0) {
        const k = Math.max(w / b.w, hh / b.h);
        w = b.w * k; hh = b.h * k;
      }
      const r = { ...b, rot: o?.rot };
      resizeAnchored(r, +hx, +hy, w, hh);
      if (o?.points) o.points = start.points.map(([px, py]) => [r.x + ((px - b.x) / (b.w || 1)) * w, r.y + ((py - b.y) / (b.h || 1)) * hh]);
      else if (o) Object.assign(o, { x: r.x, y: r.y, w, h: hh });
      else p.widgets[s.widget.i] = { ...s.edit, box: [r.x, r.y, r.x + w, r.y + hh] };
    }
    drawLayer(p, v);
  }, commit);
}

const snapLine = ([ax, ay], [x, y]) => {
  const a = Math.round(Math.atan2(y - ay, x - ax) / (Math.PI / 12)) * (Math.PI / 12), d = Math.hypot(x - ax, y - ay);
  return [ax + d * Math.cos(a), ay + d * Math.sin(a)];
};

function preview(p, v, o) {
  const old = v.layer.querySelector('.draft');
  const node = o.type === 'link' ? linkNode(o) : objectNode(p, o);
  node.classList.add('draft');
  if (old) old.replaceWith(node); else v.layer.append(node);
}
const dropPreview = (v) => v.layer.querySelector('.draft')?.remove();

function ink(e, p, v, at, x, y) {
  const o = { type: 'ink', points: [[x, y]], ...ui.opts[ui.tool], opacity: ui.tool === 'marker' ? 0.4 : 1 };
  track(e, (ev) => {
    for (const c of ev.getCoalescedEvents?.() || [ev]) {
      const q = at(c), last = o.points.at(-1);
      if (Math.hypot(q[0] - last[0], q[1] - last[1]) > 0.8) o.points.push(q.map((n) => +n.toFixed(2)));
    }
    if (ev.shiftKey) o.points = [o.points[0], snapLine(o.points[0], at(ev))];
    preview(p, v, o);
  }, () => { dropPreview(v); p.objects.push({ id: newId(), ...o }); commit(); });
}

function line(e, p, v, at, x, y) {
  const { stroke, width } = ui.opts.shape;
  const o = { type: 'line', arrow: ui.tool === 'arrow', stroke, width: width || 1, points: [[x, y], [x, y]] };
  track(e, (ev) => { o.points[1] = ev.shiftKey ? snapLine([x, y], at(ev)) : at(ev); preview(p, v, o); }, () => {
    dropPreview(v);
    if (Math.hypot(o.points[1][0] - x, o.points[1][1] - y) > 4) add(p, o);
  });
}

function box(e, p, v, at, x, y) {
  const kind = fieldTool();
  const t = ui.tool;
  const o = kind ? newField(kind)
    : t === 'cover' ? { type: 'whiteout', ...ui.opts.cover }
      : t === 'link' ? { type: 'link', url: '' }
        : { type: t, ...ui.opts.shape };
  Object.assign(o, { x, y, w: 0, h: 0 });
  track(e, (ev) => {
    let [x2, y2] = at(ev);
    if (ev.shiftKey) { const d = Math.max(Math.abs(x2 - x), Math.abs(y2 - y)); x2 = x + Math.sign(x2 - x) * d; y2 = y + Math.sign(y2 - y) * d; }
    Object.assign(o, { x: Math.min(x, x2), y: Math.min(y, y2), w: Math.abs(x2 - x), h: Math.abs(y2 - y) });
    preview(p, v, o);
  }, () => {
    dropPreview(v);
    if (o.w < 5 || o.h < 5) {
      if (!kind) return;
      const [w, hh] = FIELD_SIZES[kind];
      Object.assign(o, { x, y: y - hh / 2, w, h: hh });
    }
    add(p, o);
  });
}

function newField(kind) {
  const names = new Set(state.pages.flatMap((q) => [...q.objects.map((o) => o.name), ...(infoOf(q)?.widgets || []).map((w) => w.name)]));
  if (kind === 'radio') {
    const last = state.pages.flatMap((q) => q.objects).filter((o) => o.kind === 'radio').at(-1);
    const name = last?.name || 'choice';
    const n = state.pages.flatMap((q) => q.objects).filter((o) => o.kind === 'radio' && o.name === name).length + 1;
    return { type: 'field', kind, name, value: `option${n}`, checked: false };
  }
  let n = 1;
  while (names.has(`${kind}${n}`)) n++;
  return { type: 'field', kind, name: `${kind}${n}`, value: '', checked: false, size: 11,
    options: kind === 'dropdown' ? ['Option 1', 'Option 2'] : undefined };
}

function markup(e, p, v, at, x, y) {
  const words = infoOf(p)?.words || [];
  const nearest = ([px, py]) => {
    let best = -1, d = 1e9;
    words.forEach((w, i) => {
      const dist = Math.hypot(Math.max(w[0] - px, 0, px - w[2]), 2 * Math.max(w[1] - py, 0, py - w[3]));
      if (dist < d) { d = dist; best = i; }
    });
    return d < 40 ? best : -1;
  };
  const first = nearest([x, y]);
  if (first < 0) return toast(words.length ? 'Drag across text to mark it.' : 'No selectable text here. Use the marker to highlight freehand.');
  const o = { type: 'markup', style: ui.tool, color: ui.opts[ui.tool].color, rects: [] };
  const span = (last) => {
    const lines = new Map();
    for (const w of words.slice(Math.min(first, last), Math.max(first, last) + 1)) {
      const r = lines.get(w[4]);
      if (r) { r[0] = Math.min(r[0], w[0]); r[1] = Math.min(r[1], w[1]); r[2] = Math.max(r[2], w[2]); r[3] = Math.max(r[3], w[3]); }
      else lines.set(w[4], w.slice(0, 4));
    }
    o.rects = [...lines.values()];
    preview(p, v, o);
  };
  span(first);
  track(e, (ev) => { const n = nearest(at(ev)); if (n >= 0) span(n); }, () => { dropPreview(v); p.objects.push({ id: newId(), ...o }); commit(); });
}

// ------------------------------------------------------------ picking up what is already in the PDF
let lifting = null;

/** Pick something up from the PDF and let the same press drag it. */
function liftAndDrag(e, p, v, at, lift) {
  if (lifting) return;
  const [x0, y0] = at(e);
  let dx = 0, dy = 0, release;
  const released = new Promise((done) => { release = done; });
  let o = null;
  const follow = () => { if (o) for (const n of movingNodes(v, o)) if (n) n.style.translate = `${dx}px ${dy}px`; };
  track(e, (ev) => {
    const [x, y] = at(ev);
    dx = x - x0; dy = y - y0;
    if (ev.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    follow();
  }, release);
  lifting = (async () => {
    try {
      o = await lift();
      ui.sel = { uid: p.uid, id: o.id };
      sync();
      follow();
      await released;
      if (Math.hypot(dx, dy) * ui.zoom >= 3) nudge(dx, dy);
      else { dx = dy = 0; follow(); }
    } catch (err) { toast(err.message, true); } finally { lifting = null; }
  })();
}

const post = async (path, body) => (await api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
const near = (a, b) => a.every((n, i) => Math.abs(n - b[i]) < 1);
const artErased = (p, [x, y, x2, y2]) => p.eraseArt.some((r) => r[0] <= x + 0.6 && r[1] <= y + 0.6 && r[2] >= x2 - 0.6 && r[3] >= y2 - 0.6);

async function liftImage(p, im) {
  const free = infoOf(p).images.filter((q) => !p.eraseImages.includes(q.xref));
  const stack = [...new Set(free.filter((q) => near(q.box, im.box)).map((q) => q.xref))]; // some files layer several in one spot
  const spots = free.filter((q) => q.xref === im.xref);
  const made = await Promise.all(spots.map(async ({ box }) => {
    const { id } = await post(`docs/${p.src}/pages/${p.index}/grab`, { rot: p.rot, xrefs: spots.length > 1 ? [im.xref] : stack, box });
    return { id: newId(), type: 'image', rot: 0, asset: id, x: box[0], y: box[1], w: box[2] - box[0], h: box[3] - box[1] };
  }));
  const gone = spots.length > 1 ? [im.xref] : stack;
  p.eraseImages.push(...gone);
  p.objects.unshift(...made);
  if (made.length === 1) markOrigin(made[0], 'eraseImages', gone);
  for (const [i, o] of made.entries()) await carryText(p, o, spots[i].box, im.z);
  return made[spots.indexOf(im)] || made[0];
}

async function liftArt(p, { box, letters, hollow, z }) {
  const { parts } = await post(`docs/${p.src}/pages/${p.index}/art`, { rot: p.rot, box, erased: p.eraseArt });
  const w = box[2] - box[0], hh = box[3] - box[1];
  const o = markOrigin({ id: newId(), type: 'art', rot: 0, letters, x: box[0], y: box[1], w, h: hh, vw: w, vh: hh, parts }, 'eraseArt', [box]);
  p.eraseArt.push(box);
  p.objects.unshift(o);
  if (!hollow) await carryText(p, o, box, z); // an outline hides nothing
  return o;
}

/** Text printed on top of something being picked up has to come along, or it would be hidden. */
async function carryText(p, o, box, z) {
  const on = infoOf(p).runs.filter((r) => {
    const x = (r.box[0] + r.box[2]) / 2, y = (r.box[1] + r.box[3]) / 2;
    return r.z > z && x > box[0] && x < box[2] && y > box[1] && y < box[3] && !isErased(p, r);
  });
  if (!on.length) return;
  const texts = [];
  for (const r of on) texts.push(await convertRun(p, r));
  o.carry = texts.map((t) => t.id);
  if (o.origin) markOrigin(o, o.origin.list, o.origin.values);
}

/** Swap lettering that is stored as a drawing for real text in the same place. */
export function retypeArt() {
  const s = selected();
  if (s?.obj?.type !== 'art') return;
  const o = s.obj;
  const size = +(o.h / 0.93).toFixed(1); // from the top of the capitals to the bottom of the commas
  const t = { id: newId(), type: 'text', rot: 0, text: '', family: 'Arial', bold: true, italic: false, fx: null, size,
    color: o.parts.find((q) => q.fill)?.fill || '#111111', x: o.x };
  t.y = o.y + size * 0.73 - baselineOffset(t);
  measure(t);
  t.restore = o;
  s.page.objects = s.page.objects.map((q) => (q === o ? t : q));
  startEditing(s.page, t);
}
