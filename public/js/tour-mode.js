// The Elegance tour, as a layer of the studio window: the scan on the left two thirds of the
// frame, its points down the right one.
//
// This owns the rail, the cards, the play run and which point the camera is on. The window
// (main.js) owns the states the panel moves through and the Free roam switch; the camera is
// tour-controls.js, reached through the viewer's `tour` rig. Everything it knows about a room
// comes from that room's `tour` block in studios.js -- there is no studio named anywhere below.
//
// Two numbers are load-bearing:
//   RAIL   the fraction of the frame the rail covers. The tour poses are authored with that third
//          left clear on the right, so the subject sits in the middle of the two thirds beside it,
//          which makes the orbit aim exactly -RAIL. tour.css holds the same number as --rail.
//   DWELL  how long the play run holds each point once it has ARRIVED, so a visitor gets 7-10
//          seconds of looking at a thing, not 7-10 seconds minus the flight to reach it.

import { FLY_SECONDS } from './tour-controls.js';

const RAIL = 1 / 3;
// Where in the frame the subject of a point sits, as a fraction of the half-width from the centre.
// It is only ever the ORBIT PIVOT: the framing is the pose's, whatever this says.
const AIM = -RAIL;
const DWELL = 8500;
const RING_R = 16.5;                 // matches the circle in index.html
const RING_C = 2 * Math.PI * RING_R;
const BUSY_RETRY = 1200;             // the run waits this long rather than pulling a view away mid-drag

export class TourLayer {
    scan = null;
    points = [];
    active = -1;          // the point the camera is on, or heading for
    open = false;         // is that point's card open
    playing = false;
    live = false;         // the tour has the camera: inside the room, in tour mode
    viewer = null;
    controls = null;
    _dwell = 0;
    _follow = 0;

    constructor(panel) {
        this.panel = panel;
        this.rail = panel.querySelector('.tour-rail');
        this.list = panel.querySelector('.tour-points');
        this.titleEl = panel.querySelector('.tour-title');
        this.playBtn = panel.querySelector('.tour-play');
        this.playArc = this.playBtn.querySelector('.tour-play-arc');
        this.panel.style.setProperty('--rail', `${RAIL * 100}%`);

        this.playBtn.addEventListener('click', () => (this.playing ? this.pause() : this.play()));
        this.list.addEventListener('click', (e) => {
            const i = e.target.closest('[data-point]')?.dataset.point;
            if (i === undefined) return;
            this.toggleCard(Number(i));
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

    // the scan the window is showing, or null; renders its rail (empty without a tour block)
    setScan(scan) {
        this.scan = scan;
        this.points = scan?.tour?.points ?? [];
        this.reset();
        this._render();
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

    // Take the camera. On entry the opening framing IS point one, so the tour starts where the
    // room does: no flight, just the lock engaging and the first card opening. Coming back from
    // free roam, it flies back to the point it was on.
    start({ fly = false } = {}) {
        if (!this.available || !this.viewer) return;
        this.viewer.setRig('tour');
        this.live = true;
        this.select(Math.max(this.active, 0), { fly });
    }

    // Hand the camera back (free roam, or leaving the room). The point is remembered.
    stop() {
        this.pause();
        if (this.live) this.viewer?.setLens(null);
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
        this.active = i;
        this.open = true;
        // the arc, the sway and the zoom band arrive with the framing they belong to; the fov
        // resolves the aim into an angle, so the pivot lands on the subject and not beside it
        this.controls.arm(point.orbit, point.pose.fov ?? this.scan.fov ?? 90);
        if (fly) {
            this._ring(0);
            // the lens stops down for the move and racks onto the subject when the camera lands:
            // a defocus computed for the last point's subject would smear the whole flight
            this.viewer.setLens(null);
            this.viewer.flyTo(point.pose, FLY_SECONDS);
        } else {
            this.viewer.jumpTo(point.pose);
            this._focus();
            if (this.playing) this._startDwell();
        }
        this._paint();
    }

    // ---- synthetic recapture: the lens a point is shot through --------------------------------
    // `tour.lens` is the room's default, a point's own `lens` is laid over it, and `lens: false`
    // shoots that point all-sharp. Focus defaults to the point's measured orbit radius, which is
    // already the distance to its subject along the aim. `unitsPerMetre` converts the scene's units
    // for the aperture maths (see dof.js); a metric room leaves it at 1.
    lensFor(point) {
        if (!point || point.lens === false || (!point.lens && !this.scan?.tour?.lens)) return null;
        const lens = { ...(this.scan.tour.lens ?? {}), ...(point.lens ?? {}) };
        return {
            fNumber: lens.fNumber ?? 2,
            isolation: lens.isolation ?? 8,
            band: lens.band ?? 0.2,
            focus: lens.focus ?? point.orbit?.radius ?? 1,
            unitsPerMetre: lens.unitsPerMetre ?? this.scan.unitsPerMetre ?? 1,
            lensMm: lens.lensMm ?? null
        };
    }

    _focus() {
        this.viewer.setLens(this.lensFor(this.points[this.active]));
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
            node.setAttribute('aria-expanded', 'false');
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
            const body = document.createElement('div');
            body.className = 'tour-card-body';

            if (point.blurb) {
                const blurb = document.createElement('p');
                blurb.className = 'tour-card-blurb';
                blurb.textContent = point.blurb;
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

            inner.appendChild(body);
            card.appendChild(inner);
            li.append(node, card);
            return li;
        }));
    }

    _paint() {
        [...this.list.children].forEach((li, i) => {
            const isActive = i === this.active;
            li.classList.toggle('is-active', isActive);
            li.classList.toggle('is-open', isActive && this.open);
            li.classList.toggle('is-seen', i < this.active);
            const node = li.querySelector('.tour-node');
            node.setAttribute('aria-expanded', String(isActive && this.open));
            if (isActive) node.setAttribute('aria-current', 'true');
            else node.removeAttribute('aria-current');
        });
        this._followOpen();
    }

    // On a short window the rail runs out of room before the points do, and a card that opens
    // below the fold is a card nobody reads. Wait for the respacing to finish -- scrolling to a row
    // that is still growing lands on the wrong place -- then bring the open point into the rail.
    _followOpen() {
        clearTimeout(this._follow);
        const open = this.list.querySelector('.tour-point.is-open');
        if (!open) return;
        this._follow = setTimeout(() => {
            if (open.isConnected && open.classList.contains('is-open')) {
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
        // __lens({ fNumber: 1.4, isolation: 16 }) tries a setting on the point you are on, live;
        // __lens() prints what it is now, paste-ready for that point's `lens`
        window.__lens = (patch) => {
            const point = this.points[this.active];
            if (patch) {
                point.lens = { ...(point.lens || {}), ...patch };
                this._focus();
            }
            const lens = this.lensFor(point);
            console.log(lens ? `lens: { ${lens.lensMm ? `lensMm: ${lens.lensMm}, ` : ''}fNumber: ${lens.fNumber}, isolation: ${lens.isolation}, band: ${lens.band}, focus: ${lens.focus} }   (framing ~${Math.round(this.viewer.dof.lensMm())} mm, ${this.viewer.dof.state})` : 'lens: false');
            return lens;
        };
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
