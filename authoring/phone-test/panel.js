// The test panel on the phone page: what is being shown, what it costs, and the choices that are still open.
// Not part of the site: only authoring/phone-test/server.mjs adds it.
const css = document.createElement('style');
css.textContent = `
.pt{ position:absolute; z-index:5; top:calc(68px + env(safe-area-inset-top)); left:50%; transform:translateX(-50%); font:500 11px/1.3 Inter,system-ui,sans-serif; color:#efeae2; text-align:center; display:none }
.panel.is-immersive[data-state="inside"] .pt{ display:block }
.panel[data-mode="roam"] .pt{ top:calc(122px + env(safe-area-inset-top)) }       /* clear of the rooms */
.pt-now{ appearance:none; border:1px solid rgb(239 234 226/.25); background:rgb(20 16 12/.8); color:inherit; font:inherit; border-radius:99px; height:44px; padding:0 14px; white-space:nowrap }
.pt-now b{ font-weight:500; color:#fff }
.pt-box{ display:none; margin-top:8px; width:min(320px, 100vw - 28px); background:rgb(20 16 12/.94); border:1px solid rgb(239 234 226/.2); border-radius:14px; padding:12px; text-align:left; position:absolute; left:50%; transform:translateX(-50%); max-height:calc(100dvh - 150px); overflow:auto; touch-action:pan-y }
.pt.is-open .pt-box{ display:block }
.pt-row{ margin:0 0 10px } .pt-row span{ display:block; opacity:.65; margin:0 0 5px }
.pt-row div{ display:flex; gap:6px } .pt-row button, .pt-run{ appearance:none; flex:1; min-height:42px; border-radius:9px; border:1px solid rgb(239 234 226/.25); background:none; color:inherit; font:inherit; padding:4px 6px }
.pt-row button[aria-pressed="true"]{ background:#b8392e; border-color:#b8392e; color:#fff }
.pt-run{ width:100%; } .pt-said{ margin:8px 0 0; opacity:.75; white-space:pre-wrap }
@media (orientation:landscape) and (max-height:520px){ .pt, .panel[data-mode="roam"] .pt{ top:12px } }`;
document.head.append(css);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const panel = document.getElementById('viewer-panel');
const box = document.createElement('div');
box.className = 'pt';
box.innerHTML = `<button type="button" class="pt-now">…</button><div class="pt-box"></div>`;
panel.append(box);
const now = box.querySelector('.pt-now'), body = box.querySelector('.pt-box');
now.addEventListener('click', () => box.classList.toggle('is-open'));
for (const type of ['click', 'pointerdown', 'pointermove', 'wheel']) box.addEventListener(type, (e) => { if (!now.contains(e.target) || type !== 'click') e.stopPropagation(); });

const pick = { model: new URLSearchParams(location.search).get('model') === '1m' ? '1m' : 'ultralight', colour: 'glide', look: 'full', stage: 'chip' };
const ROWS = {
    model: ['Model', { ultralight: 'Ultralight 700K', '1m': '1M (live)' }],
    colour: ['Colour', { glide: 'Gliding (new)', step: 'Stepping (live)' }],
    stage: ['Look made', { chip: 'On the graphics chip (new)', memory: 'Through memory (before)' }],
    look: ['Hero look', { full: 'Lens, light, grade', film: 'Light, grade', off: 'None' }]
};
for (const [key, [title, choices]] of Object.entries(ROWS)) {
    const row = document.createElement('div');
    row.className = 'pt-row';
    row.innerHTML = `<span>${title}</span><div>${Object.entries(choices).map(([k, v]) => `<button type="button" data-k="${k}">${v}</button>`).join('')}</div>`;
    row.addEventListener('click', (e) => { const k = e.target.dataset.k; if (k) set(key, k); });
    row.dataset.key = key;
    body.append(row);
}
const run = document.createElement('button');
run.type = 'button';
run.className = 'pt-run';
run.textContent = 'Measure this phone (under 2 minutes)';
const said = document.createElement('p');
said.className = 'pt-said';
body.append(run, said);

const paint = () => body.querySelectorAll('.pt-row').forEach((row) => row.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(pick[row.dataset.key] === b.dataset.k))));
paint();

// ---- the viewer, once there is one. ?debug puts it on the window; the server's page asks for that itself ------
let v = null;
const hooked = new WeakSet();
function hook() {
    v = window.viewer ?? null;
    if (!v || hooked.has(v)) return;
    hooked.add(v);
    const show = v.setShot;
    v.setShot = function (shot, opts) {
        if (shot && pick.look === 'off') shot = null;
        if (shot && pick.look === 'film') shot = { ...shot, lens: null };
        if (!shot && !this.recapture.on) return;
        return show.call(this, shot, opts);
    };
    const load = v.load;
    v.load = function (...a) { this.model = pick.model; const t = performance.now(); return load.apply(this, a).then((r) => { v.loadMs = Math.round(performance.now() - t); return r; }); };
    v.model = pick.model;
    colour();
}
// the look as the live site makes it (look.js), to feel the difference
function stage() {
    const r = v?.recapture, chip = pick.stage === 'chip';
    if (!r?.darkroom || (r.darkroom.constructor.name === 'DeviceDarkroom') === chip || v.deviceType !== 'webgpu') return;
    r.darkroom.destroy(); r.photo.remove(); r._outfit(chip); r.live = 1; r._work = null; r.touch();
}
const colour = () => {
    if (!v) return;
    v.colour.setOn(pick.colour === 'glide');
    if (pick.colour === 'step') v.app.scene.gsplat.colorUpdateAngle = 30;
};
async function set(key, value) {
    pick[key] = value;
    paint();
    hook();
    if (!v) return;
    if (key === 'colour') colour();
    if (key === 'look') reshoot();
    if (key === 'stage') stage();
    if (key === 'model') await reload();
}
const active = () => panel.querySelector('.tour-node[aria-current]');
const node = (i) => panel.querySelector(`.tour-node[data-point="${i}"]`);
const inside = () => panel.dataset.state === 'inside';
// the look is put on again by arriving again
function reshoot() { const i = window.__point; if (i) { const n = [...panel.querySelectorAll('.tour-node[data-point]')], at = n.indexOf(active()); n[at === 0 ? 1 : 0]?.click(); setTimeout(() => n[Math.max(at, 0)]?.click(), 60); } }
window.__point = 1;
async function reload() {
    const at = Number(active()?.dataset.point ?? 0);
    panel.querySelector('[data-action="leave"]').click();
    await wait(300);
    document.getElementById('viewer-gate').click();
    while (!inside()) { await wait(100); if (panel.dataset.state === 'error') return; }
    colour();
    await wait(400);
    if (at) node(at)?.click();
}

// ---- what it costs -------------------------------------------------------------------------------------------
// `gaps` is the last second, so a slow moment shows at once and is over when it is over; `log` is what goes to the computer
let gaps = [], log = [], last = 0, keep = null;
const total = (a) => a.reduce((x, y) => x + y, 0);
const tick = (t) => { const g = t - last; last = t; if (g < 1000) { gaps.push(g); while (gaps.length > 1 && total(gaps) > 1000) gaps.shift(); log.push(g); keep?.push(g); } requestAnimationFrame(tick); };
requestAnimationFrame(tick);
setInterval(() => {
    hook();
    if (!v || !inside()) return;
    stage();
    const mean = total(gaps) / (gaps.length || 1), s = v.recapture.state;
    now.innerHTML = `<b>${Math.round(1000 / mean)} fps</b> · ${v.deviceType === 'webgpu' ? 'WebGPU' : 'WebGL2'} · ${pick.model === '1m' ? '1M' : '700K'}${s.engaged ? ` · look ×${s.samples}` : ''}`;
}, 500);

const send = (what) => fetch('report', { method: 'POST', body: JSON.stringify(what) }).catch(() => {});
const about = () => ({ at: new Date().toISOString(), agent: navigator.userAgent, secure: isSecureContext, gpu: 'gpu' in navigator, renderer: v?.deviceType, screen: [innerWidth, innerHeight, devicePixelRatio], canvas: v ? [v.canvas.width, v.canvas.height] : null, room: location.hash });
addEventListener('error', (e) => send({ error: e.message, where: `${e.filename}:${e.lineno}`, ...about() }));
addEventListener('unhandledrejection', (e) => send({ error: String(e.reason?.stack ?? e.reason), ...about() }));

async function flights(label, extra = {}) {
    const n = Math.min(4, panel.querySelectorAll('.tour-node[data-point]').length);
    node(0).click(); await wait(2600);
    keep = [];
    for (let i = 1; i <= n; i++) { node(i % n).click(); await wait(2900); }
    const g = keep.sort((a, b) => a - b); keep = null;
    if (g.length < 20) { said.textContent += `\n${label}: the page was not on screen`; return null; }
    const at = (q) => Math.round(g[Math.floor(q * (g.length - 1))] * 10) / 10, mean = g.reduce((a, b) => a + b, 0) / g.length;
    const r = { label, ...pick, slices: v.colour.slices, fps: Math.round(10000 / mean) / 10, mid: at(0.5), p95: at(0.95), worst: at(1), samples: v.recapture.state.samples, loadMs: v.loadMs, ...extra };
    await send({ ...r, ...about() });
    said.textContent += `\n${label}: ${r.fps} fps, slow frames ${r.p95} ms`;
    return r;
}
// Every five seconds in a room, what it ran at: nobody has to press anything for a visit to be of use here.
setInterval(() => {
    const g = log.sort((a, b) => a - b);
    log = [];
    if (!v || !inside() || g.length < 20 || document.hidden) return;
    const r = v.recapture;
    send({ visit: location.hash, point: r.engaged || v.rig === 'tour' ? active()?.textContent.trim() : 'free roam', flying: !!v.controls.flying, fps: Math.round(10000 * g.length / total(g)) / 10, p95: Math.round(g[Math.floor(0.95 * (g.length - 1))]), worst: Math.round(g.at(-1)),
        ...pick, renderer: v.deviceType, look: r.engaged ? pick.look : 'none', samples: r.live, sampleMs: r._work ? Math.round(r._work * 1e4) / 10 : null, canvas: [v.canvas.width, v.canvas.height], minute: Math.round(performance.now() / 600) / 100 });
}, 5000);

export async function measure() {
    hook();
    if (!v || !inside()) return null;
    run.disabled = true;
    said.textContent = 'Measuring. Leave the phone alone until it says done.';
    const was = { ...pick }, out = [], awake = await navigator.wakeLock?.request('screen').catch(() => null);
    // The first setup comes again last, so a phone that is warming up shows as the difference between the two. Every
    // setup starts from a room just opened: a warm phone runs well for a while after one, and that has to be the same for all.
    // Without WebGPU the look is always made through memory, so there the two ways are not told apart.
    const setups = v.deviceType === 'webgpu' ? [
        ['Now: Ultralight, look on the chip', 'ultralight', 'chip', 'full'],
        ['Ultralight, look through memory', 'ultralight', 'memory', 'full'],
        ['Ultralight, no look', 'ultralight', 'chip', 'off'],
        ['1M, look on the chip', '1m', 'chip', 'full'],
        ['Now, again', 'ultralight', 'chip', 'full']
    ] : [
        ['Now: Ultralight with its look', 'ultralight', 'memory', 'full'],
        ['Ultralight, no look', 'ultralight', 'memory', 'off'],
        ['1M with its look', '1m', 'memory', 'full'],
        ['Now, again', 'ultralight', 'memory', 'full']
    ];
    for (const [label, model, how, look] of setups) {
        Object.assign(pick, { model, stage: how, look, colour: 'glide' });
        paint(); colour();
        await reload(); await wait(800);
        stage();
        out.push(await flights(label, { sampleMs: v.recapture._work ? Math.round(v.recapture._work * 1e4) / 10 : null }));
    }
    Object.assign(pick, was); paint(); colour(); await reload(); stage();
    said.textContent += '\nDone. The numbers are on the computer.';
    await send({ measured: true, ...about() });
    run.disabled = false;
    awake?.release();
    return out;
}
run.addEventListener('click', measure);
window.__measure = measure;
send({ opened: true, ...about() });
