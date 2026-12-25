// Synthetic recapture: a tour point is not only framed, it is PHOTOGRAPHED. This takes the picture the
// scan makes and shoots it again through the lens, the light and the film look authored for the point the
// camera is on (authoring/hero-studio), and it does nothing at all anywhere else.
//
// WHAT PLAYS IS WHAT WAS AUTHORED. lens.js and look.js are the files Hero Studio itself runs, and the
// arrival is timed the way its "Play arrival" times it. A look is two things that travel differently:
//   - THE FILM, which is the light and the grade. It goes from one point's to the next one's along the
//     flight, on the camera's own curve, with the pool of light travelling on the pivot. So no view is ever
//     lit one way and then suddenly another, and the plain scan is not shown between two that are lit.
//   - THE LENS. The iris closes as the camera leaves, before it has gone far, so no flight is seen through
//     a lens focused on something left behind; when it lands, the iris opens over `rack` seconds while the
//     focus travels onto the subject.
//
// HOW A FRAME IS MADE. While a look is on this owns the drawing: the engine's own render loop is off, and
// each frame here is the scan drawn n times, once from each of n points on the lens, averaged and graded
// onto a second canvas over the first. n is however many the visitor's machine can carry (1 to 7, see
// _pace), or one while the iris is shut, and with the camera at rest the picture develops to SETTLED samples
// and then costs nothing until something moves. With no look on the second canvas is hidden, the engine draws
// as it always has, and the lens is skipped for every splat. Everything that tells the two apart goes to
// nothing with the iris, so the hand-over shows the same picture on both sides.
//
// MOTION BLUR. On a flight between two points the samples of a frame are not taken at one instant but one
// after another while a shutter is open, along the camera's own path, as a film camera would. It goes with
// the speed, so it comes and goes with the flight's own easing, and there is none at rest or under a drag. A phone
// has none at all: there a flight is one drawing a frame, which is what keeps it at the screen's own rate.
//
// PLATES. A point can have its rest photographed beforehand (plates.js). Once the iris is open and for as long as
// the camera is on the path the pictures were taken along, they take the place of the lens samples and the scan
// is not drawn at all. They come up over it while both are drawn from the one place, so nothing is seen to
// change hands; leaving them, the last one lets go of the screen just as a settled picture does.
//
// WITHOUT THE SECOND CANVAS (no WebGL2 left for it) the lens still works, as one soft sample drawn straight
// to the scan's canvas; only the grade is lost.

import { Lens, apertureTan, aperturePoints, mmFromVfov } from './lens.js';
import { Darkroom, NEUTRAL, mixGrade, mixPart } from './look.js';
import { DeviceDarkroom } from './look-gpu.js';
import * as pc from 'playcanvas';

const DEG = Math.PI / 180;
export const CLOSE_SECONDS = 0.45;              // the iris on the way out
const FADE_SECONDS = 0.8;                // the film, when there is no flight to spread it over
const SETTLED = 96;                      // samples in a picture nobody is moving
const DEVELOP_AFTER = 0.16;              // seconds of stillness before it starts to develop
const LET_GO = 0.25;                     // seconds a settled picture takes to give way to a moving one,
const LET_GO_PIXELS = 3;                 // or this much travel, if that comes sooner
const MOST = 7;                          // samples in a moving frame, at best
const STEADY = 1 / 60;                   // the seconds a phone's frame may take: it gets no sample that would cost it one
const COME_UP = 0.4;                      // seconds a plate takes to come up over the scan
const BLUR = 5;                           // samples a moving frame is blurred with, at most: every one is a whole drawing of the room
const SHUTTER = 0.5;                     // how much of the time between two frames the shutter is open
const BLUR_FROM = 5;                     // samples it takes: fewer are ghosts, on a machine with none to spare
// The lens is authored in a 4:3 window. Its focal length is read off that shape whatever the window's is,
// so full screen shows more or less of the same picture and never a different depth of field.
const AUTHORED_ASPECT = 4 / 3;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const LENS = { fNumber: 2, isolation: 8, band: 0.12, focusShift: 0, lensMm: null, highlights: 0.4, blades: 0, squeeze: 1 };
const LIGHT = { room: 0.5, pool: 0.9, soft: 0.6, lift: 0.1, warmth: 0.3 };

const FILM = { grade: NEUTRAL, light: null, pivot: null };

export class Recapture {
    shot = null;                         // whose lens is on the camera now
    film = null;                         // the light and the grade on it now, or null for the plain scan
    live = 1;                            // lens samples in a moving frame; the governor moves it
    onEngage = null;                     // it has taken over the drawing, or handed it back
    phone = false;                       // set before prepare(): develop on the device that draws, and hold the screen's own rate
    shutter = SHUTTER;                   // 0 for no motion blur
    shift = 0;                           // how far the viewer has moved the picture across the window (see Viewer.setShift)

    _goal = null;                        // the shot it is showing, or on its way to
    _fade = null;                        // the film on its way from one look to another
    _t = 0;                              // how far open the iris is, 0..1, before easing
    _way = 0;                            // +1 opening, -1 closing, 0 at rest
    _still = 0;
    _developed = 0;
    _dirty = true;
    _ready = true;
    _sets = new Map();
    _last = '';
    _frame = null;                       // where the camera stood a frame ago
    _sweep = null;                       // its path while the shutter was open, on a flight
    _plate = null;                       // the pictures of just where the camera is, if it is at rest and has them
    _over = 0;                           // how far they have come up over the scan, 0..1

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
        this._outfit();
        // Parts of the scan arrive after the camera has asked for them. `frame:ready` says whether the last
        // picture had them all, `frame:request` that more has come and the picture is out of date.
        const system = this.app.systems.gsplat;
        system.on('frame:ready', (c, l, ok, loading) => { this._ready = ok && loading === 0; });
        system.on('frame:request', () => this.touch());
        this.app.on('frameend', () => this._draw());
        this._timeScreen();
    }

    // The second canvas and what develops onto it. A phone with WebGPU does it on the device that drew the scan
    // (look-gpu.js); everything else, and that phone if it cannot, through look.js.
    _outfit(onDevice = this.phone && this.app.graphicsDevice.isWebGPU) {
        const ways = [(c) => new Darkroom(c)];
        if (onDevice) ways.unshift((c) => new DeviceDarkroom(c, this.app.graphicsDevice));
        this.darkroom = null;
        for (const way of ways) {
            const photo = document.createElement('canvas');
            photo.className = 'viewer-photo';
            photo.setAttribute('aria-hidden', 'true');
            photo.hidden = true;
            try {
                this.darkroom = way(photo);
                this.canvas.after(photo);
                this.photo = photo;
                this.darkroom.trouble?.then((err) => err && this._replace(photo, err));
                return;
            } catch (err) {
                console.warn(`Studio viewer: no film look (${err.message}). The lens still works.`);
            }
        }
    }

    _replace(photo, err) {
        if (this.photo !== photo) return;
        console.warn(`Studio viewer: the look goes through look.js (${err.message}).`);
        this.darkroom.destroy();
        photo.remove();
        this._outfit(false);
        this.touch();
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

    // A shot, wherever one is asked for:
    //   { pivot: [x, y, z], unitsPerMetre, lens?, light?, grade?, rack, from }
    // `lens.focusShift` is in scene units, from the pivot's depth: the focus follows the pivot as the
    // visitor comes closer or turns, rather than staying at the distance it was authored from.
    _shot(shot) {
        return {
            pivot: [...shot.pivot], unitsPerMetre: shot.unitsPerMetre || 1,
            lens: shot.lens ? { ...LENS, ...shot.lens } : null,
            light: shot.light ? { ...LIGHT, ...shot.light, on: 1 } : null,
            grade: { ...NEUTRAL, ...shot.grade },
            rack: shot.rack ?? 1.1, from: shot.from ?? 'far', plate: shot.plate ?? null
        };
    }

    // Set off for a shot, or for none: the iris closes on the last one, and the film goes over to the new
    // one's in `over` seconds. `at` is what the camera is turning about as it leaves and `to` what it will
    // turn about when it gets there, for a move that has no look at one end.
    travel(shot, { over = FADE_SECONDS, at = null, to = null } = {}) {
        if (!shot && !this.on) return;
        this.prepare();
        const goal = this._goal = shot ? this._shot(shot) : null;
        this._iris(false);
        const from = this.film ?? { ...FILM, pivot: at ?? goal.pivot };
        this._develop(from, goal ?? { ...FILM, pivot: to ?? from.pivot }, over);
        this._engage(true);
        this.touch();
    }

    // The camera is there. The iris opens onto the subject; the film is on already, unless nobody travelled,
    // and then it comes up with the iris.
    //   entry  the first sight of a room: the film is on from the first frame, and the iris opens
    //   snap   everything at once
    open(shot, { snap = false, entry = false } = {}) {
        if (!shot) return this.close({ snap });
        this.prepare();
        const goal = this._shot(shot), here = this._goal;
        this._goal = goal;
        if (snap || entry) {
            this._fade = null;
            this.film = goal;
        } else if (here && this._fade) this._fade.to = goal;
        else if (here) this.film = goal;
        else this._develop(this.film ?? { ...FILM, pivot: goal.pivot }, goal, goal.rack);
        this.shot = goal;
        this._t = snap || !goal.lens ? 1 : 0;
        this._way = this._t ? 0 : 1;
        this._engage(true);
        this.touch();
    }

    // Close down to the plain scan, about the subject it was opened on.
    close({ snap = false } = {}) {
        if (!this.on) return;
        if (snap) return this._finish();
        if (!this._goal) return;                 // on its way already
        this._goal = null;
        this._iris(false);
        const from = this.film ?? { ...FILM, pivot: this.shot.pivot };
        this._develop(from, { ...FILM, pivot: from.pivot }, FADE_SECONDS);
        this.touch();
    }

    _iris(open) {
        if (!this.shot) return;
        if (!this.shot.lens || this._t === 0) { this.shot = null; this._t = this._way = 0; return; }
        this.shot.from = 'still';                // it closes where it is focused
        this._way = open ? 1 : -1;
    }

    _develop(from, to, seconds) {
        this._fade = { from, to, t: 0, seconds: Math.max(seconds, 0.01) };
        this.film = from;
    }

    // is any of a look on the picture, or about to be?
    get on() { return !!(this._goal || this.shot || this.film); }

    // drawing its own frames; the engine's loop must be off while this is true
    get engaged() { return this.on && !!this.darkroom; }

    get openness() { return this.shot ? ease(this._t) : 0; }

    // a new scan can bring a new projector, which needs the lens fitted again
    rescan() { this.lens?.rescan(); }

    touch() {
        this._dirty = true;
        this._still = 0;
    }

    // Once a frame, after the camera has been placed. `flying` is on its way from one point to another.
    update(dt, running, flying = false, resting = null) {
        if (!this.lens) return;
        this._running = running;
        if (this.lens.state === 'pending') this.lens.write();
        if (!this.on) { this._frame = this._sweep = null; return; }
        dt = Math.min(dt, 0.1);

        if (this._way) {
            this._t = clamp(this._t + this._way * dt / Math.max(this._way > 0 ? this.shot.rack : CLOSE_SECONDS, 0.01), 0, 1);
            if (this._t === 1) this._way = 0;
            else if (this._t === 0) { this._way = 0; this.shot = null; }
            this.touch();
        }
        const f = this._fade;
        if (f) {
            // the camera's own clock and curve, so the light keeps step with the pivot it stands on
            f.t = Math.min(1, f.t + dt / f.seconds);
            const k = ease(f.t);
            this.film = f.t === 1 ? f.to : {
                pivot: f.from.pivot.map((v, i) => v + (f.to.pivot[i] - v) * k), unitsPerMetre: f.to.unitsPerMetre ?? f.from.unitsPerMetre,
                grade: mixGrade(f.from.grade, f.to.grade, k), light: mixPart(f.from.light, f.to.light, k)
            };
            if (f.t === 1) this._fade = null;
            this.touch();
        }
        if (!this._goal && !this._fade) {
            this.film = null;                    // plain again; only the iris may still have a little to go
            if (!this.shot) return this._finish();
        }
        this._look();
        this._sweep = this._path(dt, flying);
        const key = `${this._pos}|${this._fwd}|${this.camera.camera.fov}|${this.shift}`;
        if (key !== this._last) { this._last = key; this.touch(); }
        // anyone who asked the engine for a new frame gets one from here instead
        if (this.engaged && this.app.renderNextFrame) { this.app.renderNextFrame = false; this.touch(); }
        this._recall(resting, dt);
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
        this.shot = this.film = this._goal = this._fade = null;
        this._t = this._way = this._developed = this._n = 0;     // the next picture may be of another room: nothing of this one is kept
        if (this.darkroom) this.darkroom.n = this.darkroom.old = 0;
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

    // The way the camera came while the shutter was open, if it is flying and that is far enough to see.
    _path(dt, flying) {
        const cam = this.camera, from = this._frame;
        const to = this._frame = { pos: cam.getPosition().clone(), rot: cam.getRotation().clone(), fov: cam.camera.fov, fwd: this._fwd, shift: this.shift };
        if (!flying || !from || !this.shutter || this.phone || this.live < BLUR_FROM) return null;
        // a frame that came late is not a longer exposure
        const open = this.shutter * Math.min(1, 0.025 / Math.max(dt, 0.001));
        const turned = Math.acos(clamp(dot(from.fwd, to.fwd), -1, 1)), shifted = from.pos.distance(to.pos) / (2 * (this.film?.unitsPerMetre ?? 1));
        return (turned + shifted) * open > (2 * this._tx) / this._w ? { from, to, open } : null;
    }

    // Is there a picture taken beforehand of just what the camera sees now?
    _recall(resting, dt) {
        const plate = this.shot?.plate, open = resting && plate?.ready && !this._way && !this._fade && this._goal === this.shot;
        this._plate = open && this.darkroom?.plate && this._w / this._h > plate.aspect - 0.01 ? plate.at(resting.offset, resting.heading, this._over === 1) : null;
        const was = this._over;
        this._over = this._plate ? Math.min(1, was + dt / COME_UP) : 0;
        if (this._plate && was < 1) this.touch();
    }

    // the camera, `t` of the way through that exposure
    _stand({ from, to, open }, t) {
        const k = 1 - open * (1 - t), cam = this.camera;
        cam.setPosition(TMP.lerp(from.pos, to.pos, k));
        cam.setRotation(TURN.slerp(from.rot, to.rot, k));
        cam.camera.fov = k === 1 ? to.fov : from.fov + (to.fov - from.fov) * k;
        this.shift = k === 1 ? to.shift : from.shift + (to.shift - from.shift) * k;
    }

    // world -> [right, up, ahead]
    _toView(q) {
        const v = [q[0] - this._pos[0], q[1] - this._pos[1], q[2] - this._pos[2]];
        return [dot(v, this._right), dot(v, this._up), dot(v, this._fwd)];
    }

    // ---- the lens for one point of the aperture ----------------------------------------------------------

    _aim(sample, n) {
        const L = this.lens, lens = this.shot?.lens, open = this.openness;
        const pix = (2 * this._tx) / this._w;
        if (lens) {
            const { pivot, unitsPerMetre: u, from } = this.shot;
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
        // Each sample also sits a fraction of a pixel off the last, which is where the anti-aliasing comes
        // from. It opens with the iris: a frame of many samples through a shut one is a frame of one.
        const off = n > 1 ? pix * open : 0;
        L.shift[2] = (((sample.i * 0.7548776662) % 1) - 0.5) * off;
        L.shift[3] = (((sample.i * 0.5698402909) % 1) - 0.5) * off;
        L.aux[1] = 0.33 * pix;                  // the renderer draws nothing narrower than this
        L.aux[2] = 0;
        const light = this.film?.light;
        L.aux[3] = light?.on ?? 0;
        if (L.aux[3]) {
            L.light.set([...this.film.pivot, light.pool * (this.film.unitsPerMetre ?? 1)]);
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
        const { blades = 0, squeeze = 1 } = this.shot?.lens ?? {}, key = `${n}|${blades}|${squeeze}`;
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
        // a frame through a shut iris is a single sample, and says nothing about what several cost
        if (!this._dirty || !this.darkroom || !this._running || !(this.shot?.lens || this._sweep) || this._over === 1) { this._slow = 0; this._avg = null; return; }
        this._avg = (this._avg ?? dt) * 0.92 + dt * 0.08;
        this._slow = (this._slow ?? 0) + 1;
        // plainly far too many: eight frames are enough to tell, and waiting for the rest would be the stutter
        const drowning = this._slow >= 8 && this._avg > Math.max(0.036, (this._rest ?? 0) * 2.2);
        if (this._slow < 24 && !drowning) return;
        const rest = Math.min(this._rest ?? 0, 0.05), now = performance.now(), most = now < (this._capUntil ?? 0) ? this._cap : MOST;
        // A phone is judged by its frame rate alone, and told from the time a sample takes it whether two more
        // would fit well inside a frame: finding out by trying would be a stutter every time.
        const slow = this.phone ? STEADY * 1.25 : Math.max(0.026, rest * 1.3);
        const room = !this.phone || (this._work ?? 1) * (this.live + 2) < STEADY * 0.55;
        if (this._avg > slow && this.live > 1) {
            this._cap = this.live = Math.max(1, this.live - 2);
            this._capUntil = now + (this._hold = Math.min((this._hold ?? 5000) * 2, 160000));
            this._slow = 0;
        } else if (room && this._avg < Math.max(0.0175, rest * 1.08) && this.live < most) {
            this.live = Math.min(most, this.live + 2);
            this._slow = 0;
        }
    }

    _expose(sample, n) {
        this._aim(sample, n);
        this.app.render();
        this.darkroom.add(this.canvas, (this.shot?.lens?.highlights ?? 0) * this.openness);
    }

    _print() {
        const c = this._toView(this.film?.pivot ?? this.shot.pivot), at = c[2] > 0.01 ? [0.5 + (c[0] / c[2] / this._tx + this.shift) / 2, 0.5 + c[1] / c[2] / this._ty / 2] : [0.5, 0.5];
        // grain moves at film speed while the picture does, and holds with it
        this.darkroom.show(this.film?.grade, { centre: at, seed: this._dirty ? Math.floor(performance.now() / 41) % 97 : 0 });
        this._seen = { fwd: this._fwd, pos: this._pos, tx: this._tx, shift: this.shift };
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
            const plate = fitted && this._plate, alone = plate && this._over === 1;
            const sweep = this._sweep, n = alone ? 0 : sweep ? Math.min(this.live, BLUR) : this.shot?.lens && this._t > 0 && fitted ? this.live : 1;
            // a settled picture lets go of the screen as the view starts to move, not in one frame; so does one
            // of three samples when the governor finds there is time for five
            if (this._developed || (n !== this._n && !alone)) { dr.hold(); this._left = { ...this._seen, at: performance.now() }; }
            this._n = n;
            if (dr.old) dr.old = this._old();
            dr.restart();
            const began = performance.now();
            // in the order they happened, so the scan is never asked to look back
            for (const p of n ? this._points(n) : []) {
                if (sweep) this._stand(sweep, (p.i + 0.5) / n);
                this._expose(p, n);
            }
            if (sweep) this._stand(sweep, 1);
            if (plate) dr.plate(plate, this._over, this.shot.lens?.highlights ?? 0);
            this._print();
            // how long a sample keeps the graphics device busy, where it can say (look-gpu.js)
            if (this.phone && n) dr.finished?.().then(() => { this._work = (this._work ?? 0) * 0.9 + ((performance.now() - began) / 1000 / n) * (this._work ? 0.1 : 1); }, () => {});
            this._developed = 0;
            this._dirty = !!this._way || !!this._fade || dr.old > 0 || (!!plate && !alone) || (!alone && !this._ready && this._still < 12);
            return;
        }
        if (!fitted || this._over === 1 || this._still < DEVELOP_AFTER || this._developed >= SETTLED) return;
        const set = this._points(SETTLED), batch = Math.max(2, this.live);
        // the moving picture stays, and the settled one comes up through it as it gathers samples: the first
        // handful is lopsided, and by the time it counts for much there are enough
        if (!this._developed) { dr.hold(); dr.restart(); }
        for (let i = 0; i < batch && this._developed < SETTLED; i++) this._expose(set[this._developed++], SETTLED);
        const done = this._developed / SETTLED;
        dr.old = 1 - done * done * (3 - 2 * done);
        this._print();
    }

    // how much of the settled picture is left on a view that has begun to move
    _old() {
        const { at, fwd, pos, tx, shift } = this._left, pix = (2 * this._tx) / this._w, u = this.shot?.unitsPerMetre ?? 1;
        const turned = Math.acos(clamp(dot(fwd, this._fwd), -1, 1)) + Math.abs(tx - this._tx) + Math.abs(shift - this.shift) * this._tx, shifted = Math.hypot(...pos.map((v, i) => v - this._pos[i])) / (2 * u);
        return Math.max(0, 1 - Math.max((performance.now() - at) / 1000 / LET_GO, (turned + shifted) / pix / LET_GO_PIXELS));
    }

    // for the console and for tests
    get state() {
        return {
            lens: this.lens?.state ?? 'not built', film: this.lens ? !!this.darkroom : 'not built', engaged: this.engaged, open: Math.round(this.openness * 100) / 100,
            light: this.film?.light?.on ?? 0, fading: !!this._fade, plate: this._over,
            samples: this._dirty || !this._developed ? this.live : this._developed, developed: this._developed >= SETTLED && !this._dirty
        };
    }

    destroy() {
        this.shot = this.film = this._goal = this._fade = null;
        this.darkroom?.destroy();
        this.photo?.remove();
    }
}

const ONE = Object.assign([0, 0], { i: 0 });
const TMP = new pc.Vec3();
const TURN = new pc.Quat();
