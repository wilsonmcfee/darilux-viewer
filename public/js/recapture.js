// Synthetic recapture: a tour point is not only framed, it is PHOTOGRAPHED. This takes the picture the
// scan makes and shoots it again through the lens, the light and the film look authored for the point the
// camera is on (authoring/hero-studio), and it does nothing at all anywhere else.
//
// WHAT PLAYS IS WHAT WAS AUTHORED. lens.js and look.js are the files Hero Studio itself runs, and the
// arrival is timed the way its "Play arrival" times it: the iris is shut for the flight, then opens over
// `rack` seconds while the focus travels onto the subject, and the light and the grade come up with it. On
// the way out the iris closes again before the camera has gone far, so no flight is seen through a lens
// focused on something the camera has left.
//
// HOW A FRAME IS MADE. While a look is open this owns the drawing: the engine's own render loop is off, and
// each frame here is the scan drawn n times, once from each of n points on the lens, averaged and graded
// onto a second canvas over the first. n is however many the visitor's machine can carry (1 to 7, see
// _pace), and with the camera at rest the picture develops to SETTLED samples and then costs nothing until
// something moves. With no look open the second canvas is hidden, the engine draws as it always has, and
// the lens is skipped for every splat.
//
// WITHOUT THE SECOND CANVAS (no WebGL2 left for it) the lens still works, as one soft sample drawn straight
// to the scan's canvas; only the grade is lost.

import { Lens, apertureTan, aperturePoints, mmFromVfov } from './lens.js';
import { Darkroom, NEUTRAL } from './look.js';
import * as pc from 'playcanvas';

const DEG = Math.PI / 180;
const CLOSE_SECONDS = 0.45;              // the iris on the way out
const SETTLED = 96;                      // samples in a picture nobody is moving
const DEVELOP_AFTER = 0.16;              // seconds of stillness before it starts to develop
const FIRST_PRINT = 14;                  // the first handful of samples is lopsided; not shown
const MOST = 7;                          // samples in a moving frame, at best
// The lens is authored in a 4:3 window. Its focal length is read off that shape whatever the window's is,
// so full screen shows more or less of the same picture and never a different depth of field.
const AUTHORED_ASPECT = 4 / 3;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const LENS = { fNumber: 2, isolation: 8, band: 0.12, focusShift: 0, lensMm: null, highlights: 0.4, blades: 0, squeeze: 1 };
const LIGHT = { room: 0.5, pool: 0.9, soft: 0.6, lift: 0.1, warmth: 0.3 };

export class Recapture {
    shot = null;                         // the look on the camera now
    live = 1;                            // lens samples in a moving frame; the governor moves it
    onEngage = null;                     // it has taken over the drawing, or handed it back

    _t = 0;                              // how far open, 0..1, before easing
    _way = 0;                            // +1 opening, -1 closing, 0 at rest
    _still = 0;
    _developed = 0;
    _dirty = true;
    _ready = true;
    _sets = new Map();
    _last = '';

    constructor(app, camera, canvas) {
        this.app = app;
        this.camera = camera;
        this.canvas = canvas;
    }

    // Build the lens and the darkroom. Called once, before the first room that has a look is loaded, so a
    // visitor who never sees one never pays for one: no shader is touched and no second canvas exists.
    prepare() {
        if (this.lens) return;
        this.lens = new Lens(this.app, this.camera);
        this.live = this.app.graphicsDevice.isWebGPU ? 3 : 1;
        const photo = document.createElement('canvas');
        photo.className = 'viewer-photo';
        photo.setAttribute('aria-hidden', 'true');
        photo.hidden = true;
        try {
            this.darkroom = new Darkroom(photo);
            this.canvas.after(photo);
            this.photo = photo;
        } catch (err) {
            this.darkroom = null;
            console.warn(`Studio viewer: no film look (${err.message}). The lens still works.`);
        }
        // Parts of the scan arrive after the camera has asked for them. `frame:ready` says whether the last
        // picture had them all, `frame:request` that more has come and the picture is out of date.
        const system = this.app.systems.gsplat;
        system.on('frame:ready', (c, l, ok, loading) => { this._ready = ok && loading === 0; });
        system.on('frame:request', () => this.touch());
        this.app.on('frameend', () => this._draw());
        this._timeScreen();
    }

    // How often this screen can show a frame at all, taken before there is a scan to draw.
    _timeScreen() {
        const gaps = [];
        let last = 0;
        const step = (now) => {
            if (last) gaps.push(now - last);
            last = now;
            if (gaps.length < 15) requestAnimationFrame(step);
            else this._rest = gaps.sort((a, b) => a - b)[7] / 1000;
        };
        requestAnimationFrame(step);
    }

    // Aim a look at the point the camera has just landed on:
    //   { pivot: [x, y, z], unitsPerMetre, lens?, light?, grade?, rack, from }
    // `lens.focusShift` is in scene units, from the pivot's depth: the focus follows the pivot as the
    // visitor comes closer or turns, rather than staying at the distance it was authored from.
    open(shot, { snap = false } = {}) {
        if (!shot) return this.close({ snap });
        this.prepare();
        this.shot = {
            pivot: [...shot.pivot], unitsPerMetre: shot.unitsPerMetre || 1,
            lens: shot.lens ? { ...LENS, ...shot.lens } : null,
            light: shot.light ? { ...LIGHT, ...shot.light } : null,
            grade: { ...NEUTRAL, ...shot.grade },
            rack: shot.rack ?? 1.1, from: shot.from ?? 'far'
        };
        this._t = snap ? 1 : 0;
        this._way = snap ? 0 : 1;
        this._engage(true);
        this.touch();
    }

    // Close down to the plain scan. The look eases away about the subject it was opened on.
    close({ snap = false } = {}) {
        if (!this.shot) return;
        if (snap || this._t === 0) return this._finish();
        this.shot.from = 'still';
        this._way = -1;
        this.touch();
    }

    // drawing its own frames; the engine's loop must be off while this is true
    get engaged() { return !!this.shot && !!this.darkroom; }

    get openness() { return ease(this._t); }

    // a new scan can bring a new projector, which needs the lens fitted again
    rescan() { this.lens?.rescan(); }

    touch() {
        this._dirty = true;
        this._still = 0;
    }

    // Once a frame, after the camera has been placed.
    update(dt, running) {
        if (!this.lens) return;
        this._running = running;
        if (this.lens.state === 'pending') this.lens.write();
        if (!this.shot) return;
        dt = Math.min(dt, 0.1);

        if (this._way) {
            this._t = clamp(this._t + this._way * dt / Math.max(this._way > 0 ? this.shot.rack : CLOSE_SECONDS, 0.01), 0, 1);
            if (this._t === 1) this._way = 0;
            else if (this._t === 0) return this._finish();
            this.touch();
        }
        this._look();
        const key = `${this._pos}|${this._fwd}|${this.camera.camera.fov}`;
        if (key !== this._last) { this._last = key; this.touch(); }
        // anyone who asked the engine for a new frame gets one from here instead
        if (this.engaged && this.app.renderNextFrame) { this.app.renderNextFrame = false; this.touch(); }
        this._still += dt;
        this._pace(dt);
        if (!this.darkroom) { this._aim(ONE, 1); this.app.renderNextFrame = true; }
    }

    _engage(on) {
        const was = this._on;
        this._on = on && !!this.darkroom;
        if (was !== this._on) this.onEngage?.(this._on);
    }

    _finish() {
        this.shot = null;
        this._t = this._way = 0;
        this._shut();
        this._engage(false);
        // the engine draws the next plain frame in this same tick; the photograph over it goes once it has
        this.app.renderNextFrame = true;
        this._hide = true;
    }

    // ---- the camera, as the lens needs it ---------------------------------------------------------------

    _look() {
        const m = this.camera.getWorldTransform(), p = this.camera.getPosition(), v = TMP;
        this._pos = [p.x, p.y, p.z];
        m.getX(v).normalize(); this._right = [v.x, v.y, v.z];
        m.getY(v).normalize(); this._up = [v.x, v.y, v.z];
        m.getZ(v).normalize(); this._fwd = [-v.x, -v.y, -v.z];
        const { width: w, height: h } = this.app.graphicsDevice, cam = this.camera.camera, t = Math.tan((cam.fov * DEG) / 2);
        this._w = w; this._h = h;
        // half-widths of the view one unit away, across and up
        this._tx = cam.horizontalFov ? t : (t * w) / h;
        this._ty = cam.horizontalFov ? (t * h) / w : t;
    }

    // world -> [right, up, ahead]
    _toView(q) {
        const v = [q[0] - this._pos[0], q[1] - this._pos[1], q[2] - this._pos[2]];
        return [dot(v, this._right), dot(v, this._up), dot(v, this._fwd)];
    }

    // ---- the lens for one point of the aperture ----------------------------------------------------------

    _aim(sample, n) {
        const L = this.lens, { lens, light, pivot, unitsPerMetre: u, from } = this.shot, open = this.openness;
        const pix = (2 * this._tx) / this._w;
        if (lens) {
            const nearest = 0.05 * u, end = Math.max(nearest, this._toView(pivot)[2] + lens.focusShift);
            const start = from === 'near' ? end * 0.45 : from === 'far' ? end * 2.4 : end, focus = start + (end - start) * open;
            const wide = 2 * Math.atan(Math.max(this._tx, this._ty) / AUTHORED_ASPECT) / DEG;
            const T = apertureTan({ ...lens, lensMm: lens.lensMm ?? mmFromVfov(wide), focus, unitsPerMetre: u }) * open;
            L.params.set([T, focus, lens.band, 1]);
            L.shift[0] = sample[0] * 2 * T;
            L.shift[1] = sample[1] * 2 * T;
            L.aux[0] = 1 / Math.sqrt(n);
        } else {
            L.params.set([0, 1, 0, 0]);
            L.shift[0] = L.shift[1] = 0;
        }
        // each sample also sits a fraction of a pixel off the last, which is where the anti-aliasing comes from
        L.shift[2] = n > 1 ? (((sample.i * 0.7548776662) % 1) - 0.5) * pix : 0;
        L.shift[3] = n > 1 ? (((sample.i * 0.5698402909) % 1) - 0.5) * pix : 0;
        L.aux[1] = 0.33 * pix;                  // the renderer draws nothing narrower than this
        L.aux[2] = 0;
        L.aux[3] = light ? open : 0;
        if (light) {
            L.light.set([...pivot, light.pool * u]);
            L.pool.set([light.room, light.soft, 1 + light.lift, light.warmth]);
        }
        L.write();
    }

    _shut() {
        const L = this.lens;
        if (!L) return;
        L.params.set([0, 1, 0, 0]);
        L.shift.fill(0);
        L.aux.set([1, 0, 0, 0]);
        L.write();
    }

    _points(n) {
        const { blades = 0, squeeze = 1 } = this.shot.lens ?? {}, key = `${n}|${blades}|${squeeze}`;
        if (!this._sets.has(key)) {
            if (this._sets.size > 24) this._sets.clear();
            this._sets.set(key, aperturePoints(n, { blades, squeeze, turn: 0.3 }).map((p, i) => Object.assign(p, { i })));
        }
        return this._sets.get(key);
    }

    // ---- drawing -----------------------------------------------------------------------------------------

    // How many samples a moving frame can carry, judged against how often this screen shows a frame at all: a
    // 30 Hz display is not a slow graphics card. A count that proved too many is not tried again for ten
    // seconds, then twenty, then forty, or the picture would flicker between two qualities all visit long.
    _pace(dt) {
        if (!this._dirty || !this.darkroom || !this._running) { this._slow = 0; return; }
        this._avg = (this._avg ?? dt) * 0.92 + dt * 0.08;
        if ((this._slow = (this._slow ?? 0) + 1) < 24) return;
        const rest = Math.min(this._rest ?? 0, 0.05), now = performance.now(), most = now < (this._capUntil ?? 0) ? this._cap : MOST;
        if (this._avg > Math.max(0.026, rest * 1.3) && this.live > 1) {
            this._cap = this.live = Math.max(1, this.live - 2);
            this._capUntil = now + (this._hold = Math.min((this._hold ?? 5000) * 2, 160000));
            this._slow = 0;
        } else if (this._avg < Math.max(0.0175, rest * 1.08) && this.live < most) {
            this.live = Math.min(most, this.live + 2);
            this._slow = 0;
        }
    }

    _expose(sample, n) {
        this._aim(sample, n);
        this.app.render();
        this.darkroom.add(this.canvas, this.shot.lens?.highlights ?? 0);
    }

    _print() {
        const open = this.openness, g = {};
        for (const key of Object.keys(NEUTRAL)) g[key] = (this.shot.grade[key] ?? 0) * open;
        const c = this._toView(this.shot.pivot), at = c[2] > 0.01 ? [0.5 + c[0] / c[2] / this._tx / 2, 0.5 + c[1] / c[2] / this._ty / 2] : [0.5, 0.5];
        // grain moves at film speed while the picture does, and holds with it
        this.darkroom.show(g, { centre: at, seed: this._dirty ? Math.floor(performance.now() / 41) % 97 : 0 });
        this.photo.hidden = false;
        this._hide = false;
    }

    _draw() {
        if (!this.engaged) {
            if (this._hide) { this.photo && (this.photo.hidden = true); this._hide = false; }
            return;
        }
        if (!this._running || !this._w) return;
        const dr = this.darkroom;
        if (dr.w !== this._w || dr.h !== this._h) { dr.resize(this._w, this._h); this.touch(); }
        // a room whose lens could not be fitted still gets its film look, from one plain frame
        const fitted = this.lens.state === 'ready';
        if (this._dirty) {
            const n = this.shot.lens && fitted ? this.live : 1;
            dr.restart();
            for (const p of this._points(n)) this._expose(p, n);
            this._print();
            this._developed = 0;
            this._dirty = !!this._way || (!this._ready && this._still < 12);
            return;
        }
        if (!fitted || this._still < DEVELOP_AFTER || this._developed >= SETTLED) return;
        const set = this._points(SETTLED), batch = Math.max(2, this.live);
        if (!this._developed) dr.restart();
        for (let i = 0; i < batch && this._developed < SETTLED; i++) this._expose(set[this._developed++], SETTLED);
        if (this._developed >= FIRST_PRINT) this._print();
    }

    // for the console and for tests
    get state() {
        return {
            lens: this.lens?.state ?? 'not built', film: this.lens ? !!this.darkroom : 'not built', engaged: this.engaged, open: Math.round(this.openness * 100) / 100,
            samples: this._dirty || !this._developed ? this.live : this._developed, developed: this._developed >= SETTLED && !this._dirty
        };
    }

    destroy() {
        this.shot = null;
        this.darkroom?.destroy();
        this.photo?.remove();
    }
}

const ONE = Object.assign([0, 0], { i: 0 });
const TMP = new pc.Vec3();
