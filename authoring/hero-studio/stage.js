// The stage: the scan, the camera that turns about the pivot, and the red line itself.
//
// THE LINE IS IN THE ROOM. It is an ordinary solid object that writes depth, drawn before the splats, so
// the scan covers whatever part of it is behind or inside something and only the rest shows red. That is
// the point of it: how much of the line you can see tells you where it stands. A faint copy is drawn on
// top so the hidden part can still be found.
//
// THE CAMERA is the tour's own (public/js/tour-controls.js): a place on a circle about the pivot, plus the
// angle by which the head is turned off it so the subject can sit to one side of the frame. The state
// here is that file's state, field for field, so a view authored here lands there as the same view.

import * as pc from 'playcanvas';
import { TourControls, checkView } from '/viewer/js/tour-controls.js';
import { Lens, apertureTan, aperturePoints, mmFromVfov } from './lens.js';
import { Darkroom, mixGrade, mixPart } from './look.js';
import { CLOSE_SECONDS } from '/viewer/js/recapture.js';

const DEG = Math.PI / 180;
const RED = new pc.Color(1, 0.13, 0.09);
const ASPECT = 4 / 3;                    // the studio window
const MAX_PIXELS = 2.0e6;
const DEVELOP_AFTER = 0.16;              // seconds of stillness before the photograph starts to develop
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const PLAIN = { lens: { on: false }, light: { on: false }, grade: {} };
const soft = (t) => t * t * (3 - 2 * t);
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const turnTo = (a, b) => ((((b - a) % 360) + 540) % 360) - 180;

export const vfovOf = (hfov) => (2 * Math.atan(Math.tan((hfov * DEG) / 2) / ASPECT)) / DEG;
export const mmOf = (hfov) => mmFromVfov(vfovOf(hfov));

const forward = (yaw, pitch) => [-Math.sin(yaw * DEG) * Math.cos(pitch * DEG), Math.sin(pitch * DEG), -Math.cos(yaw * DEG) * Math.cos(pitch * DEG)];
const angles = (v) => [Math.atan2(-v[0], -v[2]) / DEG, Math.atan2(v[1], Math.hypot(v[0], v[2])) / DEG];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (v) => Math.hypot(v[0], v[1], v[2]);

export class Stage {
    static async create(canvas, photo, surface) {
        const gl = new URLSearchParams(location.search).has('gl');
        const device = await pc.createGraphicsDevice(canvas, {
            deviceTypes: gl ? [pc.DEVICETYPE_WEBGL2] : [pc.DEVICETYPE_WEBGPU, pc.DEVICETYPE_WEBGL2],
            antialias: false, depth: true, stencil: false, powerPreference: 'high-performance'
        });
        return new Stage(canvas, photo, surface, device);
    }

    // ---- what is being looked at
    s = { pivot: [0, 0, 0], radius: 1, yaw: 0, pitch: 0, aimYaw: 0, aimPitch: 0 };
    fov = 90;
    upm = 1;                             // scene units in a metre
    span = [0, 2.6];                     // floor and ceiling, for the line
    room = null;                         // the room's measured edges (room-bounds.js), or null if it has none
    look = null;                         // the point's { lens, light, grade }
    showLook = false;                    // step 2: through the lens. Step 1 shows the scan as it is
    _seen = null;                        // the look on the picture, while that is on its way to `look`
    _mix = null;
    showLine = true;
    cutaway = false;
    live = 3;                            // lens samples per moving frame; the governor moves it
    goal = 96;                           // samples in a developed photograph
    easy = false;                        // something else needs the graphics card: fewer samples, further apart
    preview = null;                      // a running arrival
    onView = null;                       // the camera moved
    onLine = null;                       // the line moved: (pivot, done)
    onDevelop = null;                    // (n, goal)
    onPick = null;                       // double-click on the scan: (pointer ray)

    constructor(canvas, photo, surface, device) {
        this.canvas = canvas;
        this.surface = surface;
        const app = this.app = new pc.Application(canvas, { graphicsDevice: device });
        app.setCanvasFillMode(pc.FILLMODE_NONE);
        app.setCanvasResolution(pc.RESOLUTION_FIXED, 4, 3);
        app.autoRender = false;                 // every draw below is asked for

        // the live viewer's settings (public/js/viewer.js), so a room looks here as it does there
        const webgpu = device.isWebGPU, g = app.scene.gsplat;
        g.lodUpdateAngle = 90;
        g.lodBehindPenalty = 5;
        g.lodMode = pc.GSPLAT_LODMODE_DISTANCE;
        g.minContribution = 1;
        g.alphaClip = 1 / 255;
        g.radialSorting = true;
        g.colorUpdateAngle = 0.2;
        g.renderer = webgpu ? pc.GSPLAT_RENDERER_RASTER_GPU_SORT : pc.GSPLAT_RENDERER_RASTER_CPU_SORT;
        g.splatBudget = 4e6 * (webgpu ? 1 : 0.5);

        const ghost = this.ghostLayer = new pc.Layer({ name: 'line-ghost' });
        app.scene.layers.push(ghost);
        const cam = this.camera = new pc.Entity('camera', app);
        cam.addComponent('camera', { clearColor: new pc.Color(0x14 / 255, 0x10 / 255, 0x0c / 255), fov: 90, nearClip: 0.03, farClip: 600, toneMapping: pc.TONEMAP_LINEAR });
        cam.camera.horizontalFov = true;
        cam.camera.layers = [...cam.camera.layers, ghost.id];
        app.root.addChild(cam);

        this.lens = new Lens(app, cam);
        this.darkroom = new Darkroom(photo);
        this._buildLine();
        this._input();
        // A new view asks for parts of the scan that are not in memory yet, and they arrive over the next
        // second or so. `ready` says whether the last picture had all of them; `request` says more has come
        // and the picture is out of date. Without these a photograph can develop with a piece of room missing.
        app.systems.gsplat.on('frame:ready', (c, l, ok, loading) => { this._ready = ok && loading === 0; });
        app.systems.gsplat.on('frame:request', () => { if (!this.streaming) this.touch(); });
        app.on('update', (dt) => this._update(Math.min(dt, 0.1)));
        app.on('frameend', () => this._draw());
        app.start();
    }

    get renderer() { return this.app.graphicsDevice.isWebGPU ? 'WebGPU' : 'WebGL2'; }

    fit(w, h) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_PIXELS / Math.max(1, w * h)));
        const pw = Math.max(8, Math.round(w * dpr)), ph = Math.max(6, Math.round(h * dpr));
        this.cssW = w; this.cssH = h;
        if (pw === this.pw && ph === this.ph) return;
        this.pw = pw; this.ph = ph;
        this.app.setCanvasResolution(pc.RESOLUTION_FIXED, pw, ph);
        for (const c of [this.canvas, this.darkroom.canvas]) { c.style.width = '100%'; c.style.height = '100%'; }
        this.darkroom.resize(pw, ph);
        this.touch();
    }

    // ---- the scan --------------------------------------------------------------------------------------

    async load({ src, rotation, unitsPerMetre }, onProgress) {
        this.unload();
        this.upm = unitsPerMetre || 1;
        const asset = this.asset = new pc.Asset(src, 'gsplat', { url: src, filename: src.split('/').pop() });
        const gone = () => this.asset !== asset;
        await new Promise((resolve, reject) => {
            asset.on('progress', (n, total) => { if (total > 0 && !gone()) onProgress?.(n / total); });
            asset.once('error', (e) => reject(new Error(typeof e === 'string' ? e : e?.message ?? 'the scan did not load')));
            asset.once('load', () => {
                if (gone()) return resolve();
                const e = this.entity = new pc.Entity('scan', this.app);
                e.setLocalEulerAngles(...(rotation ?? [0, 0, 180]));
                e.addComponent('gsplat', { unified: true, asset });
                e.gsplat.lodRangeMin = 0;
                e.gsplat.lodRangeMax = 1000;
                this.app.root.addChild(e);
                this.streaming = true;
                const system = this.app.systems.gsplat;
                const done = () => { clearTimeout(timer); system.off('frame:ready', ready); this.streaming = false; this.lens.rescan(); this.touch(); resolve(); };
                const ready = (c, l, ok, loading) => { if (ok && loading === 0) done(); };
                const timer = setTimeout(done, 20000);
                system.on('frame:ready', ready);
            });
            this.app.assets.add(asset);
            this.app.assets.load(asset);
        });
        return !gone();
    }

    unload() {
        this.stopPreview();
        this.entity?.destroy();
        this.entity = null;
        const a = this.asset;
        this.asset = null;
        if (a) { this.app.assets.remove(a); a.unload(); }
    }

    // ---- the camera ------------------------------------------------------------------------------------

    // where the camera stands and faces, from the orbit state (tour-controls.js, _apply)
    static place(s) {
        const y = s.yaw * DEG, p = s.pitch * DEG, flat = Math.cos(p) * s.radius;
        return {
            position: [s.pivot[0] + Math.sin(y) * flat, s.pivot[1] - Math.sin(p) * s.radius, s.pivot[2] + Math.cos(y) * flat],
            yaw: s.yaw - s.aimYaw, pitch: s.pitch - s.aimPitch
        };
    }

    // the orbit state for a camera that is already somewhere, about a pivot (tour-controls.js, stateFromPose)
    static about(position, yaw, pitch, pivot) {
        const v = sub(pivot, position), [y, p] = angles(v);
        return { pivot: [...pivot], radius: Math.max(len(v), 0.02), yaw: y, pitch: p, aimYaw: turnTo(yaw, y), aimPitch: p - pitch };
    }

    get eye() { return Stage.place(this.s); }

    get pose() {
        const { position, yaw, pitch } = this.eye, f = forward(yaw, pitch);
        return { position, target: position.map((v, k) => v + f[k]), fov: this.fov };
    }

    setPose(pose, pivot, { glide = 0 } = {}) {
        const [yaw, pitch] = angles(sub(pose.target, pose.position));
        const to = Stage.about(pose.position, yaw, pitch, pivot);
        if (glide && this.entity) this._glide = { from: structuredClone(this.s), to, fov0: this.fov, fov1: pose.fov, dy: turnTo(this.s.yaw, to.yaw), t: 0, seconds: glide };
        else { this._glide = null; this.s = to; this.fov = pose.fov; }
        this.touch();
    }

    // move the line; the camera stays exactly where it is
    setPivot(p) {
        const { position, yaw, pitch } = this.eye;
        this.s = Stage.about(position, yaw, pitch, p);
        this.touch(true);
    }

    moveEye(position) {
        const { yaw, pitch } = this.eye;
        this.s = Stage.about(position, yaw, pitch, this.s.pivot);
        this._moved();
    }

    // turn the camera about the line
    orbit(dyaw, dpitch) {
        this.s.yaw += dyaw;
        this.s.pitch = clamp(this.s.pitch + dpitch, -80, 80);
        this._moved();
    }

    dolly(radius) {
        this.s.radius = clamp(radius, 0.12 * this.upm, 10 * this.upm);
        this._moved();
    }

    // where the line sits across and up the frame, -1..1 from the centre
    get framing() {
        const v = this._toView(this.s.pivot), t = Math.tan((this.fov * DEG) / 2);
        return { x: v[0] / v[2] / t, y: (v[1] / v[2] / t) * ASPECT };
    }

    setFraming(x, y) {
        // the head turns, the feet stay: solve for the turn by a few Newton-ish steps, since pitch and yaw mix
        for (let i = 0; i < 6; i++) {
            const f = this.framing, t = Math.tan((this.fov * DEG) / 2);
            this.s.aimYaw += (Math.atan(f.x * t) - Math.atan(x * t)) / DEG;
            this.s.aimPitch -= (Math.atan((f.y * t) / ASPECT) - Math.atan((y * t) / ASPECT)) / DEG;
        }
        this._moved();
    }

    // Zoom. `hold` keeps the subject the same size by walking in or out as the lens changes, so only the
    // room behind it grows or shrinks: the dolly zoom.
    setFov(fov, hold) {
        const f = this.framing, k = Math.tan((this.fov * DEG) / 2) / Math.tan((fov * DEG) / 2);
        this.fov = fov;
        if (hold) this.s.radius = clamp(this.s.radius * k, 0.12 * this.upm, 10 * this.upm);
        this.setFraming(f.x, f.y);
    }

    _moved() {
        this._glide = null;
        this.touch();
        this.onView?.();
    }

    // depth of the pivot along the camera's axis: what the lens focuses by
    get focusDepth() { return this._toView(this.s.pivot)[2]; }

    // world -> [right, up, ahead]
    _toView(p, eye = this.eye) {
        const v = sub(p, eye.position), y = eye.yaw * DEG, q = eye.pitch * DEG;
        const f = forward(eye.yaw, eye.pitch);
        const r = [Math.cos(y), 0, -Math.sin(y)];
        const u = [Math.sin(y) * Math.sin(q), Math.cos(q), Math.cos(y) * Math.sin(q)];
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        return [dot(v, r), dot(v, u), dot(v, f)];
    }

    // world -> CSS pixels in the stage, or null behind the camera
    project(p) {
        const v = this._toView(p, this.shown ?? this.eye), t = Math.tan((this.shownFov ?? this.fov) * DEG / 2);
        if (v[2] <= 0.01) return null;
        return [(0.5 + v[0] / v[2] / t / 2) * this.cssW, (0.5 - (v[1] / v[2] / t / 2) * ASPECT) * this.cssH];
    }

    // CSS pixels -> a ray from the camera; `axis` is how much of its length runs along the camera's axis
    ray(px, py) { return Stage.rayFrom(this.eye, this.fov, (px / this.cssW) * 2 - 1, 1 - (py / this.cssH) * 2); }

    // the same for any camera, with the place in the frame as -1..1
    static rayFrom(eye, fov, nx, ny) {
        const t = Math.tan((fov * DEG) / 2), x = nx * t, y = (ny * t) / ASPECT, n = Math.hypot(x, y, 1);
        const yw = eye.yaw * DEG, q = eye.pitch * DEG, f = forward(eye.yaw, eye.pitch);
        const r = [Math.cos(yw), 0, -Math.sin(yw)], u = [Math.sin(yw) * Math.sin(q), Math.cos(q), Math.cos(yw) * Math.sin(q)];
        return { origin: eye.position, dir: [0, 1, 2].map((k) => (r[k] * x + u[k] * y + f[k]) / n), axis: 1 / n };
    }

    // ---- the line --------------------------------------------------------------------------------------

    _buildLine() {
        const mat = (ghost) => {
            const m = new pc.StandardMaterial();
            m.diffuse = new pc.Color(0, 0, 0);
            m.specular = new pc.Color(0, 0, 0);
            m.emissive = RED;
            m.useLighting = false;
            m.useFog = false;
            m.useTonemap = false;
            if (ghost) { m.opacity = 0.26; m.blendType = pc.BLEND_NORMAL; m.depthTest = false; m.depthWrite = false; }
            m.update();
            return m;
        };
        const solid = mat(false), faint = mat(true);
        const world = this.app.scene.layers.getLayerByName('World').id;
        const part = (type, ghost) => {
            const e = new pc.Entity(`line-${type}`, this.app);
            e.addComponent('render', { type, castShadows: false, receiveShadows: false, layers: [ghost ? this.ghostLayer.id : world] });
            e.render.meshInstances.forEach((mi) => { mi.material = ghost ? faint : solid; });
            this.line.addChild(e);
            return e;
        };
        this.line = new pc.Entity('pivot-line', this.app);
        this.app.root.addChild(this.line);
        this.rods = [part('cylinder', false), part('cylinder', true)];
        this.beads = [part('sphere', false), part('sphere', true)];
        this.feet = [part('cylinder', false), part('cylinder', false)];
        this.ticks = Array.from({ length: 12 }, () => part('cylinder', false));
    }

    _placeLine() {
        const on = this.showLine && !this.preview && !!this.entity;
        this.line.enabled = on;
        if (!on) return;
        const [x, y, z] = this.s.pivot, [lo, hi] = this.span, d = Math.max(this._toView(this.s.pivot)[2], 0.05 * this.upm);
        // a constant three pixels or so on screen, but never thinner than 5 mm in the room
        const px = (2 * d * Math.tan((this.fov * DEG) / 2)) / this.cssW;
        const w = Math.max(px * 3.2, 0.005 * this.upm);
        for (const rod of this.rods) { rod.setPosition(x, (lo + hi) / 2, z); rod.setLocalScale(w, hi - lo, w); }
        for (const b of this.beads) { b.setPosition(x, y, z); b.setLocalScale(w * 4.2, w * 4.2, w * 4.2); }
        this.feet.forEach((f, i) => { f.setPosition(x, i ? hi : lo, z); f.setLocalScale(w * 14, w * 0.5, w * 14); });
        // a ring every half metre up from the floor: the line is also a ruler
        const step = 0.5 * this.upm;
        this.ticks.forEach((t, i) => {
            const h = lo + (i + 1) * step;
            t.enabled = h < hi - step * 0.2;
            t.setPosition(x, h, z);
            const wide = (i + 1) % 2 === 0 ? 5 : 3;
            t.setLocalScale(w * wide, w * 0.7, w * wide);
        });
    }

    // ---- input -----------------------------------------------------------------------------------------
    // Grab the line: it slides, left-right and in-out. Grab the bead: it rides up and down. Anywhere else
    // turns the camera about the line, and the wheel walks towards it. W A S D walks freely.

    _hit(px, py) {
        if (!this.showLine) return null;
        const [x, y, z] = this.s.pivot, b = this.project([x, y, z]);
        if (b && Math.hypot(px - b[0], py - b[1]) < 15) return 'bead';
        let last = null;
        for (let i = 0; i <= 24; i++) {
            const p = this.project([x, this.span[0] + ((this.span[1] - this.span[0]) * i) / 24, z]);
            if (p && last) {
                const dx = p[0] - last[0], dy = p[1] - last[1], k = clamp(((px - last[0]) * dx + (py - last[1]) * dy) / Math.max(dx * dx + dy * dy, 1e-6), 0, 1);
                if (Math.hypot(px - last[0] - dx * k, py - last[1] - dy * k) < 11) return 'line';
            }
            last = p;
        }
        return null;
    }

    // how high up the line the pointer is: where its ray passes closest to it
    _heightAt(px, py) {
        const { origin: o, dir: d } = this.ray(px, py), [x, y, z] = this.s.pivot, flat = d[0] * d[0] + d[2] * d[2];
        if (flat < 1e-5) return y;
        return o[1] + (d[1] * ((x - o[0]) * d[0] + (z - o[2]) * d[2])) / flat;
    }

    _input() {
        const el = this.surface, keys = this.keys = new Set();
        let drag = null;
        const at = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
        el.addEventListener('contextmenu', (e) => e.preventDefault());
        el.addEventListener('pointerdown', (e) => {
            if (e.target.closest('button') || !this.entity) return;
            el.focus({ preventScroll: true });
            if (this.preview) return this.stopPreview();
            const [x, y] = at(e);
            const what = e.button === 2 || e.shiftKey ? 'frame' : e.button === 0 ? this._hit(x, y) ?? 'orbit' : null;
            if (!what) return;
            drag = { id: e.pointerId, x, y, what, lift: what === 'bead' ? this.s.pivot[1] - this._heightAt(x, y) : 0 };
            el.setPointerCapture(e.pointerId);
            el.dataset.drag = what;
            e.preventDefault();
        });
        el.addEventListener('pointermove', (e) => {
            const [x, y] = at(e);
            if (!drag) { el.dataset.over = this.preview ? '' : this._hit(x, y) ?? ''; return; }
            if (e.pointerId !== drag.id) return;
            const dx = x - drag.x, dy = y - drag.y;
            drag.x = x; drag.y = y;
            const v = this._toView(this.s.pivot), perPx = (2 * v[2] * Math.tan((this.fov * DEG) / 2)) / this.cssW;
            if (drag.what === 'orbit') this.orbit(-dx * 0.16, -dy * 0.16);
            else if (drag.what === 'frame') { const f = this.framing; this.setFraming(f.x + (2 * dx) / this.cssW, f.y - (2 * dy) / this.cssH); }
            else if (drag.what === 'bead') {
                const p = [...this.s.pivot];
                p[1] = clamp(this._heightAt(x, y) + drag.lift, this.span[0], this.span[1]);
                this.setPivot(p);
                this.onLine?.(p, false);
            } else this.slide(dx * perPx, -dy * perPx * 1.6, false);
        });
        const end = (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            const was = drag.what;
            drag = null;
            el.dataset.drag = '';
            if (was === 'line' || was === 'bead') this.onLine?.([...this.s.pivot], true);
        };
        el.addEventListener('pointerup', end);
        el.addEventListener('pointercancel', end);
        el.addEventListener('dblclick', (e) => { if (!this.preview && this.entity && !e.target.closest('button')) this.onPick?.(this.ray(...at(e)), at(e)); });
        el.addEventListener('wheel', (e) => {
            if (!this.entity || this.preview) return;
            e.preventDefault();
            this.dolly(this.s.radius * Math.exp(clamp(e.deltaY * (e.deltaMode ? 16 : 1), -160, 160) * 0.0011));
        }, { passive: false });
        const WALK = { KeyW: [0, 0, 1], KeyS: [0, 0, -1], KeyA: [-1, 0, 0], KeyD: [1, 0, 0], KeyE: [0, 1, 0], KeyQ: [0, -1, 0] };
        const NUDGE = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
        el.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (WALK[e.code]) { keys.add(e.code); e.preventDefault(); }
            if (NUDGE[e.code] && this.showLine) {
                const step = (e.shiftKey ? 0.1 : 0.01) * this.upm;
                this.slide(NUDGE[e.code][0] * step, NUDGE[e.code][1] * step, true);
                e.preventDefault();
            }
        });
        el.addEventListener('keyup', (e) => keys.delete(e.code));
        el.addEventListener('blur', () => keys.clear());
        this._walk = (dt) => {
            if (!keys.size || this.preview) return;
            const { position, yaw } = this.eye, v = [0, 0, 0], sp = 0.9 * this.upm * dt;
            for (const k of keys) { const w = WALK[k]; for (let i = 0; i < 3; i++) v[i] += w[i]; }
            const y = yaw * DEG;
            this.moveEye([position[0] + (Math.cos(y) * v[0] - Math.sin(y) * v[2]) * sp, position[1] + v[1] * sp, position[2] + (-Math.sin(y) * v[0] - Math.cos(y) * v[2]) * sp]);
        };
    }

    // Slide the line across the floor as seen from the camera: `across` to the right, `into` away from it.
    // Its height never changes here.
    slide(across, into, done) {
        const y = this.eye.yaw * DEG, p = [...this.s.pivot];
        p[0] += Math.cos(y) * across - Math.sin(y) * into;
        p[2] += -Math.sin(y) * across - Math.cos(y) * into;
        this.setPivot(p);
        this.onLine?.(p, done);
    }

    // ---- one look easing into another ------------------------------------------------------------------

    // what the picture is being taken with
    get seen() { return this._seen ?? this.look; }

    // Go over to a look rather than cut to it: lens, light and grade together, from whatever is showing.
    easeLook(look, seconds = 0.9) {
        const from = this.showLook ? this.seen : PLAIN;
        this.look = look;
        this._mix = from && from !== look && seconds > 0 ? { from, t: 0, seconds } : null;
        this._seen = this._mix ? from : null;
        this.touch();
    }

    // ---- the arrival, played on the tour's own rig -----------------------------------------------------

    // `from` is a view { position, target, fov }, with the pivot and the look of the point it belongs to if it
    // is one. The look goes over the way recapture.js does it for a visitor: the last lens closes as the camera
    // leaves, the light and the grade travel with it, and this point's lens opens on arrival.
    play({ from, pose, orbit, arrive }, onEnd) {
        this.stopPreview();
        const rig = new TourControls(document.createElement('div'));
        rig.setPose({ position: from.position, target: from.target });
        rig.setRoom(this.room);
        rig.arm({ radius: this.s.radius, pivot: from.pivot }, from.fov);
        rig.jumpTo(from);
        rig.arm(orbit, pose.fov);
        rig.flyTo(pose, arrive.fly);
        this.preview = { rig, fov0: from.fov, fov1: pose.fov, fly: arrive.fly, rack: arrive.rack, from: arrive.from, t: 0, onEnd,
            look0: from.look ?? { ...this.look, lens: { on: false } }, pivot0: from.pivot ?? null, pivot1: orbit.pivot ?? this.s.pivot };
        this._mix = null;
        this._arriving();
        this.touch();
    }

    // What a visitor will really be given at the view on screen, or null while the room has no measured edges.
    // checkView() stands the tour's own rig there and reads its limits; whether a full turn fits is added here.
    limits(orbit) {
        if (!this.room) return null;
        const view = checkView(this.room, this.pose, { ...orbit, pivot: this.s.pivot }), least = Math.min(0, view.clearance) - 1e-3;
        const turned = (d) => Stage.place({ ...this.s, yaw: this.s.yaw + d }).position;
        return { ...view, round: orbit.mode !== 'spin' || [360, -360].every((d) => this.room.reach(d, turned, least, 180) === d) };
    }

    stopPreview() {
        const p = this.preview;
        if (!p) return;
        this.preview = null;
        this._seen = null;
        p.rig.destroy();
        this.touch();
        p.onEnd?.();
    }

    // ---- every frame -----------------------------------------------------------------------------------

    touch() {
        this._dirty = true;
        this._still = 0;
        // taken up only here, between photographs: the sample pattern depends on how many there will be
        if (this.easy !== this._easy) { this._easy = this.easy; this.goal = this.easy ? 24 : 96; if (this.easy) this.live = 1; }
    }

    _update(dt) {
        this._walk(dt);
        const g = this._glide;
        if (g) {
            g.t = Math.min(1, g.t + dt / g.seconds);
            const k = ease(g.t), mix = (a, b) => a + (b - a) * k;
            this.s = {
                pivot: g.from.pivot.map((v, i) => mix(v, g.to.pivot[i])), radius: mix(g.from.radius, g.to.radius), yaw: g.from.yaw + g.dy * k,
                pitch: mix(g.from.pitch, g.to.pitch), aimYaw: mix(g.from.aimYaw, g.to.aimYaw), aimPitch: mix(g.from.aimPitch, g.to.aimPitch)
            };
            this.fov = mix(g.fov0, g.fov1);
            if (g.t >= 1) { this._glide = null; this.s = g.to; this.fov = g.fov1; }
            this.touch();
            this.onView?.();                    // the readout and the plan travel with it
        }
        let eye = this.eye, fov = this.fov;
        const p = this.preview;
        if (p) {
            p.t += dt;
            p.rig.update(dt);
            eye = { position: [...p.rig.position], yaw: p.rig.yaw, pitch: p.rig.pitch };
            fov = p.fov0 + (p.fov1 - p.fov0) * ease(clamp(p.t / p.fly, 0, 1));
            this._arriving();
            this.touch();
        }
        const m = this._mix;
        if (m && !p) {
            m.t = Math.min(1, m.t + dt / m.seconds);
            const k = soft(m.t), to = this.look;
            this._seen = { lens: mixPart(m.from.lens, to.lens, k), light: mixPart(m.from.light, to.light, k), grade: mixGrade(m.from.grade, to.grade, k) };
            if (m.t === 1) this._mix = this._seen = null;
            this.touch();
        }
        this.shown = p ? eye : null;
        this.shownFov = p ? fov : null;
        this.camera.setPosition(...eye.position);
        this.camera.setEulerAngles(eye.pitch, eye.yaw, 0);
        this.camera.camera.fov = fov;
        this._placeLine();
        this._still += dt;
        this._pace(dt);
    }

    // the look at this moment of a playing arrival
    _arriving() {
        const p = this.preview, a = p.look0, b = this.look, k = ease(clamp(p.t / p.fly, 0, 1)), landed = p.t >= p.fly;
        const open = landed ? ease(clamp((p.t - p.fly) / Math.max(p.rack, 0.01), 0, 1)) : ease(clamp(1 - p.t / CLOSE_SECONDS, 0, 1));
        const lens = landed ? b.lens : a.lens;
        this._seen = { lens: { ...lens, on: lens?.on ? open : 0 }, light: mixPart(a.light, b.light, k), grade: mixGrade(a.grade, b.grade, k) };
    }

    // what the light stands on and the picture is about
    get _subject() { return this.preview ? this.preview.rig.subject : this.s.pivot; }

    // How many lens samples a moving frame can afford. Judged against what a frame takes here with nothing
    // drawn, because a 30 Hz screen is not a slow graphics card. A count that proved too many is not tried
    // again for ten seconds, or the picture would flicker between two qualities.
    _pace(dt) {
        if (!this._dirty || !this.showLook) {
            this._slow = 0;
            if (!this._dirty && (!this.showLook || this._developed >= this.goal)) this._idle = (this._idle ?? dt) * 0.9 + dt * 0.1;
            return;
        }
        this._avg = (this._avg ?? dt) * 0.92 + dt * 0.08;
        if ((this._slow = (this._slow ?? 0) + 1) < 24) return;
        const rest = Math.min(this._idle ?? 0, 0.05), now = performance.now(), most = this._easy ? 1 : now < (this._capUntil ?? 0) ? this._cap : 7;
        if (this._avg > Math.max(0.026, rest * 1.3) && this.live > 1) { this._cap = this.live = Math.max(1, this.live - 2); this._capUntil = now + 10000; this._slow = 0; }
        else if (this._avg < Math.max(0.0175, rest * 1.08) && this.live < most) { this.live += 2; this._slow = 0; }
    }

    // the lens numbers for one point of the aperture
    _setLens(sample, n) {
        const { lens: L } = this, look = this.showLook ? this.seen : null, open = Number(look?.lens?.on ?? 0), on = open > 0.0001;
        let focus = this.focusDepth;
        if (on) {
            focus = this.preview ? this._previewFocus(open) : Math.max(0.05 * this.upm, this.focusDepth + (look.lens.focusShift ?? 0) * this.upm);
            const T = apertureTan({ ...look.lens, lensMm: mmOf(this.shownFov ?? this.fov), focus, unitsPerMetre: this.upm }) * open;
            L.params.set([T, focus, look.lens.band, 1]);
            L.shift[0] = sample[0] * 2 * T;
            L.shift[1] = sample[1] * 2 * T;
            L.aux[0] = 1 / Math.sqrt(n);
        } else {
            L.params.set([0, 1, 0, 0]);
            L.shift[0] = L.shift[1] = 0;
        }
        const pix = (2 * Math.tan(((this.shownFov ?? this.fov) * DEG) / 2)) / this.pw;
        L.aux[1] = 0.33 * pix;                  // the renderer draws nothing narrower than this
        // the anti-aliasing opens with the iris in a moving picture, as recapture.js has it, and is all there in a
        // settled one
        const off = n > 1 ? pix * (n === this.goal ? 1 : open) : 0;
        L.shift[2] = (((sample.i * 0.7548776662) % 1) - 0.5) * off;
        L.shift[3] = (((sample.i * 0.5698402909) % 1) - 0.5) * off;
        L.aux[2] = this.cutaway && !this.preview ? Math.max(0.01, this.focusDepth - 0.02 * this.upm) : 0;
        const lit = Number(look?.light?.on ?? 0);
        L.aux[3] = lit;
        if (lit) {
            const li = look.light;
            L.light.set([...this._subject, li.pool * this.upm]);
            L.pool.set([li.room, li.soft, 1 + li.lift, li.warmth]);
        }
        L.write();
    }

    _previewFocus(open) {
        const p = this.preview, landed = p.t >= p.fly;
        const end = Math.max(0.05 * this.upm, this._toView(landed ? p.pivot1 : p.pivot0 ?? p.pivot1, this.shown ?? this.eye)[2] + (this.seen.lens.focusShift ?? 0) * this.upm);
        // on the way out it closes where it is focused
        const start = !landed ? end : p.from === 'near' ? end * 0.45 : p.from === 'far' ? end * 2.4 : end;
        return start + (end - start) * open;
    }

    _render(sample, n) {
        this._setLens(sample, n);
        this.app.render();
    }

    _set(n) {
        const l = this.seen?.lens ?? {}, key = `${n}|${l.blades}|${l.squeeze}`;
        this._sets ??= new Map();
        if (!this._sets.has(key)) {
            if (this._sets.size > 24) this._sets.clear();
            this._sets.set(key, aperturePoints(n, { blades: l.blades, squeeze: l.squeeze, turn: 0.3 }).map((p, i) => Object.assign(p, { i })));
        }
        return this._sets.get(key);
    }

    _draw() {
        if (!this.pw || this.held) return;
        if (this._easy) {
            const now = performance.now(), gap = this._dirty || this.streaming ? 30 : 120;
            if (now - (this._drawn ?? 0) < gap) return;
            this._drawn = now;
        }
        const dr = this.darkroom, src = this.canvas;
        const lookOn = this.showLook && this.look && !this.asScanned;
        const show = () => {
            const c = this.project(this._subject);
            this._printed = { eye: this.shown ?? this.eye, fov: this.shownFov ?? this.fov };
            dr.show(this.seen.grade, { centre: c ? [c[0] / this.cssW, 1 - c[1] / this.cssH] : [0.5, 0.5], seed: this.preview ? (performance.now() / 41) % 97 | 0 : 0 });
        };
        if (!lookOn) {
            if (this._dirty || this.streaming) {
                const keep = this.showLook;
                this.showLook = false;
                this._render([0, 0], 1);
                this.showLook = keep;
                dr.bypass(src);
                dr.n = dr.old = this._developed = 0;          // nothing of the last photograph is kept behind it
                this._dirty = this._waiting();
                this.onDevelop?.(0, 0);
            }
            return;
        }
        const lens = this.seen.lens, hl = (lens?.highlights ?? 0) * Number(lens?.on ?? 0);
        if (this._dirty || this.streaming) {
            const n = lens?.on ? this.live : 1;
            // a developed photograph lets go of the screen over a few frames, or as soon as the view has moved
            if ((this._developed || n !== this._n) && this._printed) { dr.hold(); this._left = { ...this._printed, at: performance.now() }; }
            this._n = n;
            if (dr.old) dr.old = this._old();
            dr.restart();
            for (const p of this._set(n)) { this._render(p, n); dr.add(src, hl); }
            show();
            this._dirty = this._waiting() || dr.old > 0;
            this._developed = 0;
            this.onDevelop?.(0, this.goal);
            return;
        }
        if (this._still < DEVELOP_AFTER || this._developed >= this.goal || this.preview) return;
        const set = this._set(this.goal), batch = this.streaming || this._easy ? 1 : Math.max(2, this.live);
        // it comes up through the moving picture as it gathers samples; the first handful is lopsided
        if (!this._developed) { dr.hold(); dr.restart(); }
        for (let i = 0; i < batch && this._developed < this.goal; i++) { this._render(set[this._developed++], this.goal); dr.add(src, hl); }
        const done = this._developed / this.goal;
        dr.old = 1 - done * done * (3 - 2 * done);
        show();
        this.onDevelop?.(this._developed, this.goal);
    }

    // how much of the last photograph is left on a view that has begun to change
    _old() {
        const { at, eye: a, fov } = this._left, b = this.shown ?? this.eye, pix = (2 * Math.tan(((this.shownFov ?? this.fov) * DEG) / 2)) / this.pw;
        const turned = Math.hypot(a.yaw - b.yaw, a.pitch - b.pitch, (fov - (this.shownFov ?? this.fov)) / 2) * DEG, shifted = Math.hypot(...a.position.map((v, i) => v - b.position[i])) / Math.max(this.s.radius, 1e-3);
        return Math.max(0, 1 - Math.max((performance.now() - at) / 250, (turned + shifted) / pix / 3));
    }

    // still short of some of the scan for this view: keep drawing until it is there, within reason
    _waiting() { return !this._ready && this._still < 12; }

    // only the grade changed: the mean still stands, so print it again rather than reshoot
    regrade() {
        if (this._developed && !this._dirty && !this._mix && this.showLook) this._reprint = true;
        else this.touch();
        if (this._reprint) {
            this._reprint = false;
            const c = this.project(this.s.pivot);
            this.darkroom.show(this.look.grade, { centre: c ? [c[0] / this.cssW, 1 - c[1] / this.cssH] : [0.5, 0.5] });
        }
    }

    get developed() { return this._developed >= this.goal && !this._dirty; }
}
