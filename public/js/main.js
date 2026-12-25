// Landing page: studio labels -> viewer window -> click to enter the room.
// Nothing graphics-related starts until the visitor clicks into the window.
//
// The window has two layouts, on the panel as data-mode:
//   tour  the Elegance tour (tour-mode.js): the room's authored points down a rail on the right,
//         the camera locked onto each in turn. The default for a room with a `tour` block, on a
//         desktop-sized window.
//   roam  the walking layout: free first-person look and walk, hero buttons, Reset view.
// The Free roam switch in the bottom-right corner moves between them mid-visit without reloading
// the scan: the viewer hands the camera from one rig to the other where it stands.

import { STUDIOS } from './studios.js';
import { TOUR_POINTS } from './tour-points.js';
import { TourLayer, withAuthored } from './tour-mode.js';
import { HeroMenu } from './hero-menu.js';

const coarse = matchMedia('(pointer: coarse)').matches;
// Phones enter rooms full screen: canvas, walk stick and an exit, nothing else.
// ?mobile forces that layout on a desktop for review (the stick then takes a mouse too).
const IMMERSIVE = coarse || new URLSearchParams(location.search).has('mobile');
// Desktop look works as in SuperSplat: clicking the view hides the cursor and the mouse turns the
// head until Esc. "Click to enter" only loads the room: it opens behind a closed iris with
// "Click to look around", and that second click takes the pointer and opens the iris.
const LOCKABLE = !IMMERSIVE && 'requestPointerLock' in Element.prototype;
const HINT = coarse
    ? 'Stick walks · drag to look'
    : LOCKABLE
        ? 'Click to look · WASD or arrows to walk · Shift to hurry · Esc frees the mouse'
        : 'Drag to look · WASD or arrows to walk · Shift to hurry';

const labels = document.getElementById('studio-labels');
const win = document.getElementById('viewer-window');
const panel = document.getElementById('viewer-panel');
const canvas = document.getElementById('viewer-canvas');
const gate = document.getElementById('viewer-gate');
const gateArt = gate.querySelector('.gate-art');
const gateLetter = gate.querySelector('.gate-letter');
const gateKicker = gate.querySelector('.gate-kicker');
const gateTitle = gate.querySelector('.gate-title');
const gateNote = gate.querySelector('.gate-note');
const loaderLabel = panel.querySelector('.loader-label');
const loaderFill = panel.querySelector('.loader-fill');
const loaderPct = panel.querySelector('.loader-pct');
const caption = document.getElementById('viewer-caption');
const stateText = document.getElementById('viewer-state');
const fullscreenBtn = panel.querySelector('[data-action="fullscreen"]');
const lookHint = panel.querySelector('.look-hint');

const modeSwitch = panel.querySelector('.mode-switch');
const tour = new TourLayer(panel, { onRoom: (i) => switchRoom(i), phone: IMMERSIVE });
panel.classList.toggle('is-phone', IMMERSIVE);       // css/phone.css
// The rail is composed for the 4:3 desktop window (the poses leave its right third to it), so a window
// narrow enough to turn the panel 4:5 walks instead. A phone has its own layout for the tour, full screen.
const wideEnough = matchMedia('(min-width: 721px)');
let mode = 'roam';
let wish = 'tour';          // what the visitor wants; `mode` is that, where the room has a tour to give

let current = null;
let bench = null;           // the ?author pose bench, when it is mounted
let hintTimer = 0;
let viewer = null;
let viewerPromise = null;
let loadToken = 0;
let roomIndex = 0;

// A visitor who has opened a studio's window is a click from needing the 3D code (this page's own modules and the
// engine, half a megabyte, each asked for by the one before it) and the scan's list of its own parts (60 KB, two
// files deep). They are fetched while the cover is read, so the click has only the scan itself to wait for. That
// is 46 MB, and still waits for the click.
const viewerCode = () => import('./viewer.js');
const COVER_MS = 600;       // after the window has risen into view (.window in css/site.css), so neither holds up the other
let coverTimer = 0;

function fetchAhead(scan) {
    if (!viewer) viewerCode().catch(() => {});       // the click asks again, and says so if it fails
    const lite = viewer?.lite ?? (IMMERSIVE || !('gpu' in navigator));
    if (!(lite && scan.srcMobile)) scanIndex(scan.src).catch(() => {});
}

async function scanIndex(src) {
    if (!src?.endsWith('lod-meta.json')) return;
    const get = async (url) => (await fetch(url)).json(), base = new URL(src, document.baseURI);
    const { tree, filenames } = await get(base), parts = new Set();
    const walk = (node) => {
        if (node.lods?.[0]) parts.add(filenames[node.lods[0].file]);
        node.children?.forEach(walk);
    };
    walk(tree);
    await Promise.all([...parts].map((part) => get(new URL(part, base))));
}

// A studio is one scan unless it lists `rooms`. room() is the scan to load right now: the
// room's own fields over the studio's, with an id that keeps rooms' assets apart, and its authored
// tour points (tour-points.js) in place of any tour of its own. Those are filed under the studio's id,
// with the room's added for any room but the first.
function room(studio = current) {
    if (!studio?.rooms) return studio && withAuthored(studio, TOUR_POINTS[studio.id]);
    const r = studio.rooms[roomIndex] ?? studio.rooms[0];
    const id = `${studio.id}-${r.id}`;
    return withAuthored({ ...studio, rooms: undefined, ...r, id, roomName: r.name }, TOUR_POINTS[r === studio.rooms[0] ? studio.id : id]);
}

// the studio's rooms other than the one you are in: a vocal booth is one of its studio's points
function doors(studio = current) {
    return (studio?.rooms ?? []).map((r, index) => ({ index, name: r.name })).filter((d) => d.index !== roomIndex);
}

// The record room() reads its per-scan fields OUT of — the studio itself, or the
// room inside it. room() builds a fresh merged object every call, so anything
// written back has to land here to survive. Only the pose bench writes.
function liveRecord(studio = current) {
    return studio?.rooms ? (studio.rooms[roomIndex] ?? studio.rooms[0]) : studio;
}

// ---- labels --------------------------------------------------------------------------------

for (const studio of STUDIOS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'studio';
    btn.dataset.id = studio.id;
    if (!studio.placeholder) btn.dataset.live = '';
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-controls', 'viewer-window');
    btn.innerHTML = `
        <span class="studio-kicker">Studio</span>
        <span class="studio-letter">${studio.letter}</span>
        <span class="studio-status">${studio.status}</span>`;
    btn.addEventListener('click', () => openStudio(studio, { scroll: true }));
    labels.appendChild(btn);
}

// ---- window states: gate -> loading -> inside (or error / unsupported) --------------------

function setState(state) {
    panel.dataset.state = state;
    if (state !== 'inside') {
        hideCard();
        tour.stop();
    }
    viewer?.setActive(state === 'loading' || state === 'inside');
    viewer?.enableControls(state === 'inside');

    const here = room();
    const name = here?.roomName ? `${current.name} · ${here.roomName}` : current?.name ?? '';
    const captions = {
        gate: [`${name} · ${current?.status ?? ''}`, 'Click the window to enter'],
        loading: [`${name} · ${current?.status ?? ''}`, 'Loading'],
        inside: [mode === 'tour' ? tour.hint : hintFor(here), mode === 'tour' ? `Touring ${name}` : `In ${name}`],
        error: [`${name} · ${current?.status ?? ''}`, 'Could not load'],
        unsupported: [`${name} · ${current?.status ?? ''}`, '3D unavailable']
    };
    const [left, right] = captions[state];
    caption.textContent = left;
    stateText.textContent = right;
    updateLookHint();
}

// ---- tour or free roam ---------------------------------------------------------------------

function tourAvailable() {
    return (IMMERSIVE || wideEnough.matches) && tour.available;
}

// paints the current mode onto the panel; the CSS does the rest (see css/tour.css)
function applyMode() {
    mode = wish === 'tour' && tourAvailable() ? 'tour' : 'roam';
    panel.dataset.mode = mode;
    panel.dataset.tour = tourAvailable() ? 'yes' : 'no';
    // pointer lock, and the iris and "Click to look around" that come with it, are free roam's:
    // the tour keeps the cursor, because the rail beside the view is half the interface
    panel.classList.toggle('can-lock', LOCKABLE && mode === 'roam');
    modeSwitch.hidden = !tourAvailable();
    modeSwitch.setAttribute('aria-checked', String(mode === 'roam'));
    modeSwitch.title = mode === 'roam' ? 'Back to the guided tour' : 'Walk the room yourself';
    if (panel.dataset.state === 'gate' && !gate.disabled) {
        gateTitle.textContent = mode === 'tour' ? 'Begin the tour' : 'Click to enter';
    }
}

function setMode(next) {
    if (next === mode || (next === 'tour' && !tourAvailable())) return;
    const inside = panel.dataset.state === 'inside' && viewer;
    if (inside && next === 'roam') {
        // the camera stays exactly where the tour left it; only the controls change
        tour.stop();
        viewer.setRig('walk');
    }
    if (inside && next === 'tour') {
        unlockPointer();
        hideCard();
        tour.attach(viewer);
        tour.start({ fly: true });
    }
    wish = next;
    applyMode();
    setState(panel.dataset.state);
    if (inside) panel.focus({ preventScroll: true });
}

wideEnough.addEventListener('change', () => {
    applyMode();
    if (panel.dataset.state !== 'inside' || !viewer) return;
    if (mode === 'roam' && viewer.rig === 'tour') {
        tour.stop();
        viewer.setRig('walk');
        setState('inside');
    } else if (mode === 'tour' && viewer.rig === 'walk') {
        unlockPointer();
        hideCard();
        tour.start({ fly: true });
        setState('inside');
    }
});

// ---- pointer lock: the in-room hint follows it ----------------------------------------------

function lockPointer() {
    if (!LOCKABLE || document.pointerLockElement === panel) return;
    try {
        panel.requestPointerLock()?.catch?.(() => {});
    } catch {
        // refused; clicking the view inside the room asks again
    }
}

function unlockPointer() {
    if (document.pointerLockElement === panel) document.exitPointerLock();
}

// While the mouse is free, the iris closes in around the centred prompt (all CSS, keyed off
// .is-locked). Once it's taken, the iris opens to the frame's edges and a brief note says how to
// get the cursor back.
function updateLookHint() {
    clearTimeout(hintTimer);
    const locked = document.pointerLockElement === panel;
    panel.classList.toggle('is-locked', locked);
    const show = LOCKABLE && locked && panel.dataset.state === 'inside';
    lookHint.classList.toggle('is-visible', show);
    if (show) hintTimer = setTimeout(() => lookHint.classList.remove('is-visible'), 2600);
}

document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement === panel) panel.focus({ preventScroll: true });
    updateLookHint();
});
document.addEventListener('pointerlockerror', updateLookHint);

function hintFor(studio) {
    const n = studio?.heroes?.length ?? 0;
    if (!n) return HINT;
    const keys = n === 1 ? '1 for the hero view' : `1–${Math.min(n, 9)} hero views`;
    return coarse ? `${HINT} · tap the red point for hero views` : `${HINT} · ${keys}`;
}

// ---- hero views: numbered buttons that glide the camera to an authored pose -----------------

const heroNav = panel.querySelector('.heroes');
const heroMenu = IMMERSIVE ? new HeroMenu(heroNav, panel) : null;      // a phone folds them into one point

function renderHeroes(studio) {
    const heroes = studio.heroes ?? [];
    heroNav.hidden = heroes.length === 0;
    if (heroMenu) return heroMenu.render(heroes);
    heroNav.replaceChildren(...heroes.map((hero, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.hero = String(i);
        const n = String(i + 1).padStart(2, '0');
        btn.innerHTML = `<span class="hero-n">${n}</span>${hero.label ? `<span class="hero-label">${hero.label}</span>` : ''}`;
        btn.setAttribute('aria-label', hero.label ? `Hero view ${i + 1}: ${hero.label}` : `Hero view ${i + 1}`);
        return btn;
    }));
}

function goToHero(i) {
    const hero = room()?.heroes?.[i];
    if (!hero || !viewer || panel.dataset.state !== 'inside') return;
    viewer.flyTo(hero.pose);
    heroMenu?.mark(i);
    showCard(hero);
}

// ---- hero card: what a hero view is looking at. Opens on the fly-in, goes when the visitor
//      closes it, walks off, or the room changes. Copy is set as text, never as markup. -------

const card = panel.querySelector('.hero-card');
const ICONS = {
    speaker: '<svg viewBox="0 0 16 16"><rect x="3.5" y="1.5" width="9" height="13" rx="1.5"/><circle cx="8" cy="10" r="2.4"/><circle cx="8" cy="4.6" r=".9"/></svg>'
};

function showCard(hero) {
    if (!hero?.description) {
        hideCard();
        return;
    }
    card.querySelector('.hero-card-name').textContent = hero.label ?? '';
    card.querySelector('.hero-card-icon').innerHTML = ICONS[hero.icon] ?? '';
    const sub = card.querySelector('.hero-card-sub');
    sub.textContent = hero.caption ?? '';
    sub.hidden = !hero.caption;
    card.querySelector('.hero-card-desc').textContent = (IMMERSIVE && hero.brief) || hero.description;
    card.scrollTop = 0;
    card.classList.add('is-open');
    panel.classList.add('has-view-card');       // on a phone it takes the place of the numbered list
}

function hideCard() {
    card.classList.remove('is-open');
    panel.classList.remove('has-view-card');
}

// ---- rooms: a studio with several scanned spaces gets buttons to move between them ----------

const roomNav = panel.querySelector('.rooms');

function renderRooms() {
    const rooms = current?.rooms ?? [];
    roomNav.hidden = rooms.length < 2;
    roomNav.replaceChildren(...rooms.map((r, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.room = String(i);
        btn.textContent = r.name;
        btn.setAttribute('aria-pressed', String(i === roomIndex));
        return btn;
    }));
}

// like walking through a door: the gate drops over the view, the next scan loads behind it
// (the previous one released first) and the room opens behind the closed iris again
function switchRoom(i) {
    if (!current?.rooms?.[i] || (i === roomIndex && panel.dataset.state === 'inside')) return;
    loadToken++;
    unlockPointer();
    viewer?.unload();
    roomIndex = i;
    renderRooms();
    renderHeroes(room());
    tour.setScan(room(), doors());
    applyMode();
    bench?.onRoom(room());
    history.replaceState(null, '', hashFor(current));
    loadRoom();
}

function hashFor(studio) {
    const r = studio.rooms && roomIndex > 0 ? `/${studio.rooms[roomIndex].id}` : '';
    return `#studio-${studio.id}${r}`;
}

function showGate(studio) {
    renderRooms();
    renderHeroes(room(studio));
    const here = room(studio);
    gateKicker.textContent = here.roomName && roomIndex > 0 ? `${studio.name} · ${here.roomName}` : studio.name;
    gateLetter.textContent = studio.letter;
    const poster = here.poster ?? studio.poster;
    gateArt.classList.toggle('has-poster', !!poster);
    // Resolve against the page, not the stylesheet: a url() inside a custom property resolves
    // where var() is used (css/site.css), so a relative `splats/…` poster would 404 at css/splats/….
    gateArt.style.setProperty('--poster', poster ? `url("${new URL(poster, document.baseURI).href}")` : 'none');
    gateNote.textContent = studio.placeholder ? 'Placeholder room until the scan is delivered' : '';
    gate.disabled = false;
    gate.setAttribute('aria-label', `Enter ${studio.name}`);
    clearTimeout(coverTimer);
    if (supportsGraphics()) coverTimer = setTimeout(fetchAhead, COVER_MS, here);
    // every visit to a room starts on its tour, where it has one
    tour.setScan(here, doors(studio));
    wish = 'tour';
    setState('gate');
    applyMode();
}

function setProgress(fraction, phase) {
    if (phase === 'stream') {
        panel.dataset.phase = 'stream';
        loaderPct.textContent = 'Streaming detail';
        return;
    }
    panel.dataset.phase = 'download';
    const pct = Math.round(fraction * 100);
    loaderFill.style.transform = `scaleX(${fraction})`;
    loaderPct.textContent = `${pct}%`;
}

function supportsGraphics() {
    if ('gpu' in navigator) return true;
    try {
        return !!document.createElement('canvas').getContext('webgl2');
    } catch {
        return false;
    }
}

// ---- actions -------------------------------------------------------------------------------

function openStudio(studio, { scroll = false, updateHash = true, roomId = null } = {}) {
    const wantRoom = Math.max(0, studio.rooms?.findIndex((r) => r.id === roomId) ?? 0);
    const same = current?.id === studio.id && !win.hidden && wantRoom === roomIndex;
    if (!same) {
        loadToken++;
        unlockPointer();
        viewer?.unload();
        current = studio;
        roomIndex = wantRoom;
        for (const btn of labels.children) {
            btn.setAttribute('aria-pressed', String(btn.dataset.id === studio.id));
        }
        showGate(studio);
        bench?.onRoom(room());
        if (win.hidden) {
            win.hidden = false;
            win.classList.remove('is-open');
            void win.offsetWidth;   // restart the reveal animation
            win.classList.add('is-open');
        }
        if (updateHash) history.replaceState(null, '', hashFor(studio));
    }
    if (scroll) {
        const rect = win.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
            win.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
        }
    }
}

function enter() {
    if (!current || panel.dataset.state === 'loading' || panel.dataset.state === 'inside') return;

    if (!supportsGraphics()) {
        gateTitle.textContent = 'This browser can’t show 3D rooms';
        gateNote.textContent = 'The viewer needs WebGPU or WebGL2. Try a current version of Chrome, Edge, Safari or Firefox.';
        gate.disabled = true;
        setState('unsupported');
        return;
    }

    if (IMMERSIVE) setImmersive(true);
    loadRoom();
}

// loads room() into the window: from the gate on entry, or mid-visit when the room changes
async function loadRoom() {
    const studio = room();
    const token = ++loadToken;
    loaderLabel.textContent = `Loading ${studio.roomName ?? studio.name}`;
    setProgress(0, 'download');
    setState('loading');

    try {
        if (!viewer) {
            viewerPromise ??= viewerCode().then(({ Viewer }) =>
                Viewer.create(canvas, panel, { stick: panel.querySelector('.stick') }));
            viewer = await viewerPromise;
            viewer.setActive(true);
            viewer.setImmersive(panel.classList.contains('is-immersive'));
            viewer.onUserMove = () => { hideCard(); heroMenu?.mark(null); };
            tour.attach(viewer);
            tour.exposeHelpers();
            console.info(`Studio viewer: ${viewer.deviceType} renderer`);
            if (new URLSearchParams(location.search).has('debug')) window.viewer = viewer;
        }
        if (token !== loadToken) return;
        viewer.useLooks(mode === 'tour' && tour.hasLooks);
        tour.place(viewer, mode === 'tour');
        await viewer.load(studio, (fraction, phase) => {
            if (token === loadToken) setProgress(fraction, phase);
        });
        if (token !== loadToken) return;
        // the tour takes the camera before the controls come on; free roam has the walking rig
        if (mode === 'tour' && tourAvailable()) tour.start({ fly: false });
        else viewer.setRig('walk');
        setState('inside');
        panel.focus({ preventScroll: true });
    } catch (err) {
        if (token !== loadToken) return;
        console.error(err);
        unlockPointer();
        viewerPromise = viewer ? viewerPromise : null;
        gateTitle.textContent = 'Try again';
        gateNote.textContent = `This room didn’t load. ${err?.message ?? ''}`.trim();
        setState('error');
    }
}

function leave() {
    loadToken++;
    unlockPointer();
    viewer?.unload();
    if (document.fullscreenElement) document.exitFullscreen();
    setImmersive(false);
    showGate(current);
}

// The window becomes a fixed full-viewport layer. Where the Fullscreen API exists for elements
// (Android, iPad) it also hides the browser chrome; iPhone Safari keeps its bars.
function setImmersive(on) {
    if (on && !panel.classList.contains('is-immersive') && document.fullscreenEnabled && coarse) {
        panel.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
    }
    panel.classList.toggle('is-immersive', on);
    document.documentElement.classList.toggle('is-immersive', on);
    viewer?.setImmersive(on);
}

gate.addEventListener('click', enter);

panel.addEventListener('click', (e) => {
    const roomBtn = e.target.closest('[data-room]')?.dataset.room;
    if (roomBtn !== undefined) {
        switchRoom(Number(roomBtn));
        return;
    }
    const hero = e.target.closest('[data-hero]')?.dataset.hero;
    if (hero !== undefined) {
        goToHero(Number(hero));
        // take the mouse too, so the iris opens onto the flight rather than hiding it
        lockPointer();
        return;
    }
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'mode') setMode(mode === 'tour' ? 'roam' : 'tour');
    if (action === 'look') lockPointer();
    if (action === 'close-card' || (IMMERSIVE && e.target.closest('.hero-card'))) hideCard();
    if (action === 'reset') {
        hideCard();
        viewer?.resetView();
    }
    if (action === 'leave') leave();
    if (action === 'fullscreen') {
        if (document.fullscreenElement) document.exitFullscreen();
        else panel.requestFullscreen?.().catch(() => {});
    }
});

// number keys jump to hero views, and keep working while the mouse is locked
panel.addEventListener('keydown', (e) => {
    if (panel.dataset.state === 'inside' && mode === 'tour') {
        tour.key(e);
        return;
    }
    const m = e.code.match(/^(?:Digit|Numpad)([1-9])$/);
    if (!m || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!room()?.heroes?.[Number(m[1]) - 1]) return;
    e.preventDefault();
    goToHero(Number(m[1]) - 1);
});

if (!document.fullscreenEnabled) fullscreenBtn.hidden = true;
document.addEventListener('fullscreenchange', () => {
    fullscreenBtn.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
    if (panel.dataset.state === 'inside') panel.focus({ preventScroll: true });
});

// ---- deep links: #studio-e opens that studio's window, #studio-c/booth a room in it (both still
//      wait for a click) --------------------------------------------------------------------

function fromHash() {
    const m = location.hash.match(/^#studio-([a-z0-9]+)(?:\/([a-z0-9-]+))?$/i);
    const studio = STUDIOS.find((s) => s.id === m?.[1]?.toLowerCase());
    if (studio) openStudio(studio, { updateHash: false, roomId: m[2]?.toLowerCase() ?? null });
}
window.addEventListener('hashchange', fromHash);
fromHash();

// ---- ?author: the pose bench ----------------------------------------------
/* Build-gated the way a page with no build step can be: the module lives OUTSIDE
   public/, so `vite build` never copies it into dist/ and the dynamic import
   below 404s anywhere but `npm run dev` — which is where poses are authored.
   Without ?author nothing is fetched at all. See authoring/pose-bench.js. */
if (new URLSearchParams(location.search).has('author')) {
    import('../authoring/pose-bench.js').then(({ mountPoseBench }) => {
        bench = mountPoseBench({
            panel,
            getViewer: () => viewer,
            getRoom: () => room(),
            /* The draft is written onto the LIVE record, so the window's own hero
               buttons, the 1-9 keys and the hero cards exercise what is being
               authored rather than what shipped. */
            applyDraft: (draft) => {
                const rec = liveRecord();
                if (!rec) return;
                rec.start = draft.start;
                rec.fov = draft.fov;
                rec.heroes = draft.heroes.filter((h) => h.pose);
                viewer?.setHome(draft.start);
                renderHeroes(room());
                if (panel.dataset.state === 'inside') caption.textContent = hintFor(room());
            },
        });
    }).catch(() => {
        console.info('Studio viewer: ?author — the pose bench is a dev-only tool and is not part of this build. Run `npm run dev`.');
    });
}
