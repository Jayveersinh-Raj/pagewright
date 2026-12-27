// The tool rail, the inspector, and the side panel (pages, comments, files).
import {
  commit, duplicateSelected, ensureLinks, finishTyping, h, icon, infoOf, keepFocus, measure, newId, onChange, pageBy, pageImage, removeSelected,
  selected, state, sync, toast, ui, uploadAsset,
} from './store.js';
import { addObject, deletePage, endEditing, insertBlank, retypeArt, scrollToBox, scrollToPage, turnPage, viewCentre } from './view.js';
import { openSigner, savedSignatures, forgetSignature } from './sign.js';

const rail = document.getElementById('rail');
const inspector = document.getElementById('inspector');
const side = document.getElementById('side');
const FAMILIES = ['Arial', 'Calibri', 'Courier New', 'Georgia', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
const INKS = ['#111111', '#1c3d8f', '#c92a2a', '#2f9e44', '#f08c00', '#7048e8', '#ffffff'];
const PASTELS = ['#ffe066', '#b2f2bb', '#a5d8ff', '#fcc2d7', '#ffc078'];
const COVERS = ['#ffffff', '#111111', '#f1f3f5', '#fff9db'];

// group -> label, icon, shortcut, sub-tools
export const GROUPS = {
  select: ['Select', 'select', 'v', ['select']],
  text: ['Text', 'text', 't', ['text']],
  image: ['Image', 'image', 'i', ['image']],
  sign: ['Sign', 'sign', 's', ['sign']],
  forms: ['Forms', 'forms', 'f', ['fill', 'cross', 'check', 'dot', 'field:text', 'field:multiline', 'field:dropdown',
    'field:checkbox', 'field:radio', 'field:signature', 'editfields']],
  link: ['Link', 'link', 'l', ['link']],
  cover: ['Cover', 'cover', 'w', ['cover']],
  markup: ['Mark up', 'markup', 'm', ['highlight', 'underline', 'strike', 'marker']],
  draw: ['Draw', 'draw', 'd', ['pen']],
  shapes: ['Shapes', 'shapes', 'h', ['rect', 'ellipse', 'line', 'arrow']],
  note: ['Comment', 'note', 'c', ['note']],
};
const groupOf = (tool) => Object.keys(GROUPS).find((g) => GROUPS[g][3].includes(tool));
const NAMES = {
  highlight: 'Highlight', underline: 'Underline', strike: 'Strike out', marker: 'Freehand marker',
  rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow',
  fill: 'Fill in', cross: 'Cross', check: 'Tick', dot: 'Dot',
  'field:text': 'Text', 'field:multiline': 'Paragraph', 'field:dropdown': 'Dropdown', 'field:checkbox': 'Checkbox',
  'field:radio': 'Radio button', 'field:signature': 'Signature box',
};

export function setTool(tool) {
  finishTyping();
  endEditing();
  const g = groupOf(tool);
  ui.tool = tool;
  ui.variant[g] = tool;
  ui.sel = null;
  sync();
}
export const setGroup = (g) => setTool(ui.variant[g] || GROUPS[g][3][0]);

function drawRail() {
  const active = groupOf(ui.tool);
  rail.replaceChildren(...Object.entries(GROUPS).map(([g, [label, ic, key]]) => h('button', {
    class: g === active ? 'on' : '', 'aria-pressed': String(g === active), title: `${label} (${key.toUpperCase()})`,
    onclick: () => setGroup(g),
  }, icon(ic), h('span', {}, label))));
}

// ------------------------------------------------------------ controls
const row = (label, ...control) => h('label', { class: 'row' }, h('span', {}, label), ...control);
const field = (label, control) => h('div', { class: 'row' }, h('span', {}, label), control);
const button = (label, ic, onclick, cls = '') => h('button', { type: 'button', class: `btn ${cls}`, onclick }, ic && icon(ic), label);
const hint = (text) => h('p', { class: 'hint' }, text);
const range = (value, min, max, step, set) => h('input', { type: 'range', min, max, step, value, onchange: (e) => set(+e.target.value) });
const textInput = (value, set, props = {}) => h('input', { type: 'text', value: value ?? '', onchange: (e) => set(e.target.value), ...props });
const toggle = (label, checked, set) => h('label', { class: 'check' },
  h('input', { type: 'checkbox', checked, onchange: (e) => set(e.target.checked) }), label);

function swatches(value, colours, set, allowNone) {
  const same = (c) => c.toLowerCase() === String(value).toLowerCase();
  return h('div', { class: 'swatches' },
    allowNone && h('button', { type: 'button', class: `none${value === 'none' ? ' on' : ''}`, title: 'None', 'aria-label': 'None', onclick: () => set('none') }),
    colours.map((c) => h('button', { type: 'button', class: same(c) ? 'on' : '', style: { background: c }, title: c, 'aria-label': `Colour ${c}`, onclick: () => set(c) })),
    h('input', { type: 'color', value: value === 'none' ? '#ffffff' : value, title: 'Custom colour', 'aria-label': 'Custom colour', onchange: (e) => set(e.target.value) }));
}

function textStyle(t, set) {
  const style = (key, label, tag) => h('button', { type: 'button', class: `btn${t[key] ? ' on' : ''}`, 'aria-pressed': String(!!t[key]),
    onclick: () => set({ [key]: !t[key], fx: null, sx: 1, ls: 0, ws: 0 }) }, h(tag, {}, label));
  return [
    row('Font', h('select', { onchange: (e) => set({ family: e.target.value, fx: null, sx: 1, ls: 0, ws: 0 }) },
      FAMILIES.map((f) => h('option', { value: f, selected: f === t.family }, f)))),
    row('Size', h('input', { type: 'number', min: 2, max: 300, step: 0.5, value: t.size,
      onchange: (e) => set({ size: Math.min(300, Math.max(2, +e.target.value || 12)) }) })),
    h('div', { class: 'pair' }, style('bold', 'Bold', 'b'), style('italic', 'Italic', 'i')),
    field('Colour', swatches(t.color, INKS, (color) => set({ color }))),
  ];
}

function shapeStyle(o, set, filled) {
  return [
    field('Outline', swatches(o.stroke, INKS, (stroke) => set({ stroke }))),
    field(`Thickness ${o.width}`, range(o.width, filled ? 0 : 0.5, 20, 0.5, (width) => set({ width }))),
    filled && field('Fill', swatches(o.fill, INKS, (fill) => set({ fill }), true)),
    filled && field(`Opacity ${Math.round((o.opacity ?? 1) * 100)}%`, range(o.opacity ?? 1, 0.1, 1, 0.1, (opacity) => set({ opacity }))),
  ];
}

const coverChoice = (o, set) => [
  toggle('Also delete what is underneath', o.redact, set),
  hint(o.redact ? 'Text and image areas under the cover are removed from the saved file.'
    : 'The cover only hides content. Anyone with the file can still copy the text under it.'),
];

// ------------------------------------------------------------ selection
function selectionPanel(s) {
  const foot = (...more) => h('div', { class: 'foot' }, ...more, button('Delete', 'trash', removeSelected, 'danger'));
  if (s.annot) return ['Existing annotation', hint(s.annot.text || `A ${s.annot.type.toLowerCase()} already in this PDF.`), foot()];
  if (s.widget) {
    const rename = (v) => {
      if (!v.trim()) return;
      s.page.widgets[s.widget.i] = { ...s.page.widgets[s.widget.i], name: v.trim() };
      commit();
    };
    return ['Form field', row('Name', textInput(s.edit.name ?? s.widget.name, rename)),
      hint('Drag to move it, or drag a handle to resize it.'), foot()];
  }

  const o = s.obj;
  const set = (patch, remember) => {
    const cur = selected();
    if (cur?.obj?.id !== o.id) return;
    if (o.type === 'link') ensureLinks(cur.page);
    Object.assign(selected().obj, patch);
    if (remember) Object.assign(ui.opts[remember], patch);
    commit();
  };
  const copy = button('Duplicate', 'copy', duplicateSelected);
  switch (o.type) {
    case 'text':
      return ['Text', ...textStyle(o, (patch) => {
        const cur = selected()?.obj;
        if (!cur) return;
        Object.assign(cur, patch);
        if (!cur.origin) { const { fx, sx, ls, ws, ...style } = patch; Object.assign(ui.opts.text, style); }
        measure(cur);
        commit();
      }), ui.editing === o.id && hint('To move this text, drag the purple bar on its left.'), foot(copy)];
    case 'image':
      return ['Image', hint('Drag a corner to resize. Hold Shift to stretch.'),
        button('Replace image', 'image', async () => {
          const f = await pickFile('image/*');
          const im = f && await prepareImage(f);
          if (im) set({ asset: im.asset, h: (o.w * im.h) / im.w });
        }), foot(copy)];
    case 'art': {
      const colours = [...new Set(o.parts.flatMap((q) => [q.fill, q.stroke]).filter(Boolean))];
      const paint = (c) => set({ parts: o.parts.map((q) => ({ ...q, fill: q.fill && c, stroke: q.stroke && c })) });
      return [o.letters ? 'Lettering' : 'Shape',
        o.letters && hint('These words were saved in the PDF as a drawing, so their letters cannot be edited. Move, resize or recolour them, or type them again as real text.'),
        o.letters && button('Replace with text', 'text', retypeArt, 'primary'),
        !o.letters && hint('Drag to move it, or drag a corner to resize it.'),
        colours.length === 1 && field('Colour', swatches(colours[0], INKS, paint)), foot(copy)];
    }
    case 'whiteout':
      return ['Cover', field('Colour', swatches(o.color, COVERS, (color) => set({ color }, 'cover'))),
        ...coverChoice(o, (redact) => set({ redact }, 'cover')), foot(copy)];
    case 'rect':
    case 'ellipse': return [NAMES[o.type], ...shapeStyle(o, (x) => set(x, 'shape'), true), foot(copy)];
    case 'line': return [o.arrow ? 'Arrow' : 'Line', ...shapeStyle(o, (x) => set(x, 'shape')), foot(copy)];
    case 'ink': return ['Drawing', ...shapeStyle(o, (x) => set(x, o.opacity < 1 ? 'marker' : 'pen')), foot(copy)];
    case 'symbol': return ['Mark', field('Colour', swatches(o.color, INKS, (color) => set({ color }, 'symbol'))), foot(copy)];
    case 'markup':
      return [NAMES[o.style], field('Colour', swatches(o.color, o.style === 'highlight' ? PASTELS : INKS.slice(0, 6), (color) => set({ color }, o.style))), foot()];
    case 'note':
      return ['Comment', h('textarea', { rows: 6, value: o.text, placeholder: 'Write a comment', 'aria-label': 'Comment', onchange: (e) => set({ text: e.target.value }) }), foot()];
    case 'link': return linkPanel(o, set, foot);
    case 'field': return fieldPanel(o, set, foot, copy);
  }
  return ['Selection', foot()];
}

function linkPanel(l, set, foot) {
  const setUrl = (v) => {
    let url = v.trim();
    if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = /^[^\s/@]+@[^\s/@]+$/.test(url) ? `mailto:${url}` : `https://${url}`;
    if (/^(javascript|data|vbscript):/i.test(url)) { toast('That kind of link is not allowed.', true); return; }
    set({ url, target: undefined });
  };
  return ['Link',
    row('Web address', textInput(l.url, setUrl, { placeholder: 'https://example.com' })),
    row('Or go to page', h('select', { onchange: (e) => set({ target: e.target.value || undefined, url: '' }) },
      h('option', { value: '' }, 'Choose a page'),
      state.pages.map((p, i) => h('option', { value: p.uid, selected: p.uid === l.target }, `Page ${i + 1}`)))),
    !l.url && !l.target && hint('Links without a destination are not saved.'), foot()];
}

const FIELD_NAMES = { text: 'Text field', multiline: 'Paragraph field', dropdown: 'Dropdown', checkbox: 'Checkbox', radio: 'Radio button', signature: 'Signature box' };
function fieldPanel(o, set, foot, copy) {
  const typed = o.kind === 'text' || o.kind === 'multiline';
  const radio = o.kind === 'radio';
  return [FIELD_NAMES[o.kind],
    row(radio ? 'Group name' : 'Name', textInput(o.name, (v) => v.trim() && set({ name: v.trim() }))),
    radio && hint('Buttons with the same group name belong together: choosing one clears the others.'),
    radio && row('Value', textInput(o.value, (v) => v.trim() && set({ value: v.trim() }))),
    typed && row('Starting text', textInput(o.value, (value) => set({ value }))),
    typed && row('Text size', h('input', { type: 'number', min: 4, max: 72, value: o.size, onchange: (e) => set({ size: +e.target.value || 11 }) })),
    o.kind === 'dropdown' && row('Choices, one per line', h('textarea', { rows: 5, value: o.options.join('\n'), onchange: (e) => {
      const options = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean);
      set({ options, value: options.includes(o.value) ? o.value : '' });
    } })),
    (radio || o.kind === 'checkbox') && toggle('Selected to begin with', o.checked, (checked) => {
      if (checked && radio) for (const q of state.pages.flatMap((p) => p.objects)) if (q.kind === 'radio' && q.name === o.name) q.checked = false;
      set({ checked });
    }), foot(copy)];
}

// ------------------------------------------------------------ tool options
function toolPanel() {
  const g = groupOf(ui.tool);
  const t = ui.tool;
  const opts = ui.opts;
  const set = (key) => (patch) => { Object.assign(opts[key], patch); drawInspector(); };
  const choices = (tools) => h('div', { class: 'choices' }, tools.map((x) => h('button', {
    type: 'button', class: `btn${x === t ? ' on' : ''}`, 'aria-pressed': String(x === t), onclick: () => setTool(x) }, NAMES[x])));
  switch (g) {
    case 'select':
      return ['Select', hint('Drag text, images, lines or shapes to move them. Double-click text to edit it. Hold Shift to move in a straight line.')];
    case 'text':
      return ['Text', hint('Click existing text to edit it, or click an empty spot to type something new.'),
        button('Find and replace', 'search', () => document.dispatchEvent(new Event('openfind'))),
        h('h3', {}, 'New text'), ...textStyle(opts.text, set('text'))];
    case 'image':
      return ['Image', button('Add an image', 'plus', addImage, 'primary'),
        hint('To move, resize, replace or delete an image already in the PDF, click it on the page.')];
    case 'sign':
      return ['Sign', button('New signature', 'plus', () => openSigner(placeSignature), 'primary'),
        h('div', { class: 'signatures' }, savedSignatures().map((s, i) => h('div', {},
          h('button', { type: 'button', class: 'sig', title: 'Place on the page', onclick: () => placeSignature(s) }, h('img', { src: s.url, alt: `Signature ${i + 1}` })),
          h('button', { type: 'button', class: 'tiny', title: 'Forget this signature', 'aria-label': 'Forget this signature',
            onclick: () => { forgetSignature(i); drawInspector(); } }, icon('close'))))),
        hint('Signatures are kept in this browser only. Click one to place it on the page in view.')];
    case 'forms': {
      const marks = ['check', 'cross', 'dot'];
      return ['Forms', choices(['fill']), hint('Click any field in the PDF and type. No fields? Use the marks below or the Text tool.'),
        h('h3', {}, 'Marks'), choices(marks),
        marks.includes(t) && field('Colour', swatches(opts.symbol.color, INKS, (color) => set('symbol')({ color }))),
        h('h3', {}, 'Add a field'), choices(GROUPS.forms[3].filter((x) => x.startsWith('field:'))),
        h('h3', {}, 'Fields already in the PDF'),
        toggle('Move, rename or delete fields', t === 'editfields', (on) => setTool(on ? 'editfields' : 'fill'))];
    }
    case 'link':
      return ['Link', hint('Drag a box where the link should be. Click an existing link to change it.')];
    case 'cover':
      return ['Cover', hint('Drag a box over anything you want gone.'),
        field('Colour', swatches(opts.cover.color, COVERS, (color) => set('cover')({ color }))),
        ...coverChoice(opts.cover, (redact) => set('cover')({ redact }))];
    case 'markup':
      return ['Mark up', choices(GROUPS.markup[3]), hint(t === 'marker' ? 'Draw anywhere, including on scans.' : 'Drag across text to mark it.'),
        field('Colour', t === 'marker'
          ? swatches(opts.marker.stroke, ['#ffd43b', '#69db7c', '#74c0fc', '#faa2c1', '#ffa94d'], (stroke) => set('marker')({ stroke }))
          : swatches(opts[t].color, t === 'highlight' ? PASTELS : INKS.slice(0, 6), (color) => set(t)({ color }))),
        t === 'marker' && field(`Thickness ${opts.marker.width}`, range(opts.marker.width, 4, 40, 1, (width) => set('marker')({ width })))];
    case 'draw':
      return ['Draw', hint('Draw freehand. Hold Shift for a straight line.'), ...shapeStyle(opts.pen, set('pen'))];
    case 'shapes':
      return ['Shapes', choices(GROUPS.shapes[3]), hint('Drag on the page. Hold Shift for squares, circles and straight angles.'),
        ...shapeStyle(opts.shape, set('shape'), t === 'rect' || t === 'ellipse')];
    case 'note':
      return ['Comment', hint('Click the page to leave a comment there.')];
  }
  return ['', null];
}

export function drawInspector() {
  const s = selected();
  const [title, ...rest] = s ? selectionPanel(s) : toolPanel();
  const fresh = [h('h2', {}, title), ...rest.flat().filter(Boolean)];
  if (inspector.firstChild?.textContent === title) keepFocus(() => inspector, () => inspector.replaceChildren(...fresh));
  else inspector.replaceChildren(...fresh);
}
// Clicking style buttons must not take the cursor out of the text being edited.
inspector.addEventListener('mousedown', (e) => {
  if (e.target.closest('button') && !inspector.contains(document.activeElement)) e.preventDefault();
});

// ------------------------------------------------------------ images
export function pickFile(accept) {
  return new Promise((done) => {
    const input = h('input', { type: 'file', accept });
    input.addEventListener('change', () => done(input.files[0]));
    input.addEventListener('cancel', () => done(null));
    input.click();
  });
}

/** Convert any image the browser can show to PNG or JPEG and upload it. */
async function prepareImage(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 4000 / Math.max(bmp.width, bmp.height));
    const c = h('canvas', { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => { c.toBlob(r, file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.92); });
    return { asset: await uploadAsset(blob), w: c.width, h: c.height };
  } catch {
    toast('That file could not be read as an image.', true);
    return null;
  }
}

function putImage(im, share) {
  const { page, x, y } = viewCentre();
  const k = Math.min((page.w * share) / im.w, (page.h * share) / im.h);
  setTool('select');
  addObject(page, { type: 'image', rot: 0, asset: im.asset, x: x - (im.w * k) / 2, y: y - (im.h * k) / 2, w: im.w * k, h: im.h * k });
}
export async function addImage(file) {
  const f = file instanceof Blob ? file : await pickFile('image/*');
  const im = f && await prepareImage(f);
  if (im) putImage(im, 0.45);
}
async function placeSignature(s) {
  const im = await prepareImage(await (await fetch(s.url)).blob());
  if (im) putImage(im, 0.28);
}

// ------------------------------------------------------------ side panel
const TABS = { pages: ['Pages', 'pages'], notes: ['Comments', 'note'], files: ['Attachments', 'clip'] };
let tab = 'pages';
let addPdf = () => {};
let dragged = null;
export const onAddPdf = (fn) => { addPdf = fn; };
const thumbs = new Map();
const body = h('div', { class: 'body' });
const tabs = h('nav', {}, Object.entries(TABS).map(([k, [label, ic]]) => h('button', {
  type: 'button', data: { tab: k }, title: label, 'aria-label': label, onclick: () => { tab = k; drawSide(); } }, icon(ic))));
side.append(tabs, body);

function makeThumb(uid) {
  const act = (ic, label, fn) => h('button', { type: 'button', class: 'tiny', title: label, 'aria-label': label,
    onclick: (e) => { e.stopPropagation(); fn(pageBy(uid)); } }, icon(ic));
  const t = { img: h('img', { loading: 'lazy', alt: '', draggable: false }), num: h('span'), paper: h('div', { class: 'paper' }) };
  t.paper.append(t.img);
  t.el = h('div', {
    class: 'thumb', tabIndex: 0, draggable: true,
    onclick: () => scrollToPage(uid),
    onkeydown: (e) => { if (e.key === 'Enter' && e.target === t.el) scrollToPage(uid); },
    ondragstart: (e) => { dragged = uid; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-page', uid); },
    ondragover: (e) => {
      if (!dragged) return;
      e.preventDefault();
      const r = t.el.getBoundingClientRect();
      t.el.dataset.drop = e.clientY < r.top + r.height / 2 ? 'before' : 'after';
    },
    ondragleave: () => { delete t.el.dataset.drop; },
    ondragend: () => { dragged = null; },
    ondrop: (e) => {
      if (!dragged) return;
      e.preventDefault();
      const after = t.el.dataset.drop === 'after' ? 1 : 0;
      delete t.el.dataset.drop;
      const moving = pageBy(dragged);
      dragged = null;
      if (moving.uid === uid) return;
      state.pages = state.pages.filter((q) => q !== moving);
      state.pages.splice(state.pages.findIndex((q) => q.uid === uid) + after, 0, moving);
      commit();
    },
  }, t.paper, h('footer', {}, t.num, act('right', 'Rotate right', (q) => turnPage(q, 1)), act('trash', 'Delete page', deletePage)));
  thumbs.set(uid, t);
  return t;
}

function drawThumb(p, i) {
  const t = thumbs.get(p.uid) || makeThumb(p.uid);
  const k = 116 / Math.max(p.w, p.h * 0.8);
  t.paper.style.width = `${p.w * k}px`;
  t.paper.style.height = `${p.h * k}px`;
  const src = pageImage(p, 0.35);
  if (src && t.src !== src) { t.src = src; t.img.src = src; }
  t.num.textContent = i + 1;
  t.el.classList.toggle('on', p.uid === ui.current);
  const objs = document.querySelector(`.page[data-uid="${p.uid}"] .objs`);
  if (objs && !ui.editing && t.html !== objs.innerHTML) {
    t.html = objs.innerHTML;
    t.paper.querySelector('.objs')?.remove();
    const copy = objs.cloneNode(true);
    copy.inert = true;
    Object.assign(copy.style, { width: `${p.w}px`, height: `${p.h}px` });
    t.paper.append(copy);
  }
  t.paper.querySelector('.objs')?.style.setProperty('transform', `scale(${k})`);
  return t.el;
}

function drawPageList() {
  const live = new Set(state.pages.map((p) => p.uid));
  for (const uid of thumbs.keys()) if (!live.has(uid)) thumbs.delete(uid);
  const list = body.querySelector('.thumbs') || h('div', { class: 'thumbs' });
  const want = state.pages.map(drawThumb);
  want.forEach((el, i) => { if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null); });
  while (list.children.length > want.length) list.lastChild.remove();
  if (list.parentNode !== body) {
    body.replaceChildren(list, h('div', { class: 'foot' },
      button('Blank page', 'plus', () => insertBlank(pageBy(ui.current) || state.pages.at(-1))),
      button('Pages from a PDF', 'plus', () => addPdf())));
  }
}

function drawNotes() {
  const notes = state.pages.flatMap((p, i) => [
    ...p.objects.filter((o) => o.type === 'note').map((o) => ({ p, i, y: o.y, text: o.text, sel: { uid: p.uid, id: o.id } })),
    ...(infoOf(p)?.annots || []).filter((a) => a.text && !p.delAnnots.includes(a.i))
      .map((a) => ({ p, i, y: a.box[1], text: a.text, sel: { uid: p.uid, annot: a.i } })),
  ]);
  const show = (n) => {
    if (!['select', 'note'].includes(ui.tool)) setTool('select');
    ui.sel = n.sel;
    sync();
    scrollToBox(n.p.uid, n.y);
  };
  body.replaceChildren(h('h2', {}, 'Comments'), ...(notes.length
    ? notes.map((n) => h('button', { type: 'button', class: 'note-item', onclick: () => show(n) }, h('small', {}, `Page ${n.i + 1}`), n.text || 'Empty comment'))
    : [hint('No comments yet. Use the Comment tool to add one. Comments already in the PDF appear once their page has been viewed.')]));
}

function drawFiles() {
  const a = state.attachments;
  const item = (name, open, remove) => h('div', { class: 'file' }, open ? h('a', { href: open }, name) : h('span', {}, name),
    h('button', { type: 'button', class: 'tiny', title: 'Remove', 'aria-label': `Remove ${name}`, onclick: remove }, icon('trash')));
  const kept = a.existing.filter((n) => !a.remove.includes(n));
  body.replaceChildren(h('h2', {}, 'Attachments'),
    ...kept.map((n) => item(n, `/api/docs/${a.src}/attachment?name=${encodeURIComponent(n)}`, () => { a.remove.push(n); commit(); })),
    ...a.add.map((f) => item(f.name, null, () => { a.add = a.add.filter((x) => x !== f); commit(); })),
    ...(kept.length || a.add.length ? [] : [hint('Files attached here travel inside the PDF.')]),
    button('Attach a file', 'plus', async () => {
      const f = await pickFile('');
      if (!f) return;
      try { state.attachments.add.push({ id: newId(), name: f.name, asset: await uploadAsset(f) }); commit(); }
      catch (e) { toast(e.message, true); }
    }));
}

function drawSide() {
  tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  ({ pages: drawPageList, notes: drawNotes, files: drawFiles })[tab]();
}

document.addEventListener('currentpage', () => { if (tab === 'pages') drawSide(); });
onChange(() => { drawRail(); drawInspector(); drawSide(); });
