// Create a signature by typing, drawing or uploading. Saved in this browser only.
import { h, toast } from './store.js';

const KEY = 'pagewright.signatures';
const HANDS = ['Segoe Script', 'Ink Free', 'Brush Script MT', 'Lucida Handwriting', 'Bradley Hand ITC', 'Freestyle Script',
  'French Script MT', 'Kunstler Script', 'Vladimir Script', 'Mistral', 'Snell Roundhand', 'Apple Chancery', 'Gabriola', 'Monotype Corsiva'];

export function savedSignatures() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}
function remember(s) {
  try { localStorage.setItem(KEY, JSON.stringify([s, ...savedSignatures()].slice(0, 6))); }
  catch { toast('The signature was placed, but there was no room to save it for next time.', true); }
}
export function forgetSignature(i) {
  localStorage.setItem(KEY, JSON.stringify(savedSignatures().filter((_, n) => n !== i)));
}

const probe = document.createElement('canvas').getContext('2d');
function installed(font) {
  const width = (f) => { probe.font = `40px ${f}`; return probe.measureText('Signature Wm').width; };
  return ['serif', 'monospace'].every((base) => width(`"${font}", ${base}`) !== width(base));
}

/** Crop a canvas to its ink; optionally treat near-white as transparent. */
function trimmed(c, dropWhite) {
  const g = c.getContext('2d');
  const d = g.getImageData(0, 0, c.width, c.height);
  const px = d.data;
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let i = 0; i < px.length; i += 4) {
    if (dropWhite) {
      const light = Math.min(px[i], px[i + 1], px[i + 2]);
      if (light > 150) px[i + 3] = Math.min(px[i + 3], Math.max(0, ((235 - light) / 85) * 255));
    }
    if (px[i + 3] > 12) {
      const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return null;
  g.putImageData(d, 0, 0);
  const pad = 4, w = x1 - x0 + 1 + pad * 2, hh = y1 - y0 + 1 + pad * 2;
  const out = h('canvas', { width: w, height: hh });
  out.getContext('2d').drawImage(c, pad - x0, pad - y0);
  return out.toDataURL('image/png');
}

export function openSigner(use) {
  const fonts = HANDS.filter(installed);
  if (!fonts.length) fonts.push('cursive');
  let mode = 'type', font = fonts[0], ink = '#14213d', photo = null, strokes = [];
  const pane = h('div', { class: 'pane' });
  const head = h('nav');
  const name = h('input', { type: 'text', placeholder: 'Type your name', 'aria-label': 'Your name', oninput: () => draw() });
  const pad = h('canvas', { width: 1200, height: 420, class: 'pad' });
  const wipe = h('input', { type: 'checkbox', checked: true });

  function paint() {
    const g = pad.getContext('2d');
    g.clearRect(0, 0, pad.width, pad.height);
    Object.assign(g, { strokeStyle: ink, lineCap: 'round', lineJoin: 'round', lineWidth: 7 });
    for (const s of strokes) {
      g.beginPath();
      g.moveTo(...s[0]);
      if (s.length === 1) g.lineTo(s[0][0] + 0.1, s[0][1]);
      for (let i = 1; i < s.length; i++) {
        const [a, b] = [s[i - 1], s[i]];
        g.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      }
      g.stroke();
    }
  }
  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId);
    const at = (ev) => {
      const r = pad.getBoundingClientRect();
      return [((ev.clientX - r.left) * pad.width) / r.width, ((ev.clientY - r.top) * pad.height) / r.height];
    };
    const s = [at(e)];
    strokes.push(s);
    paint();
    pad.onpointermove = (ev) => { (ev.getCoalescedEvents?.() || [ev]).forEach((c) => s.push(at(c))); paint(); };
    pad.onpointerup = pad.onpointercancel = () => { pad.onpointermove = null; };
  });

  const tabButton = (m, label) => h('button', { type: 'button', class: m === mode ? 'on' : '', onclick: () => { mode = m; draw(); } }, label);
  function draw() {
    head.replaceChildren(tabButton('type', 'Type'), tabButton('draw', 'Draw'), tabButton('upload', 'Upload'));
    const colours = h('div', { class: 'swatches' }, ['#14213d', '#1c3d8f', '#111111', '#a61e4d'].map((c) => h('button', {
      type: 'button', class: c === ink ? 'on' : '', style: { background: c }, 'aria-label': `Colour ${c}`, onclick: () => { ink = c; draw(); } })));
    if (mode === 'type') {
      const styles = h('div', { class: 'hands' }, fonts.map((f) => h('button', { type: 'button', class: f === font ? 'on' : '', title: f,
        style: { fontFamily: `"${f}"`, color: ink }, onclick: () => { font = f; draw(); } }, name.value || 'Your name')));
      if (name.parentNode === pane) {
        pane.querySelector('.hands').replaceWith(styles);
        pane.querySelector('.swatches').replaceWith(colours);
      } else { pane.replaceChildren(name, styles, colours); name.focus(); }
    } else if (mode === 'draw') {
      paint();
      pane.replaceChildren(pad, colours, h('button', { type: 'button', class: 'btn', onclick: () => { strokes = []; paint(); } }, 'Clear'));
    } else {
      const pick = async (e) => {
        try { photo = await createImageBitmap(e.target.files[0]); draw(); } catch { toast('That file could not be read as an image.', true); }
      };
      pane.replaceChildren(h('input', { type: 'file', accept: 'image/*', 'aria-label': 'Signature image', onchange: pick }),
        h('label', { class: 'check' }, wipe, 'Remove the white background'),
        photo ? h('p', { class: 'hint' }, `Image ready (${photo.width} × ${photo.height}).`) : '');
    }
  }

  function make() {
    if (mode === 'type') {
      const text = name.value.trim();
      if (!text) return null;
      const c = h('canvas', { width: 200 + text.length * 130, height: 460 });
      const g = c.getContext('2d');
      Object.assign(g, { font: `160px "${font}"`, fillStyle: ink, textBaseline: 'middle' });
      g.fillText(text, 90, 230);
      return trimmed(c);
    }
    if (mode === 'draw') { paint(); return strokes.length ? trimmed(pad) : null; }
    if (!photo) return null;
    const k = Math.min(1, 1200 / photo.width);
    const c = h('canvas', { width: Math.round(photo.width * k), height: Math.round(photo.height * k) });
    c.getContext('2d').drawImage(photo, 0, 0, c.width, c.height);
    return trimmed(c, wipe.checked);
  }

  function finish() {
    const url = make();
    if (!url) { toast('Add a signature first.', true); return; }
    remember({ url });
    dlg.close();
    use({ url });
  }
  const dlg = h('dialog', { class: 'signer', 'aria-label': 'New signature', onclose: () => dlg.remove() },
    h('h2', {}, 'New signature'), head, pane, h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'),
      h('button', { type: 'button', class: 'btn primary', onclick: finish }, 'Save and place')));
  document.body.append(dlg);
  draw();
  dlg.showModal();
  name.focus();
}
