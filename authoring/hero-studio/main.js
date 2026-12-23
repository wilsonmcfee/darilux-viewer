// Hero Studio: step 1 finds what a view turns around, step 2 decides how it is photographed.
//
// TWO KINDS OF CHANGE, kept apart on purpose:
//   the line, the arc and the look save themselves as they are made;
//   the camera does not. Turning about the line is how you check it, so moving the camera is a try-out
//   until "Keep this view". The five rooms' views are approved, and looking must not disturb them.

import { Stage, mmOf } from './stage.js';
import { Scan } from './scan.js';
import { apertureTan } from './lens.js';
import { PRESETS, lookFrom, roomsFrom, seedPoints, mergePoints, binOf, tourBlock, orbitDefault, arriveDefault, r3 } from './points.js';
import { geometry } from './tour-block.js';
import { loadBounds } from '/viewer/js/room-bounds.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids.filter((k) => k !== null && k !== undefined));
    return n;
};
const DEG = Math.PI / 180;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// removed: ids of points that were taken out, so a live one does not come back by itself on the next visit
// bin:     those points whole, with their old place in the list, so any of them can be put back later
const S = { rooms: [], room: null, scan: null, points: [], i: 0, step: 'pivot', rev: 0, removed: [], bin: [], tries: new Map(), source: null };
const line = { pivot: true, look: false };       // is the red line drawn, on each step
let stage = null, seeds = [], loadToken = 0;
const point = () => S.points[S.i];

// ---- small things ----------------------------------------------------------------------------------------

let toastTimer = 0;
function toast(text, action = null) {
    const off = () => $('toast').classList.remove('is-on', 'has-action');
    $('toast').replaceChildren(text, ...(action ? [el('button', { type: 'button', textContent: action.label, onclick: () => { off(); action.run(); } })] : []));
    $('toast').classList.add('is-on');
    $('toast').classList.toggle('has-action', !!action);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(off, action ? 8000 : 3200);
}
const metres = (units, dp = 2) => `${S.room.metric ? '' : 'about '}${(units / S.room.unitsPerMetre).toFixed(dp)} m`;

// ---- saving, and taking it back --------------------------------------------------------------------------

const past = [], future = [];
let before = null, saveTimer = 0, lastPush = 0;
const snapshot = () => JSON.stringify({ points: S.points, removed: S.removed, bin: S.bin });

function changed() {
    const now = performance.now();
    if (before !== null && now - lastPush > 500) { past.push(before); if (past.length > 200) past.shift(); }
    lastPush = now;
    future.length = 0;
    before = snapshot();
    scheduleSave();
    refresh();
}

function travel(from, to) {
    if (!from.length) return toast(from === past ? 'Nothing left to undo' : 'Nothing to redo');
    to.push(snapshot());
    const back = JSON.parse(from.pop());
    before = JSON.stringify(back);
    // a point this brings back is the one to look at, with any view that was being tried on it
    const id = point()?.id, came = back.points.findIndex((p) => !S.points.some((q) => q.id === p.id)), kept = back.points.findIndex((p) => p.id === id);
    S.points = back.points;
    S.removed = back.removed;
    S.bin = back.bin;
    S.i = came >= 0 ? came : kept >= 0 ? kept : Math.min(S.i, S.points.length - 1);
    if (came < 0) S.tries.delete(point().id);
    lastPush = 0;
    scheduleSave();
    renderPoints();
    show({ glide: 0.35 });
}

function saveText(text, bad = false) {
    $('saved').textContent = text;
    $('saved').title = text;
    $('saved').classList.toggle('is-bad', bad);
}

function scheduleSave() {
    saveText('Saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
}

let saving = Promise.resolve();
function save() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    const room = S.room, body = {
        room: room.key, unitsPerMetre: room.unitsPerMetre, scanCommit: S.source.live, scan: room.src, rev: S.rev, removed: S.removed, bin: S.bin,
        points: S.points.map((p) => ({ ...p, livePose: seeds.find((s) => s.id === p.id)?.pose, derived: geometry(p) }))
    };
    saving = saving.then(async () => {
        if (S.room === room) body.rev = S.rev;
        try {
            const res = await fetch(`api/points/${room.key}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const out = await res.json();
            if (res.status === 409) {
                keepDraft(room, body);
                return saveText('Changed in another window. Reload to see it; your version is kept in this browser.', true);
            }
            if (!res.ok) throw new Error(out.error);
            if (S.room === room) { S.rev = out.rev; saveText(`Saved to points/${room.key}.json`); }
        } catch {
            keepDraft(room, body);
            saveText('The local server is not answering. Changes are kept in this browser.', true);
        }
    });
}
const draftKey = (room) => `hero-studio:${room.key}`;
function keepDraft(room, body) {
    try { localStorage.setItem(draftKey(room), JSON.stringify(body)); } catch { /* the page still holds it */ }
}
// what a refused save, a stopped server or a closed tab left behind, if it differs from what is on disk
function draftOf(room, saved) {
    try {
        const d = JSON.parse(localStorage.getItem(draftKey(room)));
        const plain = (q) => JSON.stringify(q?.points?.map(({ livePose, derived, ...p }) => p) ?? null);
        if (d?.points?.length && plain(d) !== plain(saved)) return d;
        localStorage.removeItem(draftKey(room));
    } catch { /* unreadable is the same as none */ }
    return null;
}
function restoreDraft() {
    const d = draftOf(S.room, null);
    $('restore').hidden = true;
    if (!d) return;
    const id = point()?.id;
    S.points = mergePoints(d, structuredClone(seeds)).points;
    S.removed = d.removed ?? [];
    S.bin = d.bin ?? [];
    S.i = Math.max(0, S.points.findIndex((p) => p.id === id));
    S.tries.clear();
    lastPush = 0;
    changed();
    localStorage.removeItem(draftKey(S.room));
    renderPoints(); show({ glide: 0.35 });
    toast('Restored. Ctrl + Z goes back to the version on disk.');
}

// ---- rooms -----------------------------------------------------------------------------------------------

function cover(title, note = '') {
    // nothing on the page means anything until a room is open
    for (const n of document.querySelectorAll('.panel, .bar, #add, #copy')) n.inert = title !== null;
    $('cover').classList.toggle('is-off', title === null);
    if (title !== null) { $('cover-title').textContent = title; $('cover-note').textContent = note; }
}

async function openRoom(room) {
    const token = ++loadToken;
    if (saveTimer && S.room) { clearTimeout(saveTimer); if ($('saved').textContent === 'Saving') save(); }
    // every room opens on its line, whatever step the last one was left on
    stage.stopPreview();
    setStep('pivot');
    showLine(true);
    $('bin').hidden = true;
    $('toast').classList.remove('is-on', 'has-action');         // its Undo belongs to the room it was said in
    S.room = room; S.bin = []; S.points = []; S.tries.clear(); S.scan = null; stage.room = null;
    past.length = future.length = 0; before = null;
    history.replaceState(null, '', `#${room.id}`);
    renderRooms();
    $('room-name').textContent = room.name;
    $('points').replaceChildren();
    cover(`Opening ${room.name}`);
    const bar = $('cover-fill');
    bar.style.width = '6%';
    try {
        const src = `git/${S.source.live}/${room.src}`;
        const [fresh, scan, saved, edges] = await Promise.all([
            stage.load({ ...room, src }, (f) => { if (token === loadToken) bar.style.width = `${6 + f * 40}%`; }),
            Scan.load(src, room).then((s) => { if (token === loadToken) bar.style.width = '80%'; return s; }),
            fetch(`api/points/${room.key}`).then((r) => r.json()),
            loadBounds(room, '/viewer/bounds/')
        ]);
        if (token !== loadToken || !fresh) return;
        S.scan = scan;
        stage.room = edges;
        room.unitsPerMetre = stage.upm = scan.unitsPerMetre;
        room.metric ||= scan.unitsPerMetre === 1;
        $('add').hidden = room.booth;
        seeds = seedPoints(room, scan);
        const { points, changed: moved } = mergePoints(saved, structuredClone(seeds));
        S.points = points; S.removed = saved?.removed ?? []; S.bin = binOf(saved, seeds); S.rev = saved?.rev ?? 0;
        before = snapshot();
        stage.span = [scan.floor, scan.ceiling];
        planBase = scan.plan(900);
        bar.style.width = '100%';
        S.i = 0;
        renderPoints();
        show();
        cover(null);
        saveText(saved ? `Saved to points/${room.key}.json` : 'Nothing authored here yet');
        $('restore').hidden = !draftOf(room, saved);
        if (moved.length) toast(`The live view has changed since you authored: ${moved.join(', ')}`);
    } catch (err) {
        if (token !== loadToken) return;
        console.error(err);
        cover(`${room.name} did not open`, String(err.message ?? err));
    }
}

function renderRooms() {
    $('rooms').replaceChildren(...S.rooms.map((r) => {
        const b = el('button', { type: 'button', textContent: r.name, onclick: () => r !== S.room && openRoom(r) });
        b.setAttribute('aria-current', String(r === S.room));
        return b;
    }));
}

// ---- the points ------------------------------------------------------------------------------------------

function pointRow(p, i) {
    const look = PRESETS.find((q) => q.id === p.look.preset)?.name ?? 'Own look';
    const b = el('button', { type: 'button', className: `pt${p.pivot.set ? ' is-set' : ''}` },
        el('span', { className: 'mark', title: p.pivot.set ? 'Pivot set' : 'Pivot is only a suggestion' }),
        el('span', {}, el('span', { className: 'name', textContent: p.label }),
            el('span', { className: 'sub', textContent: S.tries.has(p.id) && i !== S.i ? 'View not kept' : `${p.pivot.set ? 'Pivot set' : 'Suggested pivot'}${p.look.preset === 'scan' ? '' : `, ${look}`}` })));
    b.onclick = () => select(i);
    b.ondblclick = () => rename(i);
    b.title = 'Double-click to rename';
    // a room keeps at least one point, so the last one has no way out
    const x = S.points.length < 2 ? null : el('button', { type: 'button', className: 'rm', textContent: '\u00d7', title: 'Remove this point (Delete)', onclick: () => removePoint(p.id) });
    x?.setAttribute('aria-label', `Remove ${p.label}`);
    return el('li', { className: `${i === S.i ? 'is-on' : ''}${x ? ' can-rm' : ''}` }, b, x);
}

function renderPoints() {
    $('points').replaceChildren(...S.points.map(pointRow));
    $('points').children[S.i]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('bin').hidden = !S.bin.length;
    $('bin-title').textContent = `Removed (${S.bin.length})`;
    $('bin-list').replaceChildren(...S.bin.map((p) => {
        const b = el('button', { type: 'button', className: 'btn quiet', textContent: 'Put back', onclick: () => putBack(p.id) });
        b.setAttribute('aria-label', `Put back ${p.label}`);
        return el('li', {}, el('span', { textContent: p.label, title: p.label }), b);
    }));
}

// ---- taking a point out, and putting it back ---------------------------------------------------------------
// Nothing is thrown away: the point goes to the bin in the same file, with its pivot, swing and look. Its
// `place` counts every point the room has, removed ones too, so they can come back in any order.

function wholeOrder() {
    const ids = S.points.map((p) => p.id);
    for (const p of [...S.bin].sort((a, b) => a.place - b.place)) ids.splice(p.place ?? ids.length, 0, p.id);
    return ids;
}

function removePoint(id) {
    const i = S.points.findIndex((p) => p.id === id);
    if (i < 0) return;
    if (S.points.length < 2) return toast('A room keeps at least one point');
    stage.stopPreview();
    remember();
    const p = S.points[i], here = i === S.i, place = wholeOrder().indexOf(id);
    S.points.splice(i, 1);
    S.bin = [...S.bin, { ...structuredClone(p), place }];
    S.removed = [...new Set([...S.removed, id])];
    if (i < S.i || S.i >= S.points.length) S.i--;
    lastPush = 0;                       // its own step in Ctrl + Z, whatever was being dragged just before
    changed();
    lastPush = 0;
    renderPoints();
    if (here) show({ glide: 0.8 });
    toast(`${p.label} removed`, { label: 'Undo', run: () => putBack(id) });
}

function putBack(id) {
    const { place, ...p } = S.bin.find((q) => q.id === id) ?? {};
    if (!p.id || S.points.some((q) => q.id === id)) return;
    stage.stopPreview();
    remember();
    const order = wholeOrder(), at = order.indexOf(id);
    S.bin = S.bin.filter((q) => q.id !== id);
    S.removed = S.removed.filter((q) => q !== id);
    S.i = S.points.filter((q) => order.indexOf(q.id) < at).length;
    S.points.splice(S.i, 0, p);
    lastPush = 0;
    changed();
    lastPush = 0;
    renderPoints();
    show({ glide: 0.8 });
}

function rename(i) {
    const p = S.points[i], input = el('input', { value: p.label, maxLength: 60 }), row = $('points').children[i];
    input.setAttribute('aria-label', 'Name of this point');
    let done = false;
    const finish = (keep) => {
        if (done) return;
        done = true;
        const v = input.value.trim();
        if (keep && v && v !== p.label) { p.label = v; changed(); }
        // only its own row: the click that ended the naming may be on its way to another one
        if (row.isConnected) row.replaceWith(pointRow(p, S.points.indexOf(p)));
    };
    input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
    input.onblur = () => finish(true);
    row.replaceChildren(input);
    input.select();
}

function select(i) {
    if (i === S.i || !S.points[i]) return;
    stage.stopPreview();
    remember();
    S.i = i;
    renderPoints();
    show({ glide: 0.8 });
}

// a view that was tried and not kept is still there when you come back to the point
function remember() {
    const p = point();
    if (!p || stage._glide) return;         // still on the way: where it was going is already known
    if (isMoved()) S.tries.set(p.id, stage.pose);
    else S.tries.delete(p.id);
}

function show({ glide = 0 } = {}) {
    const p = point();
    stage.easeLook(p.look, glide);
    stage.setPose(S.tries.get(p.id) ?? p.pose, p.pivot.at, { glide });
    refresh();
}

function isMoved() {
    const p = point();
    if (!p) return false;
    if (stage._glide) return S.tries.has(p.id);
    const a = stage.pose, b = p.pose, u = S.room.unitsPerMetre;
    const dir = (q) => { const d = q.target.map((v, k) => v - q.position[k]), n = Math.hypot(...d); return d.map((v) => v / n); };
    const x = dir(a), y = dir(b);
    return a.position.some((v, k) => Math.abs(v - b.position[k]) > 0.004 * u) || x.some((v, k) => Math.abs(v - y[k]) > 0.0035) || Math.abs(a.fov - b.fov) > 0.05;
}

function keepView() {
    if (!isMoved()) return;
    const p = point(), v = stage.pose;
    p.pose = { position: v.position.map(r3), target: v.target.map(r3), fov: r3(v.fov) };
    S.tries.delete(p.id);
    stage.setPose(p.pose, p.pivot.at);
    changed();
    toast('View kept');
}

function goBack() {
    S.tries.delete(point().id);
    stage.setPose(point().pose, point().pivot.at, { glide: 0.6 });
    refresh();
}

// ---- controls --------------------------------------------------------------------------------------------

const live = [];                 // everything on the panel that follows the point
function slider({ label, min, max, step = 0.01, unit = '', zero = min, get, set, title, scale = 1, curve = null }) {
    const id = `c${live.length}`, toRange = curve ? curve.to : (v) => v, fromRange = curve ? curve.from : (v) => v;
    const range = el('input', { type: 'range', id, min: toRange(min), max: toRange(max), step: curve ? 'any' : step });
    const num = el('input', { type: 'number', step });
    num.setAttribute('aria-label', label);
    const row = el('div', { className: 'row', title: title ?? '' }, el('label', { htmlFor: id, textContent: label }), range, num);
    const paint = () => {
        const v = clamp(get() ?? 0, min, max), span = toRange(max) - toRange(min), at = ((toRange(v) - toRange(min)) / span) * 100, z = ((toRange(clamp(zero, min, max)) - toRange(min)) / span) * 100;
        range.style.setProperty('--a', `${Math.min(at, z)}%`);
        range.style.setProperty('--b', `${Math.max(at, z)}%`);
        if (document.activeElement !== range || !range.matches(':active')) range.value = toRange(v);
        if (document.activeElement !== num) num.value = Number(((get() ?? 0) * scale).toFixed(step * scale >= 1 ? 0 : step * scale >= 0.1 ? 1 : 2));
    };
    range.oninput = () => { const v = fromRange(Number(range.value)); set(curve ? Math.round(v / step) * step : v); paint(); };
    num.oninput = () => { const v = Number(num.value) / scale; if (num.value !== '' && Number.isFinite(v)) { set(clamp(v, min, max)); paint(); } };
    num.onblur = paint;
    if (unit) num.title = unit;
    row.querySelector('label').ondblclick = () => { set(zero); paint(); };
    live.push(paint);
    return row;
}
const LOG = { to: Math.log2, from: (v) => 2 ** v };

const group = (title, ...kids) => el('div', { className: 'group' }, title ? el('h3', { textContent: title }) : null, ...kids);
function fold(title, open, sw, ...kids) {
    const d = el('details', { className: 'group', open });
    const s = el('summary', {}, title);
    if (sw) {
        const box = el('input', { type: 'checkbox' });
        box.onchange = () => { sw.set(box.checked); if (box.checked) d.open = true; };
        const lab = el('label', { className: 'check sw' }, box, ' On');
        lab.onclick = (e) => e.stopPropagation();
        s.append(lab);
        live.push(() => { box.checked = !!sw.get(); d.classList.toggle('is-off-group', !sw.get()); });
    }
    d.append(s, el('div', {}, ...kids));
    return d;
}
function choice(label, options, get, set) {
    const sel = el('select', {}, ...options.map(([v, t]) => el('option', { value: v, textContent: t })));
    sel.setAttribute('aria-label', label);
    sel.onchange = () => set(sel.value);
    live.push(() => { sel.value = String(get()); });
    return el('div', { className: 'row wide' }, el('label', { textContent: label }), sel);
}

// ---- step 1: the pivot -----------------------------------------------------------------------------------

let planBase = null, planHeld = null, planDrag = null;
const plan = el('canvas', { width: 608, height: 480 });
const zoomIn = el('button', { type: 'button', textContent: '+', title: 'Closer (or use the wheel)' }), zoomOut = el('button', { type: 'button', textContent: '\u2212', title: 'Further' });
zoomIn.setAttribute('aria-label', 'Zoom the plan in'); zoomOut.setAttribute('aria-label', 'Zoom the plan out');
const readDist = el('strong'), readTo = el('span', { textContent: 'from the camera to the line' }), readDepth = el('span', { className: 'depth' });
const arcNote = el('p', { className: 'arc-note hint' });
const viewMove = (fn) => (v) => { stage._glide = null; fn(v); };

function buildPivot() {
    const xyz = ['x', 'z', 'y'].map((ax) => {
        const k = 'xyz'.indexOf(ax), input = el('input', { type: 'number', step: 0.01 });
        input.oninput = () => {
            const v = Number(input.value);
            if (input.value === '' || !Number.isFinite(v)) return;
            const p = [...point().pivot.at];
            p[k] = v;
            moveLine(p, true);
        };
        live.push(() => { if (document.activeElement !== input) input.value = r3(stage.s.pivot[k]); });
        return el('label', {}, { x: 'X', z: 'Z', y: 'Bead height (Y)' }[ax], input);
    });
    const reset = el('button', { type: 'button', className: 'btn quiet', textContent: 'Use the suggestion' });
    reset.onclick = () => {
        const s = seeds.find((q) => q.id === point().id);
        if (!s) return toast('This point is new, so there is no suggestion');
        moveLine([...s.pivot.at], true);
        point().pivot.set = false;
        renderPoints();
    };
    const accept = el('button', { type: 'button', className: 'btn', textContent: 'The line is right' });
    accept.onclick = () => { point().pivot.set = true; changed(); renderPoints(); };
    live.push(() => { accept.hidden = point().pivot.set; });
    const liveView = el('button', { type: 'button', className: 'btn quiet', textContent: 'Back to the live view' });
    liveView.onclick = () => {
        const s = seeds.find((q) => q.id === point().id);
        stage.setPose(s.pose, point().pivot.at, { glide: 0.6 });
        toast('This is the view on the live site. Keep it to make it the saved one again.');
    };
    live.push(() => { liveView.hidden = !seeds.some((q) => q.id === point().id); });
    const cut = el('input', { type: 'checkbox' });
    cut.onchange = () => { stage.cutaway = cut.checked; stage.touch(); };
    live.push(() => { cut.checked = stage.cutaway; });
    const fit = el('button', { type: 'button', className: 'btn quiet', textContent: 'Fit the swing to the room' });
    fit.onclick = fitArc;
    const o = () => point().orbit;

    $('pane-pivot').append(
        el('div', { className: 'plan' }, plan, el('div', { className: 'plan-zoom' }, zoomOut, zoomIn)),
        el('div', { className: 'reading', role: 'status' }, readDist, readTo, readDepth),
        el('div', { className: 'btns', style: 'margin-top:10px' }, accept, reset),
        group('The line',
            el('p', { className: 'hint', textContent: 'Double-click anything in the room to stand the line there. Drag the line to slide it: across, or up and down the screen to push it in and out of the scan.' }),
            el('div', { className: 'xz' }, ...xyz),
            el('label', { className: 'check' }, cut, ' Cut away what is in front of it')),
        group('The camera',
            slider({ label: 'Distance', min: 0.15, max: 10, step: 0.01, unit: 'metres', curve: LOG, get: () => stage.s.radius / S.room.unitsPerMetre, set: viewMove((v) => stage.dolly(v * S.room.unitsPerMetre)) }),
            slider({ label: 'Looking down', min: -40, max: 75, step: 0.5, zero: 0, unit: 'degrees', get: () => -stage.s.pitch, set: viewMove((v) => stage.orbit(0, -v - stage.s.pitch)) }),
            slider({ label: 'Place across', min: -0.9, max: 0.9, step: 0.01, zero: 0, title: 'Where the line stands in the frame. -0.33 centres it in the part the tour list leaves clear.', get: () => stage.framing.x, set: viewMove((v) => stage.setFraming(v, stage.framing.y)) }),
            slider({ label: 'Place up', min: -0.9, max: 0.9, step: 0.01, zero: 0, get: () => stage.framing.y, set: viewMove((v) => stage.setFraming(stage.framing.x, v)) }),
            el('div', { className: 'btns' }, liveView)),
        group('The swing',
            el('p', { className: 'hint', textContent: 'How far the view drifts round the line once the visitor arrives, and as far as they can turn it.' }),
            slider({ label: 'To the left', min: -45, max: 0, step: 1, zero: 0, unit: 'degrees', get: () => o().arc[0], set: (v) => { o().arc[0] = v; changed(); } }),
            slider({ label: 'To the right', min: 0, max: 45, step: 1, zero: 0, unit: 'degrees', get: () => o().arc[1], set: (v) => { o().arc[1] = v; changed(); } }),
            slider({ label: 'Speed', min: 0, max: 12, step: 0.1, zero: 0, unit: 'degrees a second', get: () => o().speed, set: (v) => { o().speed = v; changed(); } }),
            choice('Movement', [['sway', 'Drifts back and forth'], ['spin', 'Keeps turning'], ['none', 'Holds still']], () => o().mode, (v) => { o().mode = v; changed(); }),
            arcNote, el('div', { className: 'btns' }, fit)),
        group('Keys', el('dl', { className: 'keys' }, ...[
            ['Drag', 'Turn about the line'], ['Shift + drag', 'Slide the picture'], ['Wheel', 'Nearer, further'], ['Arrows', 'Move the line 1 cm (Shift: 10 cm)'],
            ['W A S D, Q E', 'Walk, sink, rise'], ['Enter / Esc', 'Keep the view / go back'], ['Ctrl + Z', 'Undo'], ['1 to 9', 'Go to a point'], ['Delete', 'Remove the point'], ['L', 'Show or hide the line']
        ].flatMap(([a, b]) => [el('dt', { textContent: a }), el('dd', { textContent: b })])))
    );

    const where = (e) => { const r = plan.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * plan.width, ((e.clientY - r.top) / r.height) * plan.height]; };
    plan.onpointerdown = (e) => {
        if (!planMap) return;
        const [x, y] = where(e), c = planMap.to(stage.eye.position), p = planMap.to(stage.s.pivot);
        const dc = Math.hypot(x - c[0], y - c[1]), dp = Math.hypot(x - p[0], y - p[1]);
        planDrag = dc < 24 && dc < dp ? 'eye' : 'line';
        planHeld = [(stage.eye.position[0] + stage.s.pivot[0]) / 2, (stage.eye.position[2] + stage.s.pivot[2]) / 2];
        plan.setPointerCapture(e.pointerId);
        plan.onpointermove(e);
    };
    plan.onpointermove = (e) => {
        if (!planDrag) return;
        const [x, z] = planMap.from(where(e));
        if (planDrag === 'eye') stage.moveEye([x, stage.eye.position[1], z]);
        else moveLine([x, stage.s.pivot[1], z], false);
    };
    plan.onpointerup = plan.onpointercancel = () => {
        const was = planDrag;
        planDrag = null;
        if (was === 'line') moveLine([...stage.s.pivot], true);
        else if (was) later();
    };
    const zoom = (f) => { planZoom = clamp(planZoom * f, 1, 8); if (planZoom < 1.05) planZoom = 1; drawPlan(); };
    plan.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(-clamp(e.deltaY * (e.deltaMode ? 16 : 1), -160, 160) * 0.003)); }, { passive: false });
    zoomIn.onclick = () => zoom(1.8);
    zoomOut.onclick = () => zoom(1 / 1.8);
}

function moveLine(p, done) {
    stage.setPivot(p);
    const q = point();
    q.pivot.at = p.map(r3);
    if (!q.pivot.set) { q.pivot.set = true; renderPoints(); }
    if (done) changed();
    else later();
}

function pick(ray, [px, py]) {
    const hit = S.scan.cast(ray.origin, ray.dir), d = hit?.surface ?? hit?.near;
    if (!d) return toast('Nothing solid there to stand the line on');
    Object.assign($('ping').style, { left: `${px}px`, top: `${py}px` });
    $('ping').classList.remove('is-on');
    void $('ping').offsetWidth;
    $('ping').classList.add('is-on');
    if (S.step === 'look') {
        // on the second step the line stays where it is and only the focus goes there
        const u = S.room.unitsPerMetre, L = point().look.lens;
        L.on = true;
        L.focusShift = r3((d * ray.axis - stage.focusDepth) / u);
        lookTouched();
        return toast(`Focus moved to ${metres(d * ray.axis)}`);
    }
    moveLine(ray.origin.map((v, k) => v + ray.dir[k] * d), true);
}

// what a visitor gets of this point's swing, from the view on screen; null while the room has no measured edges
const allowed = (orbit = point().orbit) => stage.limits(orbit);

// what is in the way as the camera swings, judged from the scan alone: [offset, clear] every two degrees
function swing(from, to) {
    const s = stage.s, out = [];
    for (let a = from; a <= to + 0.01; a += 2) {
        const at = Stage.place({ ...s, yaw: s.yaw + a }).position;
        out.push([a, S.scan.inside(at) && S.scan.clearance(at) < 0.35]);
    }
    return out;
}

function fitArc() {
    const room = allowed({ ...point().orbit, mode: 'sway', arc: [-24, 24] });
    if (room) {
        // whole degrees, rounded towards the view
        point().orbit.arc = [Math.ceil(room.arc[0]) || 0, Math.floor(room.arc[1]) || 0];
        changed();
        return toast(`Swing set to ${-point().orbit.arc[0] || 0}° left and ${point().orbit.arc[1]}° right`);
    }
    const all = swing(-24, 24), mid = all.findIndex(([a]) => a === 0);
    if (!all[mid][1]) return toast('The camera is touching something where it stands. Move it first.');
    let lo = mid, hi = mid;
    while (lo > 0 && all[lo - 1][1]) lo--;
    while (hi < all.length - 1 && all[hi + 1][1]) hi++;
    // one step in from whatever it met
    point().orbit.arc = [lo > 0 ? Math.min(0, all[lo][0] + 2) : all[lo][0], hi < all.length - 1 ? Math.max(0, all[hi][0] - 2) : all[hi][0]];
    changed();
    toast(`Swing set to ${-point().orbit.arc[0]}° left and ${point().orbit.arc[1]}° right`);
}

// ---- the plan --------------------------------------------------------------------------------------------

let planMap = null, planZoom = 1;
function drawPlan() {
    if (!planBase || !point()) return;
    const W = 608, H = Math.round(clamp((W * planBase.canvas.height) / planBase.canvas.width, 320, 640));
    if (plan.height !== H) plan.height = H;
    const c = plan.getContext('2d'), k = planZoom * Math.min(W / planBase.canvas.width, H / planBase.canvas.height), sc = planBase.scale * k;
    // zoomed in, it stays on the camera and the line; `held` keeps it still while one of them is dragged
    const at = stage.eye.position, mid = planHeld ??= [(at[0] + stage.s.pivot[0]) / 2, (at[2] + stage.s.pivot[2]) / 2];
    const place = (size, full, m) => (full * k <= size ? (size - full * k) / 2 : clamp(size / 2 - m * sc, size - full * k, 0));
    const ox = place(W, planBase.canvas.width, mid[0] - planBase.x0), oy = place(H, planBase.canvas.height, mid[1] - planBase.z0);
    if (!planDrag) planHeld = null;
    planMap = { to: (p) => [ox + (p[0] - planBase.x0) * sc, oy + (p[2] - planBase.z0) * sc], from: ([x, y]) => [(x - ox) / sc + planBase.x0, (y - oy) / sc + planBase.z0] };
    c.fillStyle = '#121211';
    c.fillRect(0, 0, W, H);
    c.globalAlpha = 0.72;
    c.imageSmoothingEnabled = planZoom < 3;
    c.drawImage(planBase.canvas, ox, oy, planBase.canvas.width * k, planBase.canvas.height * k);
    c.globalAlpha = 1;

    const eye = stage.eye, e = planMap.to(eye.position), p = planMap.to(stage.s.pivot), flat = Math.cos(stage.s.pitch * DEG) * stage.s.radius * sc;
    const ang = (yaw) => Math.atan2(-Math.cos(yaw * DEG), -Math.sin(yaw * DEG));
    const f = ang(eye.yaw), half = (stage.fov * DEG) / 2;
    const wedge = (r0, r1, style) => { c.beginPath(); c.arc(e[0], e[1], r1, f - half, f + half); c.arc(e[0], e[1], r0, f + half, f - half, true); c.closePath(); c.fillStyle = style; c.fill(); };
    wedge(0, 900, 'rgba(233,229,221,.13)');
    const z = S.step === 'look' && point().look.lens.on ? sharpZone() : null;
    if (z) {
        // depth is measured along the axis, so the sharp zone is a slab across the view and not a ring
        c.save();
        c.beginPath(); c.moveTo(...e); c.arc(e[0], e[1], 900, f - half, f + half); c.closePath(); c.clip();
        c.translate(...e); c.rotate(f);
        c.fillStyle = 'rgba(233,229,221,.3)';
        c.fillRect(z[0] * sc, -900, (Math.min(z[1], 90) - z[0]) * sc, 1800);
        c.restore();
    }
    // the swing: where the camera travels, and where it would meet something
    const arc = point().orbit.arc, room = allowed(), from = Math.min(arc[0], 0), to = Math.max(arc[1], 0), steps = [];
    if (room) for (let a = from; a <= to + 0.01; a += 1) steps.push([a, a >= room.arc[0] - 0.01 && a <= room.arc[1] + 0.01]);
    else if (S.scan) steps.push(...swing(from, to));
    c.lineWidth = 4;
    for (const [a, ok] of steps) {
        const yw = (stage.s.yaw + a) * DEG, q = Math.atan2(Math.cos(yw), Math.sin(yw));
        c.beginPath(); c.arc(p[0], p[1], flat, q - 0.018, q + 0.018);
        c.strokeStyle = ok ? 'rgba(233,229,221,.85)' : '#e0a84e';
        c.stroke();
    }
    const bad = steps.filter(([, ok]) => !ok).map(([a]) => a), spin = point().orbit.mode === 'spin';
    arcNote.className = `arc-note hint ${bad.length || (room && !room.round) ? 'is-bad' : 'is-good'}`;
    if (room) arcNote.textContent = spin ? (room.round ? 'The camera can turn all the way round here.' : 'The room is in the way of a full turn, so the camera turns back where it meets the edge.')
        : !bad.length ? 'Visitors get the whole swing.'
            : `The room stops it sooner: visitors get ${Math.round(-room.arc[0]) || 0}° to the left and ${Math.round(room.arc[1])}° to the right.`;
    else arcNote.textContent = `${!bad.length ? 'The camera swings freely the whole way.'
        : bad.includes(0) ? 'The camera is touching something where it stands.'
            : `The camera meets something ${bad.filter((a) => a < 0).length ? `${-Math.max(...bad.filter((a) => a < 0))}° to the left` : ''}${bad.some((a) => a < 0) && bad.some((a) => a > 0) ? ' and ' : ''}${bad.some((a) => a > 0) ? `${Math.min(...bad.filter((a) => a > 0))}° to the right` : ''}.`} This scan's edges have not been measured yet, so this is an estimate and nothing holds visitors inside.`;

    c.setLineDash([7, 5]); c.lineWidth = 2; c.strokeStyle = 'rgba(255,59,42,.9)';
    c.beginPath(); c.moveTo(...e); c.lineTo(...p); c.stroke(); c.setLineDash([]);
    c.fillStyle = '#ff3b2a';
    c.beginPath(); c.arc(p[0], p[1], 8, 0, 7); c.fill();
    c.strokeStyle = '#121211'; c.lineWidth = 2; c.stroke();
    c.save(); c.translate(...e); c.rotate(f);
    c.beginPath(); c.moveTo(13, 0); c.lineTo(-8, 9); c.lineTo(-4, 0); c.lineTo(-8, -9); c.closePath();
    c.fillStyle = '#e9e5dd'; c.fill(); c.stroke(); c.restore();
}

// ---- step 2: the look ------------------------------------------------------------------------------------

function sharpZone() {
    const L = point().look.lens, u = S.room.unitsPerMetre, F = Math.max(0.05 * u, stage.focusDepth + L.focusShift * u);
    const T = apertureTan({ ...L, lensMm: mmOf(stage.fov), focus: F, unitsPerMetre: u }), pix = (2 * Math.tan((stage.fov * DEG) / 2)) / (stage.pw || 1200);
    const b = L.band + (1.2 * pix) / (2 * T);        // softer than about a pixel is where the eye starts to see it
    return [F / (1 + b), b < 1 ? F / (1 - b) : Infinity, F];
}

// Set the focus and the sharp depth so the whole subject is inside them. The subject is what stands near
// the line: rays are sent through the picture around it, and the depths that come back within reach of the
// line are the ones to hold. `tight` under 1 holds only that share of them, for a sliver of focus.
const eyeNow = () => ({ eye: stage.eye, fov: stage.fov });
const eyeOf = (p) => {
    const d = p.pose.target.map((v, k) => v - p.pose.position[k]);
    return { eye: { position: p.pose.position, yaw: Math.atan2(-d[0], -d[2]) / DEG, pitch: Math.atan2(d[1], Math.hypot(d[0], d[2])) / DEG }, fov: p.pose.fov };
};
function holdSubject(p, tight, { eye, fov }) {
    const u = S.room.unitsPerMetre, at = p.pivot.at, L = p.look.lens, v = stage._toView(at, eye), t = Math.tan((fov * DEG) / 2);
    const fx = v[0] / v[2] / t, fy = (v[1] / v[2] / t) * (4 / 3), reach = clamp(0.5 * Math.hypot(...v), 0.22 * u, 0.9 * u), found = [];
    for (let i = -6; i <= 6; i++) for (let j = -6; j <= 6; j++) {
        const nx = fx + i * 0.09, ny = fy + j * 0.11;
        if (Math.abs(nx) > 0.97 || Math.abs(ny) > 0.97) continue;
        const ray = Stage.rayFrom(eye, fov, nx, ny), d = S.scan.cast(ray.origin, ray.dir)?.surface;
        if (!d) continue;
        const q = ray.origin.map((o, k) => o + ray.dir[k] * d);
        if (Math.hypot(q[0] - at[0], q[2] - at[2]) < reach && Math.abs(q[1] - at[1]) < reach) found.push(d * ray.axis);
    }
    found.sort((a, b) => a - b);
    // the pool of light takes in what the picture is of: a rack from arm's length, a wall from across the room
    p.look.light.pool = r3(clamp((0.6 * Math.hypot(...v)) / u, 0.25, 3));
    L.focusShift = 0;
    L.band = 0.12;
    if (found.length < 8) return false;
    const near = found[Math.floor(found.length * 0.06)], far = found[Math.floor(found.length * 0.94)], F = 2 / (1 / near + 1 / far);
    L.focusShift = r3((F - v[2]) / u);
    L.band = r3(clamp((F / near - 1) * tight + 0.015, 0.02, 0.6));
    return true;
}

function lookTouched() { point().look.preset = 'own'; stage.touch(); changed(); }
function gradeTouched() { point().look.preset = 'own'; stage.regrade(); changed(); }

function buildLook() {
    const L = () => point().look.lens, li = () => point().look.light, g = () => point().look.grade, ar = () => point().arrive;
    const presets = el('div', { className: 'presets' }, ...PRESETS.map((q) => {
        const b = el('button', { type: 'button', onclick: () => { point().look = lookFrom(q); if (q.hold) holdSubject(point(), q.hold, eyeNow()); stage.easeLook(point().look); changed(); renderPoints(); } }, el('b', { textContent: q.name }), el('span', { textContent: q.note }));
        live.push(() => b.setAttribute('aria-pressed', String(point().look.preset === q.id)));
        return b;
    }));
    const all = el('button', { type: 'button', className: 'btn quiet', textContent: 'Use this look on every point here' });
    all.onclick = () => {
        // the look travels, the focus does not: each point is focused on its own subject
        for (const p of S.points) if (p !== point()) {
            p.look = structuredClone(point().look);
            holdSubject(p, PRESETS.find((q) => q.id === p.look.preset)?.hold ?? 1, eyeOf(p));
        }
        changed(); renderPoints();
        toast(`Every point in ${S.room.name} now has this look`);
    };
    const hold = el('input', { type: 'checkbox', checked: true });
    const mm = el('p', { className: 'hint' }), sharp = el('p', { className: 'hint sharp' });
    live.push(() => {
        mm.textContent = `Frames like a ${Math.round(mmOf(stage.fov))} mm lens. ${hold.checked ? 'The camera walks in or out to match, so only the room behind changes size.' : 'The camera stays put, so the subject grows or shrinks.'}`;
        const at = stage.eye.position, out = !S.scan.inside(at) || S.scan.clearance(at) >= 0.35;
        mm.classList.toggle('is-bad', out);
        if (out) mm.textContent += ' It is now in or behind a wall: widen the angle, or move nearer.';
        const z = sharpZone();
        sharp.textContent = L().on ? `Sharp from ${metres(z[0])} to ${Number.isFinite(z[1]) && z[1] < 60 * S.room.unitsPerMetre ? metres(z[1]) : 'the far wall and beyond'}, focused at ${metres(z[2])}. Double-click the room to focus somewhere else.` : 'The lens is off, so everything is sharp.';
    });
    hold.onchange = () => refresh();
    const num = (o, k, props) => slider({ get: () => o()[k], set: (v) => { o()[k] = v; props.grade ? gradeTouched() : lookTouched(); }, ...props });
    const pct = { min: 0, max: 1, zero: 0 }, both = { min: -1, max: 1, zero: 0, grade: true };
    const whole = el('button', { type: 'button', className: 'btn quiet', textContent: 'Hold the whole subject sharp' });
    whole.onclick = () => { L().on = true; if (!holdSubject(point(), 1, eyeNow())) toast('There is too little near the line to fit the focus to'); lookTouched(); };
    const again = el('button', { type: 'button', className: 'btn', textContent: 'Play arrival', onclick: play });

    $('pane-look').append(
        presets,
        el('div', { className: 'btns', style: 'margin-top:10px' }, all),
        group('Field of view',
            slider({ label: 'Angle', min: 18, max: 115, step: 0.5, unit: 'degrees across', get: () => stage.fov, set: viewMove((v) => stage.setFov(v, hold.checked)) }),
            el('label', { className: 'check' }, hold, ' Keep the subject the same size'), mm),
        fold('Depth of field', true, { get: () => L().on, set: (v) => { L().on = v; lookTouched(); } },
            num(L, 'fNumber', { label: 'Aperture (f/)', min: 0.7, max: 22, step: 0.1, zero: 22, curve: LOG, title: 'Lower is a wider opening and more blur' }),
            num(L, 'isolation', { label: 'Strength', min: 1, max: 32, step: 0.5, zero: 1, curve: LOG, title: '1 is an honest full-frame camera, which hardly blurs a room at all. 8 to 12 reads as a cinema lens.' }),
            num(L, 'band', { label: 'Sharp depth', min: 0, max: 0.6, step: 0.01, title: 'How much in front of and behind the line stays fully sharp' }),
            num(L, 'focusShift', { label: 'Focus offset', min: -2, max: 4, step: 0.01, zero: 0, unit: 'metres from the line' }),
            num(L, 'highlights', { label: 'Glowing discs', min: 0, max: 1, step: 0.01, title: 'How bright lamps stay when they blur' }),
            choice('Opening', [['0|1', 'Round'], ['0|0.62', 'Oval (anamorphic)'], ['5|1', 'Five blades'], ['6|1', 'Six blades'], ['8|1', 'Eight blades']], () => `${L().blades}|${L().squeeze}`, (v) => { [L().blades, L().squeeze] = v.split('|').map(Number); lookTouched(); }),
            sharp, el('div', { className: 'btns' }, whole)),
        fold('Light around the line', true, { get: () => li().on, set: (v) => { li().on = v; lookTouched(); } },
            num(li, 'room', { label: 'Room level', min: 0.05, max: 1, step: 0.01, zero: 1, title: 'How far the rest of the room is dimmed' }),
            num(li, 'lift', { label: 'Subject lift', min: 0, max: 1, step: 0.01 }),
            num(li, 'pool', { label: 'Pool size', min: 0.15, max: 3, step: 0.01, unit: 'metres from the line', curve: LOG }),
            num(li, 'soft', { label: 'Soft edge', ...pct }),
            num(li, 'warmth', { label: 'Warmth', ...pct })),
        fold('Picture', false, null,
            num(g, 'exposure', { label: 'Exposure', min: -2, max: 2, zero: 0, step: 0.02, unit: 'stops', grade: true }),
            ...[['contrast', 'Contrast'], ['shadows', 'Shadows'], ['warmth', 'Warmth'], ['tint', 'Tint'], ['saturation', 'Colour']].map(([k, label]) => num(g, k, { label, ...both })),
            ...[['shoulder', 'Soft highlights'], ['split', 'Teal and amber'], ['fade', 'Lifted blacks'], ['sharpen', 'Sharpen']].map(([k, label]) => num(g, k, { label, ...pct, grade: true }))),
        fold('Film', false, null,
            ...[['glow', 'Glow'], ['halation', 'Halation'], ['vignette', 'Vignette'], ['grain', 'Grain'], ['fringe', 'Edge fringing']].map(([k, label]) => num(g, k, { label, ...pct, grade: true }))),
        fold('Arrival', true, null,
            slider({ label: 'Flight', min: 0.6, max: 6, step: 0.1, unit: 'seconds', get: () => ar().fly, set: (v) => { ar().fly = v; changed(); } }),
            slider({ label: 'Focus pull', min: 0, max: 4, step: 0.1, zero: 0, unit: 'seconds', get: () => ar().rack, set: (v) => { ar().rack = v; changed(); } }),
            choice('Focus comes', [['far', 'From behind the subject'], ['near', 'From in front of it'], ['still', 'Already on it']], () => ar().from, (v) => { ar().from = v; changed(); }),
            el('div', { className: 'btns' }, again))
    );
}

function play() {
    const p = point();
    if (stage.preview) return stage.stopPreview();
    const was = S.step;
    setStep('look');
    const pose = stage.pose;
    let from;
    if (S.points.length > 1) {
        const q = S.points[S.i > 0 ? S.i - 1 : S.points.length - 1];
        from = { ...q.pose, pivot: q.pivot.at, look: q.look };
    }
    else {
        // a booth has nowhere else to come from, so it is come to round the line, from the end of its swing
        const e = Stage.place({ ...stage.s, yaw: stage.s.yaw + ((allowed()?.arc ?? p.orbit.arc)[0] || -10) }), y = e.yaw * DEG, q = e.pitch * DEG;
        from = { position: e.position, target: [e.position[0] - Math.sin(y) * Math.cos(q), e.position[1] + Math.sin(q), e.position[2] - Math.cos(y) * Math.cos(q)], fov: pose.fov };
    }
    $('play').textContent = 'Stop';
    stage.play({ from, pose, orbit: { ...p.orbit, pivot: p.pivot.at }, arrive: p.arrive }, () => { $('play').textContent = 'Play arrival'; if (S.step === 'look') setStep(was); later(); });
    refresh();                          // the line and its tag are put away for the flight
}

// ---- keeping the page true -------------------------------------------------------------------------------

function setStep(step) {
    if (S.step === step) return;
    S.step = step;
    for (const k of ['pivot', 'look']) {
        $(`tab-${k}`).setAttribute('aria-selected', String(k === step));
        $(`pane-${k}`).hidden = k !== step;
    }
    if (step === 'look' && !stage.showLook && stage.look) stage.easeLook(stage.look);     // comes up over the plain scan
    stage.showLook = step === 'look';
    showLine(line[step]);
}

// On the first step the line is what you are working on. On the second it would stand in the photograph, so it
// is off unless it is asked for.
function showLine(on) {
    line[S.step] = stage.showLine = $('line').checked = on;
    stage.touch();
    refresh();
}

function readings() {
    const eye = stage.eye, p = stage.s.pivot, u = S.room.unitsPerMetre, d = stage.s.radius;
    readDist.textContent = metres(d);
    readTo.textContent = S.room.metric ? 'from the camera to the line' : 'to the line. This scan has no scale, so it is judged by a 2.5 m ceiling.';
    const hit = S.scan.cast(eye.position, p.map((v, k) => (v - eye.position[k]) / d), d + 3 * u), s = hit?.surface ?? hit?.near ?? null;
    const gap = s === null ? null : d - s;
    let text, bad = false;
    if (gap === null) { text = 'In open air'; bad = true; }
    else if (Math.abs(gap) < 0.03 * u) text = 'On the surface';
    else if (gap < 0) { text = `In open air, ${metres(-gap)} short of the surface`; bad = -gap > 0.25 * u; }
    else if (s < d * 0.5) { text = `Something is in the way at ${metres(s)}`; bad = true; }
    else text = `${metres(gap)} inside the surface`;
    readDepth.textContent = text;
    readDepth.classList.toggle('is-bad', bad);
    return text;
}

function tag(text) {
    const t = $('tag'), at = stage.showLine && !stage.preview && S.scan ? stage.project(stage.s.pivot) : null;
    t.hidden = !at || at[0] < 0 || at[1] < 0 || at[0] > stage.cssW || at[1] > stage.cssH;
    if (t.hidden) return;
    if (text !== undefined) t.replaceChildren(metres(stage.s.radius), el('small', { textContent: text }));
    const flip = at[0] > stage.cssW - 220;
    t.style.transform = `translate(${at[0] + (flip ? -20 : 20)}px, ${at[1]}px) translate(${flip ? '-100%' : '0'}, -50%)`;
}

let queued = false;
function later() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; refresh(); });
}

function refresh() {
    if (!S.scan || !point()) return;
    const moved = isMoved();
    $('view-text').textContent = moved ? 'Trying a different view' : 'Saved view';
    $('view-state').classList.toggle('is-moved', moved);
    $('keep').hidden = $('back').hidden = !moved;
    const out = stage.room ? -stage.room.distanceAt(...stage.eye.position) : 0;
    $('edge').hidden = out < 0.005;
    $('edge').textContent = `${out < 1 ? `${Math.round(out * 100)} cm` : `${out.toFixed(1)} m`} past the room's edge`;
    for (const paint of live) paint();
    if (S.step === 'pivot') { tag(readings()); drawPlan(); } else tag(stage.showLine ? readings() : undefined);
}

// Splat training has first call on the graphics card. When something else is working it hard, photographs
// here are made from fewer samples, further apart. Asked only while this page is drawing nothing, so it
// never mistakes its own work for somebody else's.
async function yieldGpu() {
    if (document.hidden || (S.scan && (stage._still < 2 || stage.preview || (stage.showLook && !stage.developed)))) return;
    const { load } = await fetch('api/gpu').then((r) => r.json()).catch(() => ({ load: null }));
    stage.easy = load !== null && load >= 70;
    $('gpu').hidden = !stage.easy;
}

function layout() {
    const f = $('frame').getBoundingClientRect(), w = Math.floor(Math.min(f.width, f.height * (4 / 3))), h = Math.round((w * 3) / 4);
    if (w < 40) return;
    Object.assign($('surface').style, { width: `${w}px`, height: `${h}px`, left: `${Math.round((f.width - w) / 2)}px`, top: `${Math.round((f.height - h) / 2)}px` });
    stage?.fit(w, h);
    if (S.scan) later();
}

async function savePhoto() {
    const p = point(), was = S.step, lined = line.look;
    setStep('look');
    if (lined) showLine(false);         // the line is for working by, not for the picture
    const name = `${S.room.key}-${p.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'point'}.webp`;
    $('photo-save').disabled = true;
    try {
        for (let t = 0; t < 400 && !(p.look.preset === 'scan' ? !stage._dirty : stage.developed); t++) await new Promise((r) => setTimeout(r, 50));
        const blob = await new Promise((r) => $('photo').toBlob(r, 'image/webp', 0.95));
        const res = await fetch(`api/photo/${name}`, { method: 'PUT', body: blob });
        if (!res.ok) throw new Error();
        toast(`Saved photos/${name}`);
    } catch { toast('The photo could not be saved. Is the local server still running?'); }
    $('photo-save').disabled = false;
    line.look = lined;
    if (lined && S.step === 'look') showLine(true);
    if (point() === p) setStep(was);
}

function wire() {
    stage.onView = later;
    stage.onLine = moveLine;
    stage.onPick = pick;
    stage.onDevelop = (n, goal) => {
        $('develop').hidden = !goal || !!stage.preview;
        $('develop').style.setProperty('--p', goal ? (n / goal) * 100 : 0);
        $('develop').lastChild.textContent = n >= goal ? 'Developed' : n ? 'Developing' : 'Live';
    };
    $('keep').onclick = keepView;
    $('restore').onclick = restoreDraft;
    $('back').onclick = goBack;
    $('tab-pivot').onclick = () => setStep('pivot');
    $('tab-look').onclick = () => setStep('look');
    $('play').onclick = play;
    $('photo-save').onclick = savePhoto;
    $('line').onchange = () => showLine($('line').checked);
    $('rail').onchange = () => { $('rail-guide').hidden = !$('rail').checked; };
    $('add').onclick = () => {
        let n = S.points.length + 1;
        while ([...S.points, ...S.bin].some((q) => q.label === `Point ${n}`)) n++;
        const v = stage.pose, p = {
            id: `new-${Date.now().toString(36)}`, label: `Point ${n}`, pose: { position: v.position.map(r3), target: v.target.map(r3), fov: r3(v.fov) },
            pivot: { at: stage.s.pivot.map(r3), set: false }, orbit: structuredClone(orbitDefault), arrive: { ...arriveDefault }, look: structuredClone(point().look)
        };
        S.tries.delete(point().id);
        S.points.push(p);
        S.i = S.points.length - 1;
        renderPoints(); show(); changed(); rename(S.i);
    };
    // the last change may still be on its way to the disk, and the viewer reads the disk
    $('see').onclick = async (e) => {
        if (!S.room) return;
        e.preventDefault();
        const [studio, ...rest] = S.room.id.split('-'), view = open('', 'hero-studio-viewer');
        if (saveTimer) save();
        await saving;
        if (!S.rev) toast(`Nothing is saved for ${S.room.name} yet, so the viewer shows it as it is live`);
        const url = `/viewer/?t=${Date.now()}#studio-${studio}${rest.length ? `/${rest.join('-')}` : ''}`;
        if (view) { view.location = url; view.focus(); } else location.assign(url);
    };
    $('copy').onclick = async () => {
        if (!S.room || !S.points.length) return;
        const text = tourBlock(S.room, S.points);
        try { await navigator.clipboard.writeText(text); toast(`${S.room.name}'s tour block is on the clipboard`); } catch { console.log(text); toast('The clipboard is blocked. The block is in the browser console.'); }
    };
    const compare = (on) => { if (stage.asScanned === on) return; stage.asScanned = on; $('compare').classList.toggle('is-on', on); stage.touch(); };
    $('compare').onpointerdown = (e) => { $('compare').setPointerCapture(e.pointerId); compare(true); };
    $('compare').onpointerup = $('compare').onpointercancel = () => compare(false);

    const typing = (e) => e.target.matches?.('input:not([type="range"]):not([type="checkbox"]), select, textarea');
    addEventListener('keydown', (e) => {
        if (!S.scan) return;
        if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !typing(e)) { e.preventDefault(); return e.shiftKey ? travel(future, past) : travel(past, future); }
        if (e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
        const n = e.code.match(/^(?:Digit|Numpad)([1-9])$/);
        if (n) select(Number(n[1]) - 1);
        else if (e.code === 'KeyC') compare(true);
        else if (e.code === 'KeyL' && !e.repeat) showLine(!stage.showLine);
        else if (e.code === 'Delete' && !e.repeat && !e.target.closest?.('.panel, .bar, .top, .bin')) {
            const row = e.target.closest?.('#points li');
            removePoint((row ? S.points[[...$('points').children].indexOf(row)] : point()).id);
        }
        else if (e.code === 'Escape') stage.preview ? stage.stopPreview() : isMoved() && goBack();
        else if (e.code === 'Enter' && !e.target.closest?.('button')) keepView();
    });
    addEventListener('keyup', (e) => { if (e.code === 'KeyC') compare(false); });
    addEventListener('beforeunload', () => { if ($('saved').textContent === 'Saving') keepDraft(S.room, { rev: S.rev, removed: S.removed, bin: S.bin, points: S.points }); });
    new ResizeObserver(layout).observe($('frame'));
}

(async function start() {
    try {
        S.source = await (await fetch('api/source')).json();
        const [{ STUDIOS }, tour] = await Promise.all([
            import(`./git/${S.source.live}/js/studios.js?booths`),
            S.source.tour ? import(`./git/${S.source.tour}/js/studios.js`).catch(() => null) : null
        ]);
        S.rooms = roomsFrom(STUDIOS, tour?.STUDIOS);
        renderRooms();
        stage = await Stage.create($('scan'), $('photo'), $('surface'));
        window.heroStudio = { stage, S, Scan, point, refresh, setStep, select };
        buildPivot();
        buildLook();
        wire();
        layout();
        await yieldGpu();
        setInterval(yieldGpu, 12000);
        const want = location.hash.slice(1);
        await openRoom(S.rooms.find((r) => r.id === want) ?? S.rooms[0]);
    } catch (err) {
        console.error(err);
        cover('Hero Studio could not start', String(err.message ?? err));
    }
})();
