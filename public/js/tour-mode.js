// The Elegance tour, as a layer of the studio window: the scan on the left two thirds of the
// frame, its points down the right one.
//
// This owns the rail, the cards, the play run and which point the camera is on. The window
// (main.js) owns the states the panel moves through and the Free roam switch; the camera is
// tour-controls.js, reached through the viewer's `tour` rig. Everything it knows about a room
// comes from that room's `tour` block in studios.js -- there is no studio named anywhere below.
//
// Two numbers are load-bearing:
//   RAIL   the fraction of the frame the rail covers. Points are authored on the whole frame; the
//          picture is slid across until the point's subject, its pivot, is in the middle of the two
//          thirds beside the rail (see _frame). tour.css holds the same number as --rail.
//   DWELL  how long the play run holds each point once it has ARRIVED, so a visitor gets 7-10
//          seconds of looking at a thing, not 7-10 seconds minus the flight to reach it.

import { FLY_SECONDS } from './tour-controls.js';
import { Plate, plateKey } from './plates.js';
import { PLATES } from './plates-data.js';

const LIVE_ONLY = new URLSearchParams(location.search).get('plates') === '0';       // draw everything, to compare

const RAIL = 1 / 3;
const UNFRAME_SECONDS = 1.1;         // about as long as the rail takes to go
// Where in the frame the subject of a point belongs, as a fraction of the half-width from the centre: the
// middle of what the rail leaves. A pose with no pivot of its own was authored to have it there already.
const AIM = -RAIL;
// The view beside the rail is narrower than the one a point was composed in, so the point is seen from a
// little wider: this much more of the room across the frame.
const WIDER = 1.15;
const DWELL = 8500;
const RING_R = 16.5;                 // matches the circle in index.html
const RING_C = 2 * Math.PI * RING_R;
const BUSY_RETRY = 1200;             // the run waits this long rather than pulling a view away mid-drag
const TURN = 180;                    // one phone card fading before the next is written, as in css/phone.css
const ARRIVE = { fly: FLY_SECONDS, rack: 1.1, from: 'far' };

// A room's authored points (tour-points.js) as its `tour` block. They stand in for any tour the room's own
// entry carries. A point drafted from one of the room's hero views names it, and takes its words from there,
// so the copy on the site is written once.
export function withAuthored(scan, authored) {
    if (!authored?.points?.length) return scan;
    const heroes = scan.heroes ?? [];
    const points = authored.points.map((p) => {
        const hero = p.hero === undefined ? null : heroes.find((h) => h.label === p.hero) ?? heroes[p.hero];
        return hero ? { caption: hero.caption, blurb: hero.description, brief: hero.brief, ...p } : p;
    });
    return { ...scan, tour: { title: authored.title, points } };
}

// does this point ask for more than the scan as it is?
const looked = (point, scan) => (point.lens !== false && !!(point.lens || scan?.tour?.lens)) || !!point.light || !!Object.keys(point.grade ?? {}).length;

export class TourLayer {
    scan = null;
    points = [];
    doors = [];           // the studio's other rooms, at the foot of the rail
    active = -1;          // the point the camera is on, or heading for
    open = false;         // is that point's card open
    playing = false;
    live = false;         // the tour has the camera: inside the room, in tour mode
    viewer = null;
    controls = null;
    _dwell = 0;
    _follow = 0;
    _plates = [];         // per point: undefined until asked for, null for none

    // `onRoom(i)`: the visitor chose another room of this studio from the rail
    // `phone`: the full-screen touch layout (css/phone.css), where a card takes the list's place
    constructor(panel, { onRoom, phone = false } = {}) {
        this.panel = panel;
        this.phone = phone;
        this.rail = panel.querySelector('.tour-rail');
        this.list = panel.querySelector('.tour-points');
        this.titleEl = panel.querySelector('.tour-title');
        this.playBtn = panel.querySelector('.tour-play');
        this.playArc = this.playBtn.querySelector('.tour-play-arc');
        this.panel.style.setProperty('--rail', `${RAIL * 100}%`);
        if (phone) this._buildSheet();

        this.playBtn.addEventListener('click', () => (this.playing ? this.pause() : this.play()));
        this.list.addEventListener('click', (e) => {
            const door = e.target.closest('[data-door]')?.dataset.door;
            if (door !== undefined) {
                onRoom?.(Number(door));
                return;
            }
            const i = e.target.closest('[data-point]')?.dataset.point;
            if (i === undefined) return;
            this.toggleCard(Number(i));
            if (this.phone && this.panel.classList.contains('has-card')) this.sheet.focus({ preventScroll: true });
            // a point asked for by hand keeps the run going from there rather than ending it
            if (this.playing && this.controls && !this.controls.flying) this._startDwell();
        });
    }

    get available() {
        return this.points.length > 0;
    }

    get hint() {
        return 'Drag to turn the piece · wheel to come closer · 1–9 for a point · Space plays the tour';
    }

    // some point of this room is shot through a lens, a light or a grade
    get hasLooks() {
        return this.points.some((p) => looked(p, this.scan));
    }

    // The scan the window is showing, or null; renders its rail (empty without a tour block). `doors` are
    // the studio's other rooms, [{ index, name }]: a vocal booth is one of its studio's hero points, and
    // choosing it goes in.
    setScan(scan, doors = []) {
        this.scan = scan;
        this.doors = doors;
        this.points = scan?.tour?.points ?? [];
        this.reset();
        for (const p of this._plates) p?.close();
        this._plates = [];
        this._render();
    }

    // ---- pre-rendered rests, see plates.js ----------------------------------------------------

    // the plate of point i, or null; asking for one starts its download. They were taken in the desktop's framing,
    // of the desktop's scan, so a phone has none
    _plate(i) {
        if (LIVE_ONLY || this.phone || !Plate.possible) return null;
        if (this._plates[i] === undefined) {
            const url = PLATES[this.scan.src]?.[plateKey(this.scan, this.points[i], [RAIL, WIDER])];
            this._plates[i] = url && looked(this.points[i], this.scan) ? new Plate(url) : null;
        }
        return this._plates[i];
    }

    // The others, one after another in the order a visitor is likely to want them, once the room is in and the
    // point they are on has its own.
    async _stock() {
        const scan = this.scan, from = this.active;
        await this._plates[from]?.settled;
        for (let k = 1; k < this.points.length; k++) {
            if (this.scan !== scan || !this.live) return;
            await this._plate((from + k) % this.points.length)?.settled;
        }
    }

    // the viewer exists only after the first click into a room
    attach(viewer) {
        if (this.viewer === viewer) return;
        this.viewer = viewer;
        this.controls = viewer.rigs.tour;
        this.controls.defaultAim = AIM;
        this.controls.onArrive = () => {
            if (!this.live) return;
            this._focus();
            if (this.playing) this._startDwell();
        };
    }

    // The window is about to show a room in this mode: where its picture belongs, before the first frame
    // of it streams in.
    place(viewer, touring) {
        const point = touring && this.points[Math.max(this.active, 0)];
        viewer.setShift(point ? this._frame(point, viewer).shift : 0);
    }

    // A point as the window shows it, beside the rail: its pose, seen a little wider, and how far the picture
    // slides across to bring its subject to the middle. The authored pose and arc are left alone. A phone has no
    // rail to keep clear of, and frames a point for its own shape of screen (phoneFov in phone.js).
    _frame(point, viewer = this.viewer) {
        const { pose, orbit } = point, fov = pose.fov ?? this.scan.fov ?? 90;
        if (this.phone || !orbit?.pivot) return { pose, shift: 0 };
        const wide = (360 / Math.PI) * Math.atan(Math.tan((fov * Math.PI) / 360) * WIDER);
        return { pose: { ...pose, fov: wide }, shift: AIM - viewer.across(pose, orbit.pivot, wide) };
    }

    // Take the camera. On entry the opening framing IS point one, so the tour starts where the
    // room does: no flight, just the lock engaging and the first card opening. Coming back from
    // free roam, it flies back to the point it was on.
    start({ fly = false } = {}) {
        if (!this.available || !this.viewer) return;
        this.viewer.useLooks(this.hasLooks);
        this.viewer.setRig('tour');
        this.live = true;
        this.select(Math.max(this.active, 0), { fly });
        this._stock();
    }

    // Hand the camera back (free roam, or leaving the room). The point is remembered.
    stop() {
        this.pause();
        if (this.live) {
            this.viewer?.setShot(null);
            // free roam has no rail to keep clear of: back to the framing the point was composed in
            const fov = this.points[this.active]?.pose.fov;
            this.viewer?.setShift(0, UNFRAME_SECONDS);
            if (fov && !this.phone) this.viewer?.setFov(fov, { animate: true, seconds: UNFRAME_SECONDS });
        }
        this.live = false;
    }

    reset() {
        this.stop();
        this.active = -1;
        this.open = false;
        this._paint();
    }

    // ---- moving between points ---------------------------------------------------------------

    select(i, { fly = true } = {}) {
        const point = this.points[i];
        if (!point || !this.live) return;
        if (i !== this.active) this._plates[this.active]?.rest();
        this.active = i;
        this.open = true;
        const plate = this._plate(i);
        plate?.settled.then(() => { if (this.active === i && this.live) plate.warm(); });
        // the arc, the sway and the zoom band arrive with the framing they belong to; the fov
        // resolves the aim into an angle, so the pivot lands on the subject and not beside it
        this.controls.arm(point.orbit, point.pose.fov ?? this.scan.fov ?? 90);
        const { pose, shift } = this._frame(point);
        if (fly) {
            this._ring(0);
            // the lens stops down for the move and racks onto the subject when the camera lands: a defocus
            // computed for the last point's subject would smear the whole flight. The light and the grade
            // go over to this point's on the way
            const over = point.arrive?.fly ?? ARRIVE.fly, at = this.controls.subject;
            this.viewer.flyTo(pose, over);
            this.viewer.setShift(shift, over);
            this.viewer.setShot(this.shotFor(point), { over, at, to: this.controls.pivot });
        } else {
            this.viewer.jumpTo(pose);
            this.viewer.setShift(shift);
            this._focus({ entry: true });
            if (this.playing) this._startDwell();
        }
        this._paint();
    }

    // ---- synthetic recapture: how a point is photographed -------------------------------------
    // Per point, all optional, all authored in Hero Studio (authoring/hero-studio):
    //   lens    { fNumber, isolation, band, focus, unitsPerMetre, highlights, blades, squeeze, lensMm }
    //           `tour.lens` is the room's default, a point's own is laid over it, and `lens: false`
    //           shoots that point all-sharp. `focus` is a depth along the camera's axis at the
    //           authored framing; left out, it is the pivot's.
    //   light   { room, pool, soft, lift, warmth }: the room's level away from the pivot, how far the
    //           pool of light reaches (metres), its edge, the gain inside it, its warmth
    //   grade   the film look, see NEUTRAL in look.js; only what is not zero
    //   arrive  { fly, rack, from }: seconds in flight, seconds for the focus to land, and whether it
    //           comes from 'far', from 'near' or stands 'still'
    shotFor(point) {
        if (!point || !looked(point, this.scan)) return null;
        const pivot = point.orbit?.pivot ?? this.controls.pivot;
        const base = this.scan.tour.lens, own = point.lens;
        const lens = own === false || (!own && !base) ? null : { band: 0.2, ...base, ...own };
        const unitsPerMetre = lens?.unitsPerMetre ?? point.unitsPerMetre ?? this.scan.unitsPerMetre ?? 1;
        if (lens && lens.focus !== undefined) {
            // authored as a depth from the authored place; kept as a distance from the pivot, so the
            // focus stays on the subject when the visitor comes closer
            const { position: p, target: t } = point.pose, f = t.map((v, k) => v - p[k]), n = Math.hypot(...f);
            lens.focusShift = lens.focus - pivot.reduce((s, v, k) => s + (v - p[k]) * f[k], 0) / n;
        }
        // the opening is sized for the authored window, whatever shape the phone's picture is
        if (lens && this.phone) lens.lensMm ??= 12 / (0.75 * Math.tan(((point.pose.fov ?? this.scan.fov ?? 90) * Math.PI) / 360));
        const { rack, from } = { ...ARRIVE, ...point.arrive };
        return { pivot, unitsPerMetre, lens, light: point.light ?? null, grade: point.grade ?? null, rack, from, plate: this._plate(this.points.indexOf(point)) };
    }

    _focus(opts) {
        this.viewer.setShot(this.shotFor(this.points[this.active]), opts);
    }

    // the card is the only thing a second click on the point you are already on toggles -- the
    // camera has nowhere to go, and flying it back to where it already is would read as a stutter
    toggleCard(i) {
        if (i === this.active) {
            this.open = !this.open;
            this._paint();
        } else {
            this.select(i);
        }
    }

    // keys while the tour has the camera; true if the key was the tour's
    key(e) {
        if (!this.live || e.metaKey || e.ctrlKey || e.altKey) return false;
        const digit = e.code.match(/^(?:Digit|Numpad)([1-9])$/);
        if (digit && this.points[Number(digit[1]) - 1]) {
            this.select(Number(digit[1]) - 1);
        } else if (e.code === 'Space') {
            this.playing ? this.pause() : this.play();
        } else if (e.code === 'ArrowDown' || e.code === 'ArrowRight') {
            this.select(Math.min(this.active + 1, this.points.length - 1));
        } else if (e.code === 'ArrowUp' || e.code === 'ArrowLeft') {
            this.select(Math.max(this.active - 1, 0));
        } else if (e.code === 'Escape' && this.open) {
            this.open = false;
            this._paint();
        } else {
            return false;
        }
        e.preventDefault();
        return true;
    }

    // ---- the play run ------------------------------------------------------------------------

    play() {
        if (!this.live) return;
        this.playing = true;
        this.playBtn.classList.add('is-playing');
        this.playBtn.setAttribute('aria-label', 'Pause the tour');
        if (this.active < 0) this.select(0);
        else if (!this.controls.flying) this._startDwell();
    }

    pause() {
        this.playing = false;
        clearTimeout(this._dwell);
        this._ring(0);
        this.playBtn.classList.remove('is-playing');
        this.playBtn.setAttribute('aria-label', 'Play the tour');
    }

    _startDwell() {
        clearTimeout(this._dwell);
        this._ring(DWELL);
        this._dwell = setTimeout(() => this._advance(), DWELL);
    }

    _advance() {
        if (!this.playing) return;
        // never pull the view out from under a hand that is on it; come back when it lets go
        if (this.controls.grabbed) {
            this._dwell = setTimeout(() => this._advance(), BUSY_RETRY);
            return;
        }
        if (this.active >= this.points.length - 1) {
            this.pause();
            return;
        }
        this.select(this.active + 1);
    }

    // The dwell clock, drawn as the play button's own ring. Driven by one CSS transition rather
    // than a frame loop: it costs nothing, and it cannot drift away from the timeout beside it.
    _ring(ms) {
        const { playBtn, playArc } = this;
        playBtn.style.setProperty('--circumference', RING_C.toFixed(2));
        playArc.style.transition = 'none';
        playArc.style.strokeDashoffset = RING_C.toFixed(2);
        if (!ms) {
            playBtn.classList.remove('is-counting');
            return;
        }
        playBtn.classList.add('is-counting');
        void playArc.getBoundingClientRect();   // commit the reset before the fill starts
        playArc.style.transition = `stroke-dashoffset ${ms}ms linear`;
        playArc.style.strokeDashoffset = '0';
    }

    // ---- the rail ----------------------------------------------------------------------------
    // Copy is written as TEXT, never as markup: a studio's own words are data, not a template.

    _render() {
        this.titleEl.textContent = this.scan?.tour?.title ?? 'Tour';
        this.list.replaceChildren(...this.points.map((point, i) => {
            const li = document.createElement('li');
            li.className = 'tour-point';

            const node = document.createElement('button');
            node.type = 'button';
            node.className = 'tour-node';
            node.dataset.point = String(i);
            const dot = document.createElement('span');
            dot.className = 'tour-dot';
            const name = document.createElement('span');
            name.className = 'tour-name';
            name.textContent = point.label ?? `Point ${i + 1}`;
            node.append(dot, name);

            const card = document.createElement('div');
            card.className = 'tour-card';
            const inner = document.createElement('div');
            inner.className = 'tour-card-inner';
            const body = this._cardBody(point);

            li.append(node);
            // a point with nothing written for it has no card to open, rather than an empty one
            if (body.childElementCount && !this.phone) {
                inner.appendChild(body);
                card.appendChild(inner);
                li.append(card);
            }
            return li;
        }), ...(this.points.length ? this.doors : []).map(({ index, name }) => {
            const li = document.createElement('li');
            li.className = 'tour-point tour-door';
            const node = document.createElement('button');
            node.type = 'button';
            node.className = 'tour-node';
            node.dataset.door = String(index);
            const dot = document.createElement('span');
            dot.className = 'tour-dot';
            const text = document.createElement('span');
            text.className = 'tour-name';
            text.textContent = name;
            node.append(dot, text);
            node.setAttribute('aria-label', `Go into the ${name.toLowerCase()}`);
            li.append(node);
            return li;
        }));
    }

    // what is written for a point; empty when nothing is
    _cardBody(point) {
        const body = document.createElement('div');
        body.className = 'tour-card-body';
        if (point.caption) {
            const caption = document.createElement('p');
            caption.className = 'tour-card-caption';
            caption.textContent = point.caption;
            body.appendChild(caption);
        }
        if (point.blurb) {
            const blurb = document.createElement('p');
            blurb.className = 'tour-card-blurb';
            blurb.textContent = (this.phone && point.brief) || point.blurb;
            body.appendChild(blurb);
        }
        if (point.specs?.length) {
            const specs = document.createElement('dl');
            specs.className = 'tour-card-specs';
            for (const row of point.specs) {
                const dt = document.createElement('dt');
                dt.textContent = row.label;
                const dd = document.createElement('dd');
                dd.textContent = row.value;
                specs.append(dt, dd);
            }
            body.appendChild(specs);
        }
        return body;
    }

    // ---- the card on a phone -----------------------------------------------------------------
    // There a card takes the list's own place in the corner, and gives it back when the card or its x is
    // tapped. Neither touches the camera: the visitor stays on the point, look and all, until they choose
    // another. A point with nothing written for it has no card, so the list stays.

    _buildSheet() {
        const sheet = this.sheet = document.createElement('section');
        sheet.className = 'tour-sheet';
        sheet.tabIndex = -1;
        sheet.addEventListener('click', () => {
            if (this.playing) this.pause();         // the run would fly on; closing a card means staying here
            this.open = false;
            this._paint();
            this.list.querySelector('[aria-current]')?.focus({ preventScroll: true });
        });
        this.rail.append(sheet);
    }

    _fillSheet(point) {
        const title = document.createElement('h3');
        title.className = 'tour-sheet-title';
        title.textContent = point.label ?? '';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'tour-sheet-close';
        close.setAttribute('aria-label', 'Close and show the list of points');
        close.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>';
        this.sheet.replaceChildren(title, close, this._cardBody(point));
        this.sheet.setAttribute('aria-label', point.label ?? '');
        this.sheet.scrollTop = 0;
        this._written = point;
    }

    _paintSheet() {
        const point = this.open ? this.points[this.active] : null, was = this.panel.classList.contains('has-card');
        const show = !!point && !!(point.caption || point.blurb || point.specs?.length);
        clearTimeout(this._turn);
        this.sheet.classList.remove('is-turning');
        this.panel.classList.toggle('has-card', show);
        if (!show || this._written === point) return;
        if (!was) {
            this._fillSheet(point);
            return;
        }
        // one card gives way to the next, as the play run moves on
        this.sheet.classList.add('is-turning');
        this._turn = setTimeout(() => {
            this._fillSheet(point);
            this.sheet.classList.remove('is-turning');
        }, TURN);
    }

    _paint() {
        [...this.list.children].forEach((li, i) => {
            const isActive = i === this.active;
            li.classList.toggle('is-active', isActive);
            li.classList.toggle('is-open', isActive && this.open);
            li.classList.toggle('is-seen', i < this.active);
            const node = li.querySelector('.tour-node');
            if (li.querySelector('.tour-card')) node.setAttribute('aria-expanded', String(isActive && this.open));
            if (isActive) node.setAttribute('aria-current', 'true');
            else node.removeAttribute('aria-current');
        });
        if (this.phone) this._paintSheet();
        this._followOpen();
    }

    // On a short window the rail runs out of room before the points do, and a card that opens
    // below the fold is a card nobody reads. Wait for the respacing to finish -- scrolling to a row
    // that is still growing lands on the wrong place -- then bring the open point into the rail.
    _followOpen() {
        clearTimeout(this._follow);
        const open = this.list.querySelector(this.phone ? '.tour-point.is-active' : '.tour-point.is-open');
        if (!open) return;
        this._follow = setTimeout(() => {
            if (open.isConnected && (this.phone || open.classList.contains('is-open'))) {
                open.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
        }, 680);
    }

    // ---- authoring ---------------------------------------------------------------------------
    // The one number a tour point cannot be eyeballed is `orbit.radius`: how far ahead the thing
    // being shown actually is. __tourRadii() casts a ray from every point's pose along the line its
    // pivot will sit on, collects the splat centres within ~2 degrees of it and takes the median
    // distance. __tourPoint() prints the point you are standing in, radius included.
    exposeHelpers() {
        const fmt = (v) => `[${v.join(', ')}]`;
        // __lens({ fNumber: 1.4, isolation: 16 }) tries a setting on the point you are on, live; __lens()
        // says how the point is being shot now. Hero Studio is where a look is made: this is for a check.
        window.__lens = (patch) => {
            const point = this.points[this.active];
            if (!point) return null;
            if (patch) {
                point.lens = { ...(point.lens || {}), ...patch };
                this._focus({ snap: true });
            }
            const shot = this.shotFor(point);
            console.log(shot, this.viewer.recapture.state);
            return shot;
        };
        // what a plate of the point you are on would be filed under (asked by the tool that renders them)
        window.__plateKey = () => ({ src: this.scan.src, key: plateKey(this.scan, this.points[this.active], [RAIL, WIDER]) });
        window.__tourPoint = () => {
            const pose = this.viewer.getPose();
            pose.fov = Math.round(this.viewer.fov);
            const radius = this.controls.radius;
            console.log([
                `{`,
                `    label: '${this.points[this.active]?.label ?? 'New point'}',`,
                `    pose: { position: ${fmt(pose.position)}, target: ${fmt(pose.target)}, fov: ${pose.fov} },`,
                `    orbit: { radius: ${radius} }`,
                `}`
            ].join('\n'));
            return { pose, orbit: { radius } };
        };

        const PICK_TAN = 0.035;
        window.__tourRadii = () => {
            const viewer = this.viewer;
            const centres = viewer?.asset?.resource?._centers;
            if (!centres?.length) {
                console.warn('__tourRadii: this build of PlayCanvas keeps no splat centre buffer on the '
                    + 'asset (a streamed LOD tree has none) — measure offline with the pipeline\'s scripts/tour_radii.mjs.');
                return null;
            }
            const m = viewer.entity.getWorldTransform().data;
            const world = new Float32Array(centres.length);
            for (let i = 0; i < centres.length; i += 3) {
                const x = centres[i], y = centres[i + 1], z = centres[i + 2];
                world[i]     = m[0] * x + m[4] * y + m[8]  * z + m[12];
                world[i + 1] = m[1] * x + m[5] * y + m[9]  * z + m[13];
                world[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
            }
            const rows = this.points.map((p) => {
                const [ox, oy, oz] = p.pose.position;
                const fov = p.pose.fov ?? this.scan.fov ?? 90;
                const aim = p.orbit?.aim ?? AIM;
                const tx = p.pose.target[0] - ox, ty = p.pose.target[1] - oy, tz = p.pose.target[2] - oz;
                const yaw = Math.atan2(-tx, -tz) - Math.atan(aim * Math.tan((fov * Math.PI) / 360));
                const pitch = Math.atan2(ty, Math.hypot(tx, tz));
                const cp = Math.cos(pitch);
                const dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp;
                const hits = [];
                for (let i = 0; i < world.length; i += 3) {
                    const wx = world[i] - ox, wy = world[i + 1] - oy, wz = world[i + 2] - oz;
                    const t = wx * dx + wy * dy + wz * dz;
                    if (t < 0.05) continue;
                    const perp2 = wx * wx + wy * wy + wz * wz - t * t;
                    if (perp2 < PICK_TAN * PICK_TAN * t * t) hits.push(t);
                }
                hits.sort((a, b) => a - b);
                const radius = hits.length ? Math.round(hits[hits.length >> 1] * 1000) / 1000 : null;
                return { label: p.label, radius, centres: hits.length };
            });
            rows.forEach((r) => console.log(r.radius === null
                ? `${r.label}: nothing in the cone — the aim may be off the piece`
                : `${r.label}: orbit: { radius: ${r.radius} }   (${r.centres} centres)`));
            return rows;
        };
    }
}
